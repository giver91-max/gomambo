"use server";

import crypto from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkDocumentLegibility, detectFace } from "@/lib/face-match";
import { assessIdentity, buildAutoReview, type IdentityAssessment } from "@/lib/identity-gates";
import { alertAdminsAboutVerification } from "@/lib/identity-alerts";
import { recordConsentEvent } from "@/lib/biometric-consent";
import { claimIdentityCheck } from "@/lib/identity-check-attempts";
import { identityCheckMessage } from "@/lib/identity-check-limits";
import { BIOMETRIC_CONSENT_VERSION } from "@/lib/terms";
import { rekognitionImageProblem } from "@/lib/verification-image";
import { retireUnfinishedHandoffs } from "@/lib/verification-handoff";
import { sendHeldPickupInstructions } from "@/lib/pickup-instructions";

type Slot = "front" | "back" | "selfie";

const SLOTS: Slot[] = ["front", "back", "selfie"];

const SLOT_LABEL: Record<Slot, string> = {
  front: "przód prawa jazdy",
  back: "tył prawa jazdy",
  selfie: "selfie",
};

const UNREADABLE_PHOTO = (slot: Slot) =>
  `Nie możemy odczytać zdjęcia „${SLOT_LABEL[slot]}”. Wybierz zdjęcie JPG lub PNG albo zrób je ponownie.`;

/**
 * The desktop route into identity verification. It collects what the phone
 * route collects — both sides of a driving licence and a live selfie — and
 * runs the same checks, so the device someone happens to be sitting at no
 * longer decides how carefully they are verified. A national ID card is not
 * accepted: renting a car needs a licence, and anything else left the host
 * holding a document that cannot answer the question they have to answer.
 *
 * WHY THE BROWSER STILL UPLOADS THE IMAGES: Vercel hard-caps a serverless
 * request body at ~4.5MB, well under three real phone photos, and the cap is
 * the platform's — next.config's bodySizeLimit does not raise it. Posting the
 * files to this action would have failed with a 413 before the action ran,
 * for exactly the users who photograph their licence properly. The same
 * reasoning is already written down in dashboard/cars/actions.ts for car
 * photos.
 *
 * So the browser uploads, and this action trusts NOTHING it is handed:
 *
 *   - every path must sit under the caller's own user-id prefix, so nobody
 *     can name someone else's file;
 *   - the three images must be three DIFFERENT images, by content hash, not
 *     by path — otherwise a user could upload their licence three times under
 *     three names and have Rekognition compare it with itself for a certain
 *     100%;
 *   - every check (face present, one face on the selfie, legibility, the
 *     comparison, the licence read) runs here on the bytes actually stored,
 *     never on anything the client asserts about them.
 *
 * The biometric consent is voluntary (since 2026-12-11). Without it none of
 * those automatic checks runs — nothing is sent to AWS — and a human from
 * GoMambo decides on the photos alone.
 */
