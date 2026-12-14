"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { compareFaces } from "@/lib/face-match";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { sendPickupInstructionsIfDue } from "@/lib/pickup-instructions";
import { raiseToGoMambo, RENTER_IDENTITY_NOT_APPROVED } from "@/lib/booking-verification";
import { depositHoldsPickup } from "@/lib/deposit-service";
import type { FaceMatchResult } from "@/types/database";
import { BIOMETRIC_CONSENT_VERSION } from "@/lib/terms";
import { purgeWithdrawnPickupSelfie, recordConsentEvent } from "@/lib/biometric-consent";
import { claimIdentityCheck } from "@/lib/identity-check-attempts";
import { identityCheckMessage } from "@/lib/identity-check-limits";
import { rekognitionImageProblem, sniffImageFormat } from "@/lib/verification-image";

function carLabelOf(car: { brand: string; model: string; year: number } | null): string {
  return car ? `${car.brand} ${car.model} (${car.year})` : "auto";
}

/**
 * The renter's fresh selfie for one booking, compared against the identity
 * document an admin already approved. The risk this catches is an account
 * handed to someone else after sign-up, so the document itself is not
 * re-collected.
 *
 * The IMAGE is uploaded here rather than by the browser, and the storage path
 * is chosen here too. An earlier version took a client-supplied path and only
 * checked its prefix — which let a renter pass the path of their own identity
 * document, so Rekognition compared the document with itself and returned a
 * guaranteed match. The whole check was defeatable in one argument.
 *
 * Two separate choices on the form: that the host will see the photos
 * (required — it is how the check works) and the automatic comparison
 * (voluntary biometric consent). Without the latter nothing is sent to AWS
 * and the host compares the photos alone.
 */
