"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import { notifyUser } from "@/lib/notify-user";
import { SITE_URL } from "@/lib/site";
import { sendPickupInstructionsIfDue } from "@/lib/pickup-instructions";
import { depositHoldsPickup } from "@/lib/deposit-service";
import { purgeWithdrawnPickupSelfie } from "@/lib/biometric-consent";

/**
 * GoMambo's call on a verification the owner wouldn't confirm, the automatic
 * comparison couldn't settle, or nobody acted on in time. Approving here is
 * what releases the pickup instructions; it deliberately does NOT cancel the
 * booking, which stays the owner's own decision via ownerCancelBooking.
 */
export async function resolveBookingVerification(
  bookingId: string,
  decision: "approve" | "keep_blocked",
  note: string
): Promise<{ error: string | null }> {
  const { admin, userId } = await requireAdmin();

  const { data: booking } = await admin
    .from("bookings")
    .select("renter_id, cars(brand, model, year)")
    .eq("id", bookingId)
    .single();
  const car = booking?.cars as unknown as { brand: string; model: string; year: number } | null;
  const carLabel = car ? `${car.brand} ${car.model} (${car.year})` : "auto";

  const trimmed = note.trim();

  if (decision === "keep_blocked") {
    const { error } = await admin
      .from("booking_verifications")
      .update({ decided_at: new Date().toISOString(), decided_by: userId })
      .eq("booking_id", bookingId)
      .neq("status", "approved");
    if (error) return { error: error.message };
    // Internal note, on the admin-only table — never on the row both the
    // renter and the owner can read.
    if (trimmed) {
      await admin
        .from("booking_verification_notes")
        .upsert({ booking_id: bookingId, reason: `Decyzja GoMambo: wstrzymane. ${trimmed}` });
    }
    revalidatePath("/admin/weryfikacje-najmu");
    return { error: null };
  }

  // The same rule as the host's confirmation: not while the renter's own
  // identity verification waits to be done again (approve it first in
  // Weryfikacje tożsamości). The pickup details would be held anyway.
  if (booking) {
    const { data: renterIdentity, error: identityError } = await admin
      .from("identity_verifications")
      .select("status")
      .eq("user_id", booking.renter_id)
      .maybeSingle();
    if (identityError) return { error: `Nie udało się sprawdzić weryfikacji najemcy: ${identityError.message}` };
    if (renterIdentity?.status !== "approved") {
      return {
        error:
          "Weryfikacja tożsamości najemcy nie jest teraz zatwierdzona (np. po wycofaniu zgody biometrycznej). Zatwierdź najpierw nową weryfikację tożsamości — do tego czasu dane do odbioru i tak nie zostaną wysłane.",
      };
    }
  }

  const { data: approved } = await admin
    .from("booking_verifications")
    .update({
      status: "approved",
      decided_at: new Date().toISOString(),
      decided_by: userId,
    })
    .eq("booking_id", bookingId)
    // "Admin zawsze" — GoMambo can confirm a verification at any stage, not
    // only one that was escalated to it.
    .neq("status", "approved")
    .select("booking_id")
    .maybeSingle();

  if (!approved) {
    return { error: "Nie ma czego zatwierdzać — odśwież stronę." };
  }

  await admin.from("booking_verification_notes").upsert({
    booking_id: bookingId,
    reason: trimmed ? `Zatwierdzone przez GoMambo. ${trimmed}` : "Zatwierdzone przez GoMambo.",
  });

  if (booking) {
    // A selfie whose consent was withdrawn was kept only for this decision.
    await purgeWithdrawnPickupSelfie(admin, bookingId, booking.renter_id);

    // An unpaid deposit holds the pickup details back too
    // (sendPickupInstructionsIfDue), so the promise names it.
    const depositPending = await depositHoldsPickup(admin, bookingId);
    await notifyUser({
      userId: booking.renter_id,
      type: "booking_verification_approved",
      subject: `Potwierdzone — odbierasz ${carLabel}`,
      body: depositPending
        ? "Sprawdziliśmy wszystko i potwierdzamy Twoją tożsamość. Została jeszcze kaucja — dane do odbioru wyślemy przed terminem, gdy będzie wpłacona."
        : "Sprawdziliśmy wszystko i potwierdzamy Twoją rezerwację. Dane do odbioru wyślemy dzień przed terminem.",
      emailHtml: depositPending
        ? `
        <p>Sprawdziliśmy wszystko — Twoja tożsamość jest potwierdzona.</p>
        <p>Została jeszcze kaucja: numer rejestracyjny, miejsce odbioru i kontakt do właściciela wyślemy przed terminem, gdy będzie wpłacona.</p>
        <p><a href="${SITE_URL}/dashboard/rentals">Wpłać kaucję →</a></p>
      `
        : `
        <p>Sprawdziliśmy wszystko — Twoja rezerwacja jest potwierdzona.</p>
        <p>Numer rejestracyjny, miejsce odbioru i kontakt do właściciela wyślemy dzień przed terminem.</p>
        <p><a href="${SITE_URL}/dashboard/rentals">Zobacz rezerwację →</a></p>
      `,
      link: "/dashboard/rentals",
    });
  }

  // Same reason as the owner's approve path: the daily job only looks at
  // trips starting today or tomorrow, so an approval made after it ran must
  // release the instructions itself.
  await sendPickupInstructionsIfDue(admin, bookingId);

  revalidatePath("/admin/weryfikacje-najmu");
  revalidatePath("/dashboard/rentals");
  revalidatePath("/dashboard/bookings");
  return { error: null };
}
