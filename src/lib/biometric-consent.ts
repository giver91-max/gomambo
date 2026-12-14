import "server-only";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ConsentEventContext, Database } from "@/types/database";
import { BIOMETRIC_CONSENT_VERSION } from "@/lib/terms";
import { IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON, IDENTITY_WITHDRAWN_REASON } from "@/lib/identity-withdrawal";
import { retireUnfinishedHandoffs } from "@/lib/verification-handoff";
import { notifyAdmins } from "@/lib/notify-admins";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { VERIFICATION_PATH } from "@/lib/links";

type Admin = SupabaseClient<Database>;

/**
 * One line of the consent history (consent_events, 0054) — the proof under
 * art. 7(1) GDPR that a consent was given, and when it was withdrawn. Written
 * right before the processing it allows. Never blocks: the consent itself is
 * also stored on the verification row, and a missing history line must not
 * stop a verification.
 */
export async function recordConsentEvent(
  admin: Admin,
  {
    userId,
    action,
    context,
    version = BIOMETRIC_CONSENT_VERSION,
    bookingId = null,
  }: {
    userId: string;
    action: "granted" | "withdrawn";
    context: ConsentEventContext;
    version?: string | null;
    bookingId?: string | null;
  }
): Promise<void> {
  const { error } = await admin.from("consent_events").insert({
    user_id: userId,
    kind: "biometric",
    action,
    context,
    version,
    booking_id: bookingId,
  });
  if (error) {
    console.error("[biometric-consent] consent event not recorded", {
      action,
      context,
      message: error.message,
    });
  }
}

/**
 * A pre-pickup selfie submitted with the biometric consent that was later
 * withdrawn stays only until the pickup check is confirmed
 * (withdrawBiometricConsent keeps it, without its score, while the host still
 * has to look at it). This deletes it right after that confirmation — by the
 * host or by GoMambo — as the privacy policy (§4) says.
 *
 * Withdrawn means: the selfie was sent with the consent, and either the
 * withdrawal cleared its result ('not_run' never comes from a comparison), or
 * a withdrawal from the profile or on request was recorded after it (a
 * comparison that ended in an error has no result to clear). A phone
 * session's change of mind ('identity_phone') concerns other photos and does
 * not count. Never throws; a failure is logged and the row keeps its path.
 */
export async function purgeWithdrawnPickupSelfie(
  admin: Admin,
  bookingId: string,
  renterId: string
): Promise<void> {
  const { data: row, error } = await admin
    .from("booking_verifications")
    .select("status, selfie_path, biometric_consent_at, face_match_result")
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (error) {
    console.error("[biometric-consent] could not read the pickup check", { bookingId, message: error.message });
    return;
  }
  if (!row || row.status !== "approved" || !row.selfie_path || !row.biometric_consent_at) return;

  let withdrawn = row.face_match_result === "not_run";
  if (!withdrawn) {
    const { count, error: eventsError } = await admin
      .from("consent_events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", renterId)
      .eq("kind", "biometric")
      .eq("action", "withdrawn")
      .in("context", ["profile", "admin_on_request"])
      .gte("created_at", row.biometric_consent_at);
    if (eventsError) {
      console.error("[biometric-consent] could not read the consent history", { bookingId, message: eventsError.message });
      return;
    }
    withdrawn = (count ?? 0) > 0;
  }
  if (!withdrawn) return;

  const { error: removeError } = await admin.storage.from("id-documents").remove([row.selfie_path]);
  if (removeError) {
    console.error("[biometric-consent] could not remove a confirmed pre-pickup selfie", {
      bookingId,
      message: removeError.message,
    });
    return;
  }
  const { error: updateError } = await admin
    .from("booking_verifications")
    .update({
      selfie_path: null,
      selfie_purged_at: new Date().toISOString(),
      face_match_score: null,
      face_match_result: "not_run",
    })
    .eq("booking_id", bookingId)
    .eq("selfie_path", row.selfie_path);
  if (updateError) {
    console.error("[biometric-consent] removed selfie still named by its row", { bookingId, message: updateError.message });
  }
}

/**
 * Withdraws the biometric consent of `userId`: the selfie of the identity
 * verification and every automatic comparison result go, the verification
 * becomes 'withdrawn' (to be done again — without face comparison, if the
 * person prefers), and the database pauses the person's private listings
 * (sync_owner_fleet_with_identity). From the profile button, or by an admin
 * on an e-mailed request.
 *
 * The licence photos stay: they are what a human checks, and the consent
 * never covered them. A pre-pickup selfie the host has not decided on yet
 * stays too (without its score) until that decision — the host compares it
 * by eye, which is not biometric processing — and goes right after the
 * confirmation (purgeWithdrawnPickupSelfie).
 */