export async function submitBookingVerificationSelfie(
  bookingId: string,
  formData: FormData
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const selfie = formData.get("selfie");
  if (!(selfie instanceof File) || selfie.size === 0) {
    return { error: "Brak zdjęcia. Spróbuj ponownie." };
  }
  // Checked on the bytes, not the declared type: Rekognition takes only JPEG
  // or PNG up to 5 MB, and anything else used to reach it and come back as
  // "error" — sending a genuine renter to GoMambo's manual queue. The camera
  // always sends a JPEG well under that, so this only catches a stale page
  // or a hand-made request.
  const selfieBuffer = Buffer.from(await selfie.arrayBuffer());
  const imageProblem = rekognitionImageProblem(selfieBuffer);
  if (imageProblem === "size") {
    return { error: "Zdjęcie jest za duże. Odśwież stronę i zrób selfie ponownie." };
  }
  if (imageProblem) {
    return { error: "Nie możemy odczytać zdjęcia. Odśwież stronę i zrób selfie ponownie." };
  }
  const shareAck = formData.get("shareAck") === "on";
  if (!shareAck) {
    return { error: "Zaznacz, że rozumiesz, komu pokażemy selfie i zdjęcia prawa jazdy." };
  }
  const consented = formData.get("biometricConsent") === "on";

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, owner_id, renter_id, start_date, status, cars(brand, model, year)")
    .eq("id", bookingId)
    .single();

  if (!booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }
  if (booking.status !== "accepted") {
    return { error: "Ta rezerwacja nie jest aktywna." };
  }

  const admin = createAdminClient();
  const { data: verification } = await admin
    .from("booking_verifications")
    .select("status, selfie_path")
    .eq("booking_id", bookingId)
    .maybeSingle();

  if (!verification) {
    return { error: "Dla tej rezerwacji nie poprosiliśmy jeszcze o potwierdzenie." };
  }
  // Only a case still waiting on the renter may be (re)submitted. Without
  // this, the renter could re-submit a case GoMambo had escalated and pull it
  // back out of the queue — deciding their own escalation.
  if (verification.status !== "pending_renter") {
    return {
      error:
        verification.status === "approved"
          ? "Ta rezerwacja jest już potwierdzona."
          : "To potwierdzenie jest już rozpatrywane — nie musisz nic robić.",
    };
  }

  // Compare against the APPROVED document only. Re-uploading a document
  // resets it to 'pending' (trigger in 0019), and comparing against an
  // unreviewed one would let someone who took over the account swap in their
  // own ID and match against it.
  const { data: identity } = await admin
    .from("identity_verifications")
    .select("id, document_path")
    .eq("user_id", user.id)
    .eq("status", "approved")
    .maybeSingle();

  if (!identity?.document_path) {
    return {
      error:
        "Twoja weryfikacja tożsamości nie jest w tej chwili zatwierdzona — dokończ ją w profilu, zanim potwierdzisz odbiór.",
    };
  }

  // The automatic comparison — AWS Rekognition — only with the consent
  // given on this form. It works on the bytes in memory, so it runs before
  // the upload and a refusal by the limit leaves nothing in storage.
  let matchResult: FaceMatchResult = consented ? "error" : "not_run";
  let matchScore: number | null = null;
  if (consented) {
    // A paid request follows. Counted before it (SEC-9), and only here.
    const claim = await claimIdentityCheck(admin, { userId: user.id, kind: "booking_selfie" });
    if (!claim.ok) return { error: identityCheckMessage("booking_selfie", claim.reason) };
    await recordConsentEvent(admin, {
      userId: user.id,
      action: "granted",
      context: "booking_pickup",
      bookingId,
    });
    const { data: docBlob } = await admin.storage
      .from("id-documents")
      .download(identity.document_path);
    if (docBlob) {
      const docBuffer = Buffer.from(await docBlob.arrayBuffer());
      const outcome = await compareFaces(selfieBuffer, docBuffer);
      matchResult = outcome.result;
      matchScore = outcome.score;
    }
  }

  const selfiePath = `${user.id}/${crypto.randomUUID()}-booking-selfie.jpg`;
  const { error: uploadError } = await admin.storage
    .from("id-documents")
    .upload(selfiePath, selfieBuffer, {
      contentType: sniffImageFormat(selfieBuffer) === "png" ? "image/png" : "image/jpeg",
    });
  if (uploadError) {
    console.error("[booking-verification] selfie upload failed", uploadError);
    return { error: "Nie udało się zapisać zdjęcia. Spróbuj ponownie za chwilę." };
  }

  const carLabel = carLabelOf(
    booking.cars as unknown as { brand: string; model: string; year: number } | null
  );

  // Every submission goes to the host. Rafał's decision: a human decides,
  // the automatic comparison is only a hint shown next to the photo. GoMambo
  // can approve any of these too — the admin queue is not a separate path,
  // it is the same one seen from above.
  const nextStatus = "pending_owner";

  const nowIso = new Date().toISOString();
  const { data: updated, error } = await admin
    .from("booking_verifications")
    .update({
      status: nextStatus,
      selfie_path: selfiePath,
      face_match_result: matchResult,
      face_match_score: matchScore,
      submitted_at: nowIso,
      // The consent belongs to this selfie; a resubmission replaces it.
      biometric_consent_at: consented ? nowIso : null,
      biometric_consent_version: consented ? BIOMETRIC_CONSENT_VERSION : null,
      selfie_purged_at: null,
    })
    .eq("booking_id", bookingId)
    .eq("status", "pending_renter")
    .select("booking_id")
    .maybeSingle();

  if (error) {
    await admin.storage.from("id-documents").remove([selfiePath]);
    return { error: error.message };
  }
  if (!updated) {
    // Lost a race — don't leave the orphaned image behind.
    await admin.storage.from("id-documents").remove([selfiePath]);
    return { error: "To potwierdzenie jest już rozpatrywane. Odśwież stronę." };
  }

  // A resubmission replaces the previous image rather than accumulating face
  // photos in the private bucket.
  if (verification.selfie_path && verification.selfie_path !== selfiePath) {
    await admin.storage.from("id-documents").remove([verification.selfie_path]);
  }

  // The consent for this selfie is recorded on its own row (above) and in
  // consent_events; the identity verification keeps the consent given for
  // its own photos.
  {
    await notifyUser({
      userId: booking.owner_id,
      type: "booking_verification_pending_owner",
      subject: `Potwierdź najemcę przed wydaniem: ${carLabel}`,
      body: `Selfie najemcy ${carLabel} czeka na Twoje potwierdzenie przed odbiorem. Potwierdź, żeby najemca dostał dane do odbioru.`,
      emailHtml: `
        <p>Selfie najemcy przed odbiorem Twojego auta czeka na Twoje potwierdzenie.</p>
        <ul>
          <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
          <li><strong>Odbiór:</strong> ${booking.start_date}</li>
          <li><strong>Podpowiedź automatu:</strong> ${
            matchResult === "match"
              ? `zgodne z dokumentem${matchScore !== null ? ` (${matchScore.toFixed(0)}%)` : ""}`
              : matchResult === "no_match"
                ? `niska zgodność${matchScore !== null ? ` (${matchScore.toFixed(0)}%)` : ""} — obejrzyj zdjęcie uważnie`
                : matchResult === "not_run"
                  ? "nie porównywano (brak zgody najemcy) — porównaj selfie z prawem jazdy samodzielnie"
                  : "brak wyniku — oceń samodzielnie"
          }</li>
        </ul>
        <p>Potwierdź w panelu, żeby najemca dostał numer rejestracyjny i kontakt do Ciebie.</p>
        <p><a href="${SITE_URL}/dashboard/bookings">Potwierdź najemcę →</a></p>
      `,
      link: "/dashboard/bookings",
    });
  }

  revalidatePath("/dashboard/rentals");
  revalidatePath("/dashboard/bookings");
  return { error: null };
}

/**
 * The owner's decision. Approving releases the pickup instructions; rejecting
 * does NOT cancel the booking — it is an accusation about someone's identity,
 * so GoMambo looks at it. The owner already has "Odwołaj rezerwację" with a
 * full refund if they simply don't want to hand the car over.
 */