export async function submitIdentityVerification(
  paths: { front: string; back: string; selfie: string },
  /** Only a real `true` counts as consent. */
  biometricConsent: boolean,
  // An approved account replacing its documents — something the profile
  // only sends after asking. See the check below.
  options: { replaceApproved?: boolean } = {}
): Promise<{ error: string | null; approved?: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const withConsent = biometricConsent === true;

  const prefix = `${user.id}/`;
  for (const slot of SLOTS) {
    const path = paths[slot];
    if (typeof path !== "string" || !path.startsWith(prefix) || path.includes("..")) {
      return { error: "Nieprawidłowe zdjęcie. Odśwież stronę i spróbuj ponownie." };
    }
  }
  if (new Set(SLOTS.map((s) => paths[s])).size !== SLOTS.length) {
    return { error: "Prześlij trzy różne zdjęcia: przód, tył i selfie." };
  }

  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("identity_verifications")
    .select("id, status, rejection_reason, document_path, document_back_path, selfie_path")
    .eq("user_id", user.id)
    .maybeSingle();

  // Every refusal from here on leaves three identity photos in storage that
  // no row points at — and that delete-account therefore never finds. They
  // go now. Only files this form itself names (<uuid>-front|back|selfie.jpg
  // under the caller's prefix) and never one the saved verification uses, so
  // a crafted request cannot make this delete the current documents.
  const ownUpload = new RegExp(
    `^${user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(front|back|selfie)\\.jpg$`
  );
  const current = new Set(
    [existing?.document_path, existing?.document_back_path, existing?.selfie_path].filter(Boolean)
  );
  async function refuse(message: string): Promise<{ error: string }> {
    const discard = SLOTS.map((slot) => paths[slot]).filter(
      (p) => ownUpload.test(p) && !current.has(p)
    );
    if (discard.length > 0) await admin.storage.from("id-documents").remove(discard);
    return { error: message };
  }

  // Resubmitting would re-run the automatic gates and, if any of them fails
  // — as it did for most accounts a human approved — silently drop an
  // approved account back to pending and block "Dodaj auto". Replacing an
  // approved document is allowed, but only as the explicit, confirmed action
  // the profile offers ("Zmień dokument").
  if (existing?.status === "approved" && !options.replaceApproved) {
    return refuse(
      "Twoja tożsamość jest już zweryfikowana. Jeśli chcesz wymienić dokument, użyj przycisku „Zmień dokument”."
    );
  }

  const buffers = {} as Record<Slot, Buffer>;
  for (const slot of SLOTS) {
    const { data, error } = await admin.storage.from("id-documents").download(paths[slot]);
    if (error || !data) {
      return refuse(`Nie udało się odczytać zdjęcia „${SLOT_LABEL[slot]}”. Spróbuj ponownie.`);
    }
    const buffer = Buffer.from(await data.arrayBuffer());
    // Rekognition takes only JPEG/PNG up to 5 MB. The page converts every
    // photo before upload, so this catches a stale page or a hand-made
    // request — refused here with a message the person can act on, instead
    // of reaching the admin as "błąd usługi" and an image Chrome won't open.
    const problem = rekognitionImageProblem(buffer);
    if (problem === "size") {
      return refuse(
        `Zdjęcie „${SLOT_LABEL[slot]}” jest za duże (maks. 5 MB). Odśwież stronę i dodaj je ponownie.`
      );
    }
    if (problem) return refuse(UNREADABLE_PHOTO(slot));
    buffers[slot] = buffer;
  }

  // Three paths can still be three copies of one image. Compare the content.
  const hashes = SLOTS.map((slot) =>
    crypto.createHash("sha256").update(buffers[slot]).digest("hex")
  );
  if (new Set(hashes).size !== hashes.length) {
    return refuse(
      "Te same zdjęcia zostały przesłane więcej niż raz. Potrzebujemy osobnych zdjęć przodu, tyłu i selfie."
    );
  }

  // Everything automatic below is AWS Rekognition, and it runs only with the
  // biometric consent given for THIS submission (art. 9(2)(a) GDPR). The
  // consent is voluntary (recital 42): without it nothing is sent to AWS —
  // not even the face and legibility checks — and a human decides.
  let assessment: IdentityAssessment | null = null;
  if (withConsent) {
    // Up to 7 paid requests follow. Counted before the first one (SEC-9),
    // and only here: the manual route never touches the counter.
    const claim = await claimIdentityCheck(admin, { userId: user.id, kind: "desktop_submit" });
    if (!claim.ok) return refuse(identityCheckMessage("desktop_submit", claim.reason));
    await recordConsentEvent(admin, { userId: user.id, action: "granted", context: "identity_desktop" });

    // Catch an unusable photo now, with the person still at the keyboard,
    // rather than at the end.
    const frontFace = await detectFace(buffers.front, "document");
    if (!frontFace.ok) {
      return refuse(
        frontFace.reason === "unreadable_image"
          ? UNREADABLE_PHOTO("front")
          : "Nie widać zdjęcia w dokumencie. Upewnij się, że fotografujesz przód prawa jazdy i że zdjęcie jest ostre."
      );
    }
    const selfieFace = await detectFace(buffers.selfie, "selfie");
    if (!selfieFace.ok) {
      return refuse(
        selfieFace.reason === "multiple_faces"
          ? "Na selfie widać więcej niż jedną osobę. Zrób zdjęcie ponownie — w kadrze powinna być tylko Twoja twarz."
          : selfieFace.reason === "unreadable_image"
            ? UNREADABLE_PHOTO("selfie")
            : "Nie wykryto wyraźnej twarzy na selfie. Sprawdź oświetlenie i ostrość i spróbuj ponownie."
      );
    }
    for (const slot of ["front", "back"] as const) {
      const legible = await checkDocumentLegibility(buffers[slot]);
      if (!legible.ok) {
        return refuse(
          legible.reason === "unreadable_image"
            ? UNREADABLE_PHOTO(slot)
            : `Zdjęcie „${SLOT_LABEL[slot]}” jest nieczytelne. Sprawdź oświetlenie i ostrość, upewnij się, że cały dokument jest w kadrze, i spróbuj ponownie.`
        );
      }
    }

    assessment = await assessIdentity(buffers.selfie, buffers.front);
  }

  // A human's rejection outranks every automatic gate. Resubmitting after one
  // is supported on purpose — the rejection e-mail asks for it — but the gates
  // cannot see WHY someone was rejected, so the same human looks again.
  const previouslyRejected = existing?.status === "rejected";
  const autoApproved = !!assessment?.passes && !previouslyRejected;
  const nowIso = new Date().toISOString();

  // decided_at is stamped by the database (0054), never written here.
  const row = {
    document_path: paths.front,
    document_back_path: paths.back,
    selfie_path: paths.selfie,
    face_match_score: assessment?.match.score ?? null,
    face_match_result: assessment?.match.result ?? ("not_run" as const),
    verification_method: "manual" as const,
    // The consent belongs to these photos: a submission without it clears
    // the one given for earlier photos.
    biometric_consent_at: withConsent ? nowIso : null,
    biometric_consent_version: withConsent ? BIOMETRIC_CONSENT_VERSION : null,
    biometric_consent_withdrawn_at: null,
    selfie_purged_at: null,
    status: autoApproved ? ("approved" as const) : ("pending" as const),
    rejection_reason: null,
    auto_review: assessment ? buildAutoReview(assessment, previouslyRejected) : null,
  };

  let verificationId: string;
  if (existing) {
    const { error } = await admin.from("identity_verifications").update(row).eq("id", existing.id);
    if (error) {
      console.error("[identity] could not save the verification", error);
      return refuse("Nie udało się zapisać weryfikacji. Spróbuj ponownie.");
    }
    verificationId = existing.id;
    const stale = [existing.document_path, existing.document_back_path, existing.selfie_path].filter(
      (p): p is string => !!p && !Object.values(paths).includes(p)
    );
    if (stale.length > 0) await admin.storage.from("id-documents").remove(stale);
  } else {
    const { data: inserted, error } = await admin
      .from("identity_verifications")
      .insert({ user_id: user.id, ...row })
      .select("id")
      .single();
    if (error || !inserted) {
      console.error("[identity] could not save the verification", error);
      return refuse("Nie udało się zapisać weryfikacji. Spróbuj ponownie.");
    }
    verificationId = inserted.id;
  }

  // A phone session still open from before is superseded by what was just
  // saved: left alive, it could finish later and overwrite this result (an
  // approval included) with its own.
  await retireUnfinishedHandoffs(admin, user.id, Object.values(paths));

  // Every verification reaches the admins by e-mail; the ones that need a
  // decision also land in the panel queue. See lib/identity-alerts.ts.
  const { data: profile } = await admin
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .single();
  await alertAdminsAboutVerification(admin, {
    verificationId,
    fullName: profile?.full_name || user.email || "nieznany",
    email: user.email,
    route: "komputer",
    assessment,
    autoApproved,
    previouslyRejected,
    previousRejectionReason: existing?.rejection_reason,
  });

  // Pickup details held back while the identity was not approved (after a
  // consent withdrawal) go out now.
  if (autoApproved) await sendHeldPickupInstructions(admin, user.id);

  revalidatePath("/dashboard/profile");
  return { error: null, approved: autoApproved };
}