export async function withdrawBiometricConsent(
  admin: Admin,
  userId: string,
  source: "profile" | "admin_on_request"
): Promise<{ error: string | null }> {
  const { data: identity, error: identityError } = await admin
    .from("identity_verifications")
    .select(
      "id, status, document_path, document_back_path, selfie_path, biometric_consent_at, biometric_consent_version, biometric_consent_withdrawn_at, updated_at"
    )
    .eq("user_id", userId)
    .maybeSingle();
  const { data: bookingVerifications, error: bookingError } = await admin
    .from("booking_verifications")
    .select("booking_id, status, selfie_path, face_match_result, face_match_score, bookings!inner(renter_id)")
    .eq("bookings.renter_id", userId);
  if (identityError || bookingError) {
    console.error("[biometric-consent] could not read the consents", {
      message: identityError?.message ?? bookingError?.message,
    });
    return { error: "Nie udało się wycofać zgody. Spróbuj ponownie za chwilę." };
  }

  const bookingRows = (bookingVerifications ?? []).filter(
    (row) =>
      row.face_match_score !== null ||
      row.face_match_result === "match" ||
      row.face_match_result === "no_match"
  );
  const identityActive =
    !!identity &&
    !!identity.biometric_consent_at &&
    !identity.biometric_consent_withdrawn_at &&
    identity.status !== "withdrawn";

  if (!identityActive && bookingRows.length === 0) {
    return { error: "Nie ma aktywnej zgody na porównanie twarzy — nie ma czego wycofać." };
  }

  const nowIso = new Date().toISOString();

  if (identity && identityActive) {
    // A phone session still open could finish later and bring a compared
    // selfie back. Its licence photos are the verification's own, so kept.
    await retireUnfinishedHandoffs(
      admin,
      userId,
      [identity.document_path, identity.document_back_path].filter((p): p is string => !!p)
    );

    // The file first: should it fail, nothing has changed and a retry starts
    // clean. Should the row update below fail instead, a retry finds the
    // file already gone and finishes the job.
    if (identity.selfie_path) {
      const { error } = await admin.storage.from("id-documents").remove([identity.selfie_path]);
      if (error) {
        console.error("[biometric-consent] could not remove the selfie", { message: error.message });
        return { error: "Nie udało się usunąć selfie. Spróbuj ponownie za chwilę." };
      }
    }

    // A rejection stays a rejection (the admin's reason still applies);
    // anything else has to be verified again.
    const { data: changed, error } = await admin
      .from("identity_verifications")
      .update({
        status: identity.status === "rejected" ? "rejected" : "withdrawn",
        selfie_path: null,
        face_match_score: null,
        face_match_result: "not_run",
        auto_review: null,
        biometric_consent_withdrawn_at: nowIso,
        ...(identity.selfie_path ? { selfie_purged_at: nowIso } : {}),
        admin_alerted_at: null,
      })
      .eq("id", identity.id)
      .eq("updated_at", identity.updated_at)
      .select("id");
    if (error) {
      console.error("[biometric-consent] could not update the verification", { message: error.message });
      return { error: "Nie udało się wycofać zgody. Spróbuj ponownie za chwilę." };
    }
    if (!changed || changed.length === 0) {
      return { error: "Weryfikacja właśnie się zmieniła. Odśwież stronę i spróbuj ponownie." };
    }

    if (identity.selfie_path) {
      await admin
        .from("identity_verification_handoffs")
        .update({ selfie_path: null })
        .eq("user_id", userId)
        .eq("selfie_path", identity.selfie_path);
    }
  }

  for (const row of bookingRows) {
    if (row.status === "approved" && row.selfie_path) {
      // The host has decided: the selfie has served its purpose.
      const { error: removeError } = await admin.storage.from("id-documents").remove([row.selfie_path]);
      if (removeError) {
        console.error("[biometric-consent] could not remove a pre-pickup selfie", {
          bookingId: row.booking_id,
          message: removeError.message,
        });
        continue;
      }
      await admin
        .from("booking_verifications")
        .update({ selfie_path: null, selfie_purged_at: nowIso, face_match_score: null, face_match_result: "not_run" })
        .eq("booking_id", row.booking_id)
        .eq("selfie_path", row.selfie_path);
    } else {
      // Still waiting on a human (art. 6(1)(b)/(f)): the photo stays, the
      // machine's opinion of it goes. biometric_consent_at stays as the
      // record of a past consent.
      await admin
        .from("booking_verifications")
        .update({ face_match_score: null, face_match_result: "not_run" })
        .eq("booking_id", row.booking_id);
    }
  }

  await recordConsentEvent(admin, {
    userId,
    action: "withdrawn",
    context: source,
    version: identity?.biometric_consent_version ?? null,
  });

  // The database pauses the private cars (sync_owner_fleet_with_identity)
  // only when the verification became 'withdrawn' above: a rejection stays a
  // rejection, and a consent given only at a pickup leaves the cars alone.
  // Each marker is counted on its own: a car the owner had paused already
  // stays paused after re-verification, so it is not promised the catalogue.
  const identityWithdrawn = identityActive && identity?.status !== "rejected";
  const countMarked = async (reason: string) => {
    if (!identityWithdrawn) return 0;
    const { count } = await admin
      .from("cars")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", userId)
      .is("partner_id", null)
      .eq("rejection_reason", reason);
    return count ?? 0;
  };
  const [paused, ownerPaused] = await Promise.all([
    countMarked(IDENTITY_WITHDRAWN_REASON),
    countMarked(IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON),
  ]);

  const [{ data: authUser }, { data: profile }] = await Promise.all([
    admin.auth.admin.getUserById(userId),
    admin.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
  ]);
  const email = authUser?.user?.email ?? null;
  const fullName = profile?.full_name || email || "nieznany";

  if (email) {
    const items = [
      ...(identityActive
        ? [
            "Usunęliśmy selfie z weryfikacji tożsamości i wynik automatycznego porównania.",
            "Zdjęcia prawa jazdy zostają na koncie — usuniemy je razem z kontem albo zastąpimy nowymi przy kolejnej weryfikacji.",
            "Aby znów dodawać auta i rezerwować, wyślij zdjęcia ponownie w profilu. Możesz to zrobić bez zgody na porównanie twarzy — wtedy zdjęcia sprawdzi człowiek z zespołu GoMambo, zwykle w ciągu 24 godzin.",
          ]
        : []),
      ...(bookingRows.length > 0
        ? ["Usunęliśmy wyniki automatycznych porównań selfie zrobionych przed odbiorem auta."]
        : []),
      ...(paused > 0
        ? [
            "Twoje auta zostały wstrzymane i wrócą do katalogu po zatwierdzeniu weryfikacji, jeśli mają oświadczenie o prawie do wynajmu.",
          ]
        : []),
      ...(ownerPaused > 0
        ? ["Auta wstrzymane wcześniej przez Ciebie pozostaną wstrzymane — po weryfikacji możesz je wznowić."]
        : []),
    ];
    // Transactional: the person's own request, confirmed.
    await sendNotificationEmail({
      to: email,
      subject: "GoMambo: zgoda na porównanie twarzy wycofana",
      html: `
        <p>Wycofano Twoją zgodę na porównanie twarzy (dane biometryczne) w GoMambo.</p>
        <ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
        <p>Wycofanie zgody nie wpływa na zgodność z prawem przetwarzania przed jej wycofaniem.</p>
        <p><a href="${SITE_URL}${VERIFICATION_PATH}">Przejdź do weryfikacji →</a></p>
      `,
    });
  }

  // Information only, so no queue entry: everything is already done.
  await notifyAdmins(admin, {
    link: `/admin/users/${userId}`,
    email: {
      subject: `Wycofanie zgody biometrycznej: ${fullName}`,
      intro: `Użytkownik wycofał zgodę na porównanie twarzy. Selfie i wyniki porównań zostały usunięte automatycznie — nic nie musisz robić.${
        identityWithdrawn
          ? " Weryfikacja wymaga powtórzenia, a opublikowane prywatne auta tej osoby zostały wstrzymane (liczba poniżej)."
          : identityActive
            ? " Weryfikacja była odrzucona i taka pozostaje; auta bez zmian."
            : " Wycofanie dotyczyło tylko porównań selfie sprzed odbioru auta — weryfikacja tożsamości i auta bez zmian."
      }`,
      rows: [
        ["Osoba", fullName],
        ["E-mail", email],
        ["Źródło", source === "profile" ? "przycisk w profilu" : "prośba e-mail (wykonane przez admina)"],
        ["Poprzedni status", identity?.status ?? "brak"],
        ["Wstrzymane auta", paused],
        ["Auta wstrzymane wcześniej przez właściciela", ownerPaused],
      ],
      cta: "Zobacz konto",
    },
  });

  revalidatePath("/dashboard/profile");
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/cars");
  return { error: null };
}