export async function decideBookingVerification(
  bookingId: string,
  decision: "approve" | "reject",
  reason: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, owner_id, renter_id, start_date, status, cars(brand, model, year)")
    .eq("id", bookingId)
    .single();

  if (!booking || booking.owner_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }

  const carLabel = carLabelOf(
    booking.cars as unknown as { brand: string; model: string; year: number } | null
  );
  const admin = createAdminClient();

  if (decision === "approve") {
    const { data: renterIdentity, error: identityError } = await admin
      .from("identity_verifications")
      .select("status")
      .eq("user_id", booking.renter_id)
      .maybeSingle();
    if (identityError) {
      return { error: "Nie udało się sprawdzić weryfikacji najemcy. Spróbuj ponownie za chwilę." };
    }
    if (renterIdentity?.status !== "approved") {
      return { error: RENTER_IDENTITY_NOT_APPROVED };
    }

    const { data: approved } = await admin
      .from("booking_verifications")
      .update({
        status: "approved",
        decided_at: new Date().toISOString(),
        decided_by: user.id,
      })
      .eq("booking_id", bookingId)
      .eq("status", "pending_owner")
      .select("booking_id")
      .maybeSingle();

    if (!approved) {
      return { error: "Nie ma czego potwierdzać — odśwież stronę." };
    }

    // A selfie whose consent was withdrawn was kept only for this decision.
    await purgeWithdrawnPickupSelfie(admin, bookingId, booking.renter_id);

    // "Wszystko gotowe" only when it is: an unpaid deposit holds the pickup
    // details back just as the verification did (sendPickupInstructionsIfDue).
    const depositPending = await depositHoldsPickup(admin, bookingId);
    await notifyUser({
      userId: booking.renter_id,
      type: "booking_verification_approved",
      subject: `Potwierdzone — odbierasz ${carLabel}`,
      body: depositPending
        ? "Właściciel potwierdził Twoją tożsamość. Została jeszcze kaucja — dane do odbioru wyślemy przed terminem, gdy będzie wpłacona."
        : "Właściciel potwierdził Twoją tożsamość. Dane do odbioru dostaniesz przed terminem.",
      emailHtml: depositPending
        ? `
        <p>Właściciel potwierdził Twoją tożsamość.</p>
        <p>Została jeszcze kaucja: numer rejestracyjny, miejsce odbioru i kontakt do właściciela wyślemy przed terminem, gdy będzie wpłacona.</p>
        <p><a href="${SITE_URL}/dashboard/rentals">Wpłać kaucję →</a></p>
      `
        : `
        <p>Właściciel potwierdził Twoją tożsamość — wszystko gotowe.</p>
        <p>Numer rejestracyjny, miejsce odbioru i kontakt do właściciela wysyłamy przed terminem.</p>
        <p><a href="${SITE_URL}/dashboard/rentals">Zobacz rezerwację →</a></p>
      `,
      link: "/dashboard/rentals",
    });

    // The daily cron only looks at trips starting today or tomorrow, so an
    // approval that lands after it has already run would otherwise never
    // release the instructions at all.
    await sendPickupInstructionsIfDue(admin, bookingId);

    revalidatePath("/dashboard/bookings");
    revalidatePath("/dashboard/rentals");
    return { error: null };
  }

  const trimmed = reason.trim();
  if (!trimmed) {
    return { error: "Napisz, co budzi Twoje wątpliwości — bez tego nie możemy tego rozstrzygnąć." };
  }

  const { data: escalated } = await admin
    .from("booking_verifications")
    .update({
      status: "escalated",
      escalated_at: new Date().toISOString(),
      decided_at: new Date().toISOString(),
      decided_by: user.id,
    })
    .eq("booking_id", bookingId)
    .eq("status", "pending_owner")
    .select("booking_id")
    .maybeSingle();

  if (!escalated) {
    return { error: "Nie ma czego rozstrzygać — odśwież stronę." };
  }

  await raiseToGoMambo(admin, bookingId, carLabel, `Właściciel nie potwierdził najemcy: ${trimmed}`);

  // The renter is told something is being checked, but never what the owner
  // said about them — that is an unverified accusation.
  await notifyUser({
    userId: booking.renter_id,
    type: "booking_verification_requested",
    subject: `Sprawdzamy jeszcze Twoją rezerwację: ${carLabel}`,
    body: `Zanim wydamy auto, dopytujemy o jeden szczegół. Odezwiemy się do Ciebie — nie musisz nic robić.`,
    emailHtml: `
      <p>Zanim wydamy Ci auto, weryfikujemy jeszcze jeden szczegół tej rezerwacji.</p>
      <p>Odezwiemy się do Ciebie bezpośrednio. Twoja płatność jest bezpieczna — jeśli wynajem nie dojdzie do skutku z naszej strony, zwrócimy całość.</p>
      <p><a href="${SITE_URL}/dashboard/rentals">Zobacz rezerwację →</a></p>
    `,
    link: "/dashboard/rentals",
  });

  revalidatePath("/dashboard/bookings");
  revalidatePath("/dashboard/rentals");
  return { error: null };
}
