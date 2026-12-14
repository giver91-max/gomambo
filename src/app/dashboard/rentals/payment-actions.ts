"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { applyCommission, calculateBookingPrice } from "@/lib/pricing";
import { hasOverlappingBooking } from "@/lib/booking-availability";
import { addDays, todayInPoland, toISODate } from "@/lib/calendar";
import {
  createDepositPaymentSession,
  createExtraChargeCheckoutSession,
  createRentalCheckoutSession,
  expireCheckoutSession,
  refundCheckoutSession,
} from "@/lib/stripe";
import { settlePreviousSession } from "@/lib/checkout-session-state";
import { getOwnerCommissionRate } from "@/lib/commission";
import { reportMoneyFailure } from "@/lib/money-alerts";
import { notifyUser } from "@/lib/notify-user";
import { SITE_URL } from "@/lib/site";
import { requestVerificationIfDue } from "@/lib/booking-verification";
import {
  handleDepositPayment,
  requestDepositIfDue,
  resolveProcessingDeposit,
} from "@/lib/deposit-service";
import type { BookingDeposit, BookingStatus, PaymentStatus } from "@/types/database";
import { formatZl } from "@/lib/deposit";
import { escapeHtml } from "@/lib/html";
import { PARTNER_EXTENSION_REFUSAL } from "@/lib/partner";
import { maintenanceBlocksBooking, maintenanceBlocksSettlement } from "@/lib/maintenance";
import {
  getOwnerPayoutAccount,
  OWNER_PAYOUT_UNAVAILABLE,
  requestOwnerPayoutSetup,
} from "@/lib/owner-payout";

/**
 * What this booking costs, in the order of trust: the amounts locked on the
 * row when the renter confirmed it, otherwise the listing's current price
 * (bookings created before the lock existed). Both payment routes go
 * through here so a card payment and a declared transfer can never quote
 * two different numbers for the same booking.
 */
async function resolveBookingAmounts(
  booking: {
    total_price: number | null;
    platform_fee_amount: number | null;
    owner_id: string;
    start_date: string;
    end_date: string;
  },
  car: { price_per_day: number; price_per_month: number | null },
  bookingId: string
): Promise<{ commission: number; gross: number }> {
  if (booking.total_price !== null && booking.platform_fee_amount !== null) {
    return {
      gross: Number(booking.total_price),
      commission: Number(booking.platform_fee_amount),
    };
  }

  const { total: rentalTotal } = calculateBookingPrice(
    Number(car.price_per_day),
    car.price_per_month !== null ? Number(car.price_per_month) : null,
    booking.start_date,
    booking.end_date
  );
  const { commission, gross } = applyCommission(
    rentalTotal,
    await getOwnerCommissionRate(booking.owner_id, { bookingId })
  );
  return { commission, gross };
}

type BookingCar = { brand: string; model: string; price_per_day: number; price_per_month: number | null };

const CAR_CHECK_FAILED = "Nie udało się sprawdzić auta. Spróbuj ponownie za chwilę.";
const CAR_GONE =
  "Tego auta nie ma już w GoMambo, więc tej rezerwacji nie da się opłacić. Napisz do nas przez czat — pomożemy.";

/**
 * The car of a booking whose renter was just checked (renter_id === user.id),
 * read with the service role. The cars SELECT policy hides a listing that is
 * paused or back in review, and an accepted booking stays valid and payable
 * then — through the renter's session the embed came back null, and the
 * renter was told the owner's payouts were not set up.
 */
async function readBookingCar(carId: string): Promise<{ car: BookingCar; error?: never } | { car?: never; error: string }> {
  const { data, error } = await createAdminClient()
    .from("cars")
    .select("brand, model, price_per_day, price_per_month")
    .eq("id", carId)
    .maybeSingle();
  if (error) {
    console.error("[payment] could not read the booking's car", { carId, code: error.code });
    return { error: CAR_CHECK_FAILED };
  }
  if (!data) return { error: CAR_GONE };
  return { car: data };
}

/**
 * Why a renter's payment cannot start while the owner's payouts are not set
 * up. The owner gets a notice (at most once a day, requestOwnerPayoutSetup),
 * and the renter hears about it only when it really exists.
 */
function payoutMissingMessage(lead: string, ownerAsked: boolean, tail: string): string {
  return `Konfiguracja wypłat po stronie wynajmującego nie jest jeszcze ukończona, więc ${lead}.${
    ownerAsked ? " Poprosiliśmy wynajmującego o dokończenie konfiguracji wypłat." : ""
  } ${tail}`;
}

export async function createBookingCheckoutSession(
  bookingId: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // The first payment of a rental is where money starts to move; during
  // maintenance only admins and maintenance_bypass accounts get here
  // (src/lib/maintenance.ts).
  const maintenanceBlock = await maintenanceBlocksBooking(supabase, user.id);
  if (maintenanceBlock) return { error: maintenanceBlock };

  const { data: booking } = await supabase
    .from("bookings")
    .select(
      `id, car_id, owner_id, renter_id, status, payment_status, start_date, end_date,
       stripe_checkout_session_id, total_price, platform_fee_amount`
    )
    .eq("id", bookingId)
    .single();

  if (!booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }
  if (booking.status !== "accepted") {
    return { error: "Ta rezerwacja nie jest jeszcze zaakceptowana przez właściciela." };
  }
  if (booking.payment_status !== "unpaid") {
    return { error: "Ta rezerwacja została już opłacona." };
  }

  // A paused or taken-down car does not block the payment: the accepted
  // booking stays valid.
  const carRead = await readBookingCar(booking.car_id);
  if (carRead.error !== undefined) return { error: carRead.error };
  const car = carRead.car;

  // Service role: since 0054 a renter's session cannot read the owner's
  // profile row, and the payout account must never reach the browser.
  const ownerPayout = await getOwnerPayoutAccount(createAdminClient(), booking.owner_id);
  if (ownerPayout.kind === "unavailable") return { error: OWNER_PAYOUT_UNAVAILABLE };
  if (ownerPayout.kind === "missing") {
    // "Spróbuj później" was a false promise: nothing about waiting fixes
    // this, so the renter had no way forward at all and no idea why.
    const ownerAsked = await requestOwnerPayoutSetup(createAdminClient(), booking.owner_id);
    return {
      error: payoutMissingMessage(
        "nie możemy teraz przyjąć płatności za to auto",
        ownerAsked,
        "Napisz do nas, jeśli zależy Ci na tym terminie."
      ),
    };
  }

  const admin = createAdminClient();

  const previous = await settlePreviousSession(booking.stripe_checkout_session_id);
  if (previous.kind === "blocked") {
    return { error: previous.error };
  }
  if (previous.kind === "paid") {
    // Stripe says this booking was already paid but the row still says
    // otherwise — the webhook never arrived. Record it here instead of
    // dead-ending the renter behind "already paid, refresh" forever.
    const { data: healed } = await admin
      .from("bookings")
      .update({
        payment_status: "paid",
        stripe_checkout_session_id: previous.sessionId,
        ...(previous.amountTotalPln !== null ? { total_price: previous.amountTotalPln } : {}),
        ...(previous.applicationFeePln !== null
          ? { platform_fee_amount: previous.applicationFeePln }
          : {}),
      })
      .eq("id", bookingId)
      .eq("payment_status", "unpaid")
      .select("id")
      .single();

    // Only notify if this call is the one that flipped the row — a webhook
    // landing concurrently must not produce a second owner notification.
    if (healed) {
      // Same as the webhook: a trip starting soon needs its selfie and its
      // deposit asked for now, not at the next daily run.
      await requestVerificationIfDue(admin, bookingId);
      await requestDepositIfDue(admin, bookingId);
      await notifyUser({
        userId: booking.owner_id,
        type: "booking_paid",
        subject: "Płatność za wynajem otrzymana",
        body: `Najemca opłacił wynajem ${car.brand} ${car.model}. Rezerwacja jest potwierdzona.`,
        emailHtml: `
          <p>Najemca opłacił rezerwację — ${escapeHtml(`${car.brand} ${car.model}`)}.</p>
          <p><a href="${SITE_URL}/dashboard/bookings">Przejdź do rezerwacji →</a></p>
        `,
        link: "/dashboard/bookings",
      });
    }
    revalidatePath("/dashboard/rentals");
    redirect(`${SITE_URL}/dashboard/rentals?payment=success`);
  }

  // The renter pays the owner's price plus the platform fee; the owner is
  // transferred their full listed price. The pair was locked onto the
  // booking when it was confirmed — recomputing here would silently follow
  // a price the owner changed afterwards. Older bookings predate the lock
  // and still have to be priced from the listing.
  const { commission: platformFee, gross } = await resolveBookingAmounts(booking, car, bookingId);
  const ownerAccountId = ownerPayout.accountId;
  const renterEmail = user.email ?? "";

  // The deposit is not part of this payment any more: it is paid on its own,
  // two days before pickup (payDeposit below), so the rental itself can be
  // paid by BLIK or by transfer like any other.
  const rentalResult = await createRentalCheckoutSession({
    bookingId,
    ownerStripeAccountId: ownerAccountId,
    totalPricePln: gross,
    platformFeePln: platformFee,
    description: `Wynajem: ${car.brand} ${car.model}`,
    renterEmail,
    successUrl: `${SITE_URL}/dashboard/rentals?payment=success`,
    cancelUrl: `${SITE_URL}/dashboard/rentals?payment=cancelled`,
  });
  if (!rentalResult.ok) {
    return { error: rentalResult.error };
  }

  // Uses the admin client only for these writes: total_price and the
  // session id aren't user-editable anywhere, so there's no RLS reason to
  // route them through the session client, and it keeps this action
  // consistent with the rest of the money-writing code paths.
  const { error: bookingUpdateError } = await admin
    .from("bookings")
    .update({
      total_price: gross,
      platform_fee_amount: platformFee,
      stripe_checkout_session_id: rentalResult.data.sessionId,
      // The renter may have declared a bank transfer earlier and changed
      // their mind — take the booking back off the admin's transfer list
      // so nobody confirms a transfer that is never coming.
      payment_method: "stripe",
    })
    .eq("id", bookingId);
  // Without this row the webhook can't match the payment to the booking and
  // the fee can't be reconciled — better to have the renter retry than to
  // send them to Stripe for a charge nothing tracks. The unused Checkout
  // Session simply expires.
  if (bookingUpdateError) {
    console.error("createBookingCheckoutSession: booking update failed", bookingUpdateError);
    return { error: "Nie udało się zapisać płatności. Spróbuj ponownie za chwilę." };
  }

  redirect(rentalResult.data.url);
}

/**
 * Alternative to Stripe Checkout: the renter declares they are paying by
 * bank transfer. Nothing is marked paid here — an admin confirms the money
 * actually arrived (src/app/admin/przelewy). The amounts are locked in now
 * so the renter and the admin are looking at the same number.
 *
 * Covers the rental only. A car's deposit is always paid separately through
 * Stripe (payDeposit), two days before pickup, whichever way the rental was
 * paid.
 */
export async function declareBankTransfer(bookingId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const maintenanceBlock = await maintenanceBlocksBooking(supabase, user.id);
  if (maintenanceBlock) return { error: maintenanceBlock };

  const { data: booking } = await supabase
    .from("bookings")
    .select(
      `id, car_id, owner_id, renter_id, status, payment_status, start_date, end_date,
       stripe_checkout_session_id, total_price, platform_fee_amount`
    )
    .eq("id", bookingId)
    .single();

  if (!booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }
  if (booking.status !== "accepted") {
    return { error: "Ta rezerwacja nie jest jeszcze potwierdzona." };
  }
  if (booking.payment_status !== "unpaid") {
    return { error: "Ta rezerwacja została już opłacona." };
  }

  // Service role, as in createBookingCheckoutSession: a paused car still
  // has a payable booking.
  const carRead = await readBookingCar(booking.car_id);
  if (carRead.error !== undefined) return { error: carRead.error };
  const car = carRead.car;

  const { commission, gross } = await resolveBookingAmounts(booking, car, bookingId);

  const admin = createAdminClient();

  // A Checkout Session the renter opened a moment ago stays payable for
  // ~24h. Switching to a transfer without killing it is how the same rental
  // gets paid twice — once by card and once by wire — so this path settles
  // the old session exactly like createBookingCheckoutSession does.
  const previous = await settlePreviousSession(booking.stripe_checkout_session_id);
  if (previous.kind === "blocked") {
    return { error: previous.error };
  }
  if (previous.kind === "paid") {
    // The card went through after all; there is nothing left to transfer.
    const { data: healed } = await admin
      .from("bookings")
      .update({
        payment_status: "paid",
        stripe_checkout_session_id: previous.sessionId,
        ...(previous.amountTotalPln !== null ? { total_price: previous.amountTotalPln } : {}),
        ...(previous.applicationFeePln !== null
          ? { platform_fee_amount: previous.applicationFeePln }
          : {}),
      })
      .eq("id", bookingId)
      .eq("payment_status", "unpaid")
      .select("id")
      .single();
    if (healed) {
      await requestVerificationIfDue(admin, bookingId);
      await requestDepositIfDue(admin, bookingId);
      await notifyUser({
        userId: booking.owner_id,
        type: "booking_paid",
        subject: "Płatność za wynajem otrzymana",
        body: `Najemca opłacił wynajem ${car.brand} ${car.model}. Rezerwacja jest potwierdzona.`,
        emailHtml: `
          <p>Najemca opłacił rezerwację — ${escapeHtml(`${car.brand} ${car.model}`)}.</p>
          <p><a href="${SITE_URL}/dashboard/bookings">Przejdź do rezerwacji →</a></p>
        `,
        link: "/dashboard/bookings",
      });
    }
    revalidatePath("/dashboard/rentals");
    return {
      error: "Ta rezerwacja została już opłacona kartą — właśnie ją zaksięgowaliśmy. Odśwież stronę.",
    };
  }

  const { data: declared, error } = await admin
    .from("bookings")
    .update({
      payment_method: "bank_transfer",
      total_price: gross,
      platform_fee_amount: commission,
      // Dropped on purpose: the session above is dead, and leaving its id
      // here would make the webhook mistake a real second payment for a
      // redelivered event and skip the refund.
      stripe_checkout_session_id: null,
    })
    .eq("id", bookingId)
    .eq("payment_status", "unpaid")
    // Re-declaring changes nothing — this is what keeps a repeated click (or
    // a script) from filling the admin's inbox with the same alert.
    .neq("payment_method", "bank_transfer")
    .select("id")
    .maybeSingle();
  if (error) {
    return { error: error.message };
  }

  if (declared) {
    const { error: notifyError } = await admin.from("admin_notifications").insert({
      type: "bank_transfer_declared",
      body: `Najemca zadeklarował przelew ${formatZl(gross)} za wynajem ${car.brand} ${car.model} (rezerwacja ${bookingId}). Potwierdź wpłatę, żeby rezerwacja została opłacona.`,
      link: "/admin/przelewy",
    });
    if (notifyError) {
      console.error("[bank-transfer] admin notification insert failed", notifyError);
    }
  }

  revalidatePath("/dashboard/rentals");
  return { error: null };
}

/**
 * The renter pays the security deposit (plus the fee for handling it) —
 * card or BLIK, through a Checkout Session of its own. Only once it has
 * been asked for (requestDepositIfDue, two days before pickup).
 *
 * Same discipline as the rental payment: the previous session is settled
 * first and the new one is only recorded if nobody replaced it in the
 * meantime, so a double click can never leave two payable deposit pages.
 */
export async function payDeposit(bookingId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, renter_id, car_id, status, payment_status, end_date")
    .eq("id", bookingId)
    .single();
  if (!booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }
  // A deposit is only ever asked for on a paid rental; it is settled even
  // during maintenance so a renter is never kept from paying it.
  const maintenanceBlock = await maintenanceBlocksSettlement(supabase, user.id, booking.payment_status);
  if (maintenanceBlock) return { error: maintenanceBlock };
  if (booking.status !== "accepted") {
    return { error: "Ta rezerwacja nie jest już aktywna." };
  }
  // A deposit for a trip that is over secures nothing, and its fee would be
  // paid for nothing; the daily job closes it.
  if (booking.end_date < todayInPoland()) {
    return { error: "Wynajem już się zakończył — kaucji nie trzeba już wpłacać." };
  }

  const admin = createAdminClient();
  const loadDeposit = async () => {
    const { data } = await admin
      .from("booking_deposits")
      .select("*")
      .eq("booking_id", bookingId)
      .maybeSingle();
    return data as BookingDeposit | null;
  };
  let deposit = await loadDeposit();
  if (!deposit) {
    return { error: "O kaucję poprosimy 2 dni przed odbiorem — wtedy ją tu wpłacisz." };
  }
  if (deposit.status === "processing") {
    // Normally a BLIK still settling. But Stripe does not promise the order
    // of its events, and a payment that already failed can be parked here by
    // a late "completed" — ask Stripe instead of turning the renter away
    // until the daily job notices.
    const state = await resolveProcessingDeposit(admin, deposit);
    if (state === "paid") {
      revalidatePath("/dashboard/rentals");
      return { error: "Ta kaucja jest już wpłacona — właśnie ją zaksięgowaliśmy. Odśwież stronę." };
    }
    if (state !== "failed") {
      return { error: "Płatność kaucji jest przetwarzana. Odśwież stronę za chwilę." };
    }
    deposit = await loadDeposit();
    if (!deposit) {
      return { error: "Stan kaucji właśnie się zmienił — odśwież stronę." };
    }
  }
  if (deposit.status !== "requested") {
    return { error: "Kaucja jest już wpłacona albo rozliczona — odśwież stronę." };
  }

  const previous = await settlePreviousSession(deposit.stripe_checkout_session_id);
  if (previous.kind === "blocked") {
    return { error: previous.error };
  }
  if (previous.kind === "paid") {
    // Paid, but the webhook never arrived: record it now instead of asking
    // the renter to pay a second time.
    if (previous.paymentIntentId) {
      await handleDepositPayment(admin, {
        bookingId,
        sessionId: previous.sessionId,
        paymentIntentId: previous.paymentIntentId,
        amountTotalPln: previous.amountTotalPln,
      });
    }
    revalidatePath("/dashboard/rentals");
    return { error: "Ta kaucja jest już wpłacona — właśnie ją zaksięgowaliśmy. Odśwież stronę." };
  }

  // Service role, as in createBookingCheckoutSession: the renter's session
  // cannot read a car that is paused or back in review, and the deposit is
  // still due for the accepted booking. The label only names the car.
  const { data: car } = await admin
    .from("cars")
    .select("brand, model, year")
    .eq("id", booking.car_id)
    .maybeSingle();
  const session = await createDepositPaymentSession({
    bookingId,
    depositPln: Number(deposit.amount),
    feePln: Number(deposit.fee_amount),
    carLabel: car ? `${car.brand} ${car.model} (${car.year})` : "auto",
    renterEmail: user.email ?? "",
    successUrl: `${SITE_URL}/dashboard/rentals?deposit=success`,
    cancelUrl: `${SITE_URL}/dashboard/rentals?deposit=cancelled`,
  });
  if (!session.ok) {
    return { error: session.error };
  }

  // Compare-and-set on the session the renter replaced: if another click
  // (or a payment) got here first, this new session must not stay payable.
  let record = admin
    .from("booking_deposits")
    .update({ stripe_checkout_session_id: session.data.sessionId })
    .eq("booking_id", bookingId)
    .eq("status", "requested");
  record = deposit.stripe_checkout_session_id
    ? record.eq("stripe_checkout_session_id", deposit.stripe_checkout_session_id)
    : record.is("stripe_checkout_session_id", null);
  const { data: recorded } = await record.select("booking_id").maybeSingle();
  if (!recorded) {
    await expireCheckoutSession(session.data.sessionId);
    return { error: "Stan kaucji właśnie się zmienił — odśwież stronę i spróbuj ponownie." };
  }

  redirect(session.data.url);
}

export async function declareExtraChargeBankTransfer(
  extraChargeId: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: extraCharge } = await supabase
    .from("booking_extra_charges")
    .select(
      "id, booking_id, amount_pln, reason, status, stripe_checkout_session_id, bookings(renter_id, status, payment_status)"
    )
    .eq("id", extraChargeId)
    .single();

  const chargeBooking = extraCharge?.bookings as unknown as {
    renter_id: string;
    status: BookingStatus;
    payment_status: PaymentStatus;
  } | null;
  if (!extraCharge || chargeBooking?.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tego zgłoszenia." };
  }
  const maintenanceBlock = await maintenanceBlocksSettlement(supabase, user.id, chargeBooking.payment_status);
  if (maintenanceBlock) return { error: maintenanceBlock };
  if (extraCharge.status !== "requested") {
    return { error: "Ta dopłata została już opłacona lub anulowana." };
  }
  if (chargeBooking.status !== "accepted" && chargeBooking.status !== "completed") {
    return { error: "Ta rezerwacja jest już zamknięta." };
  }

  const admin = createAdminClient();

  // Same reason as on the booking: an open card session for this charge
  // would otherwise stay payable next to the declared transfer.
  const previous = await settlePreviousSession(extraCharge.stripe_checkout_session_id);
  if (previous.kind === "blocked") {
    return { error: previous.error };
  }
  if (previous.kind === "paid") {
    const { data: healedCharge } = await admin
      .from("booking_extra_charges")
      .update({ status: "paid", stripe_checkout_session_id: previous.sessionId })
      .eq("id", extraChargeId)
      .eq("status", "requested")
      .select("id, bookings(owner_id, cars(brand, model))")
      .maybeSingle();
    // This branch runs precisely when the webhook never arrived, so it is
    // the only thing that can tell the owner their money came in. Guarded on
    // the update actually flipping the row so a concurrent webhook can't
    // produce a second notification.
    if (healedCharge) {
      const healedBooking = healedCharge.bookings as unknown as {
        owner_id: string;
        cars: { brand: string; model: string } | null;
      } | null;
      if (healedBooking) {
        const label = healedBooking.cars
          ? `${healedBooking.cars.brand} ${healedBooking.cars.model}`
          : "auto";
        await notifyUser({
          userId: healedBooking.owner_id,
          type: "extra_charge_requested",
          subject: `Dopłata opłacona: ${label}`,
          body: `Najemca opłacił dopłatę ${formatZl(Number(extraCharge.amount_pln))} za ${label}.`,
          emailHtml: `
            <p>Najemca opłacił zgłoszoną przez Ciebie dopłatę — ${escapeHtml(label)}.</p>
            <p><strong>Kwota:</strong> ${formatZl(Number(extraCharge.amount_pln))}</p>
            <p><a href="${SITE_URL}/dashboard/bookings">Zobacz rezerwacje →</a></p>
          `,
          link: "/dashboard/bookings",
        });
      }
    }
    revalidatePath("/dashboard/rentals");
    return { error: "Ta dopłata została już opłacona kartą — odśwież stronę." };
  }

  const { data: declared, error } = await admin
    .from("booking_extra_charges")
    .update({ payment_method: "bank_transfer", stripe_checkout_session_id: null })
    .eq("id", extraChargeId)
    .eq("status", "requested")
    .neq("payment_method", "bank_transfer")
    .select("id")
    .maybeSingle();
  if (error) {
    return { error: error.message };
  }

  if (declared) {
    const { error: notifyError } = await admin.from("admin_notifications").insert({
      type: "bank_transfer_declared",
      body: `Najemca zadeklarował przelew ${formatZl(Number(extraCharge.amount_pln))} za dopłatę (${extraCharge.reason}). Potwierdź wpłatę, żeby zamknąć rozliczenie.`,
      link: "/admin/przelewy",
    });
    if (notifyError) {
      console.error("[bank-transfer] admin notification insert failed", notifyError);
    }
  }

  revalidatePath("/dashboard/rentals");
  return { error: null };
}

// Extending an already-accepted, already-paid booking of a PRIVATE owner's
// car — auto-approved if the extra nights are free (same instant-book
// philosophy as the initial booking, reusing the same overlap guard), no
// separate owner-approval step. A Partner car is refused before any of that:
// the company confirms every booking of its cars, extensions included.
// end_date/total_price on the booking itself are only bumped once
// Stripe confirms payment (webhook, kind === "trip_extension") — never
// optimistically, so an extension can never exist without being paid for.
export async function requestBookingExtension(
  bookingId: string,
  newEndDate: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // An extension is new days of rental, so it waits out maintenance like the
  // first payment does.
  const maintenanceBlock = await maintenanceBlocksBooking(supabase, user.id);
  if (maintenanceBlock) return { error: maintenanceBlock };

  const { data: booking } = await supabase
    .from("bookings")
    .select(
      `id, car_id, owner_id, renter_id, status, payment_status, start_date, end_date, total_price`
    )
    .eq("id", bookingId)
    .single();

  if (!booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tej rezerwacji." };
  }
  // A company's car is never extended from here — every booking of it waits
  // for the company (see PARTNER_EXTENSION_REFUSAL). Read with the service
  // role, not through the cars embed above: RLS hides a car whose listing is
  // back in review or paused, and an unreadable row must not pass as a
  // private car.
  const { data: extensionCar, error: extensionCarError } = await createAdminClient()
    .from("cars")
    .select("partner_id")
    .eq("id", booking.car_id)
    .maybeSingle();
  if (extensionCarError || !extensionCar) {
    return { error: "Nie udało się sprawdzić auta. Spróbuj ponownie za chwilę." };
  }
  if (extensionCar.partner_id) {
    return { error: PARTNER_EXTENSION_REFUSAL };
  }
  if (booking.status !== "accepted") {
    return { error: "Można przedłużyć tylko potwierdzoną rezerwację." };
  }
  if (booking.payment_status !== "paid" || booking.total_price === null) {
    return { error: "Można przedłużyć tylko już opłaconą rezerwację." };
  }
  if (newEndDate <= booking.end_date) {
    return { error: "Nowa data zakończenia musi być późniejsza niż obecna." };
  }
  // Up to the last day of the trip, never after: once it has ended the
  // owner is checking the car and the deposit is being settled, and moving
  // end_date then would reopen a rental that is already being closed.
  if (todayInPoland() > booking.end_date) {
    return { error: "Wynajem już się zakończył — nie można go przedłużyć. Napisz do nas, jeśli potrzebujesz auta dłużej." };
  }
  const { data: extensionDeposit } = await createAdminClient()
    .from("booking_deposits")
    .select("status")
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (
    extensionDeposit &&
    !["requested", "processing", "paid"].includes(extensionDeposit.status)
  ) {
    return { error: "Wynajem jest już rozliczany — nie można go przedłużyć." };
  }

  const deltaStart = toISODate(addDays(new Date(`${booking.end_date}T00:00:00`), 1));
  if (await hasOverlappingBooking(booking.car_id, deltaStart, newEndDate, bookingId)) {
    return { error: "Te dodatkowe dni są już zarezerwowane przez kogoś innego." };
  }

  const carRead = await readBookingCar(booking.car_id);
  if (carRead.error !== undefined) return { error: carRead.error };
  const car = carRead.car;

  // Service role, as in createBookingCheckoutSession.
  const ownerPayout = await getOwnerPayoutAccount(createAdminClient(), booking.owner_id);
  if (ownerPayout.kind === "unavailable") return { error: OWNER_PAYOUT_UNAVAILABLE };
  if (ownerPayout.kind === "missing") {
    const ownerAsked = await requestOwnerPayoutSetup(createAdminClient(), booking.owner_id);
    return {
      error: payoutMissingMessage("przedłużenia nie da się teraz opłacić", ownerAsked, "Napisz do nas przez czat."),
    };
  }

  const pricePerDay = Number(car.price_per_day);
  const pricePerMonth = car.price_per_month !== null ? Number(car.price_per_month) : null;
  const { total: currentRental } = calculateBookingPrice(
    pricePerDay,
    pricePerMonth,
    booking.start_date,
    booking.end_date
  );
  const { total: newRental } = calculateBookingPrice(
    pricePerDay,
    pricePerMonth,
    booking.start_date,
    newEndDate
  );
  // Recomputed from the dates rather than from bookings.total_price: that
  // column holds the GROSS amount (owner's price + platform fee), so
  // subtracting it from a rental total would mix the two and undercharge.
  const additionalRental = Math.round((newRental - currentRental) * 100) / 100;
  if (additionalRental <= 0) {
    // Not a computation failure: past 28 nights the monthly rate takes over
    // and a longer rental can cost the same or less than the current one.
    // Charging 0 would silently hand the owner extra days for nothing, so
    // this stays manual — but say what actually happened.
    return {
      error:
        "Przy stawce miesięcznej cena nie rośnie liniowo i tego przedłużenia nie da się wycenić automatycznie. Napisz do nas przez czat — ustalimy je ręcznie.",
    };
  }
  const { commission: platformFee, gross: additionalGross } = applyCommission(
    additionalRental,
    await getOwnerCommissionRate(booking.owner_id, { bookingId })
  );

  const admin = createAdminClient();

  // Same stale-session hazard as the initial payment: an earlier "Przedłuż"
  // attempt left an open Checkout Session that is still payable. Expire it
  // before creating another, so only one extension can ever be paid.
  const { data: stale } = await admin
    .from("booking_extensions")
    .select("id, stripe_checkout_session_id")
    .eq("booking_id", bookingId)
    .eq("status", "pending")
    .not("stripe_checkout_session_id", "is", null);
  for (const row of stale ?? []) {
    const state = await settlePreviousSession(row.stripe_checkout_session_id);
    if (state.kind === "blocked") {
      return { error: state.error };
    }
    if (state.kind === "paid") {
      // Paid but never applied — the webhook was lost. Applying it now would
      // be unsafe: days that were free when they paid may since have been
      // booked by someone else. Give the money back instead, so the renter
      // can simply extend again, rather than stranding them with a charge
      // and no extension.
      const refund = await refundCheckoutSession(state.sessionId, {
        bookingId,
        kind: "trip_extension",
        extensionId: row.id,
      });
      await admin
        .from("booking_extensions")
        .update({
          status: "expired",
          ...(refund.ok ? { refunded_at: new Date().toISOString() } : {}),
        })
        .eq("id", row.id);
      if (!refund.ok) {
        await reportMoneyFailure(
          "refund_failed",
          `Przedłużenie ${row.id} (rezerwacja ${bookingId}) zostało opłacone sesją ${state.sessionId}, nigdy nie zostało zastosowane, a automatyczny zwrot się nie powiódł (${refund.error}). Zwróć tę płatność ręcznie w Stripe.`
        );
        return {
          error:
            "Poprzednia płatność za przedłużenie nie została zaksięgowana. Zgłosiliśmy to — odezwiemy się do Ciebie.",
        };
      }
      return {
        error:
          "Poprzednia płatność za przedłużenie nie została zaksięgowana, więc ją zwróciliśmy. Spróbuj przedłużyć wynajem jeszcze raz.",
      };
    }
    // Always 'expired': the webhook refuses to apply a non-pending row, and
    // refunds anything that still gets paid on it.
    await admin.from("booking_extensions").update({ status: "expired" }).eq("id", row.id);
  }

  const { data: extension, error: extensionError } = await admin
    .from("booking_extensions")
    .insert({
      booking_id: bookingId,
      new_end_date: newEndDate,
      additional_amount_pln: additionalGross,
    })
    .select("id")
    .single();
  if (extensionError || !extension) {
    return { error: extensionError?.message ?? "Nie udało się utworzyć prośby o przedłużenie." };
  }

  const successUrl = `${SITE_URL}/dashboard/rentals?extension=success`;
  const cancelUrl = `${SITE_URL}/dashboard/rentals?extension=cancelled`;

  const checkoutResult = await createRentalCheckoutSession({
    bookingId,
    ownerStripeAccountId: ownerPayout.accountId,
    totalPricePln: additionalGross,
    platformFeePln: platformFee,
    description: `Przedłużenie wynajmu: ${car.brand} ${car.model}`,
    renterEmail: user.email ?? "",
    successUrl,
    cancelUrl,
    metadata: { kind: "trip_extension", extensionId: extension.id },
  });
  if (!checkoutResult.ok) {
    // The row was inserted before Stripe was called; don't leave an orphan
    // extension with no session behind every failed attempt.
    await admin.from("booking_extensions").delete().eq("id", extension.id);
    return { error: checkoutResult.error };
  }

  // platform_fee_pln is the only record of what Stripe took on an extension
  // (bookings.platform_fee_amount covers just the initial payment) — with
  // per-owner rates that's what makes a promo reconcilable.
  await admin
    .from("booking_extensions")
    .update({ stripe_checkout_session_id: checkoutResult.data.sessionId, platform_fee_pln: platformFee })
    .eq("id", extension.id);

  redirect(checkoutResult.data.url);
}

// Generates a fresh Checkout Session on every click rather than reusing the
// one created when the owner first requested the charge — Checkout
// Sessions expire (~24h), and the renter may not pay right away, so
// re-creating avoids ever handing back a dead link.
export async function payExtraCharge(extraChargeId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: extraCharge } = await supabase
    .from("booking_extra_charges")
    .select(
      `id, booking_id, amount_pln, reason, status, stripe_checkout_session_id,
       bookings(car_id, renter_id, owner_id, payment_status)`
    )
    .eq("id", extraChargeId)
    .single();

  const booking = extraCharge?.bookings as unknown as {
    car_id: string;
    renter_id: string;
    owner_id: string;
    payment_status: PaymentStatus;
  } | null;

  if (!extraCharge || !booking || booking.renter_id !== user.id) {
    return { error: "Nie masz dostępu do tego zgłoszenia." };
  }
  const maintenanceBlock = await maintenanceBlocksSettlement(supabase, user.id, booking.payment_status);
  if (maintenanceBlock) return { error: maintenanceBlock };
  if (extraCharge.status !== "requested") {
    return { error: "Ta dopłata została już opłacona lub anulowana." };
  }
  // Service role, as in readBookingCar: a paused car still has a payable
  // booking, and its charges with it.
  const { data: chargeCar, error: chargeCarError } = await createAdminClient()
    .from("cars")
    .select("brand, model")
    .eq("id", booking.car_id)
    .maybeSingle();
  if (chargeCarError) {
    console.error("[payment] could not read the charge's car", { carId: booking.car_id, code: chargeCarError.code });
    return { error: CAR_CHECK_FAILED };
  }
  if (!chargeCar) return { error: CAR_GONE };

  // Service role, as in createBookingCheckoutSession.
  const ownerPayout = await getOwnerPayoutAccount(createAdminClient(), booking.owner_id);
  if (ownerPayout.kind === "unavailable") return { error: OWNER_PAYOUT_UNAVAILABLE };
  if (ownerPayout.kind === "missing") {
    const ownerAsked = await requestOwnerPayoutSetup(createAdminClient(), booking.owner_id);
    return {
      error: payoutMissingMessage("tej dopłaty nie da się teraz opłacić", ownerAsked, "Napisz do nas przez czat."),
    };
  }

  // This action deliberately re-creates the session on every click, so the
  // one it replaces has to be killed — otherwise both stay payable and the
  // renter can be charged twice for the same damage claim.
  const admin = createAdminClient();

  const previousCharge = await settlePreviousSession(extraCharge.stripe_checkout_session_id);
  if (previousCharge.kind === "blocked") {
    return { error: previousCharge.error };
  }
  if (previousCharge.kind === "paid") {
    // Paid but never recorded (lost webhook). Unlike an extension, nothing
    // here depends on availability, so just record it — no reason to make
    // the renter pay twice or the owner chase money they already have.
    const { data: healedCharge } = await admin
      .from("booking_extra_charges")
      .update({ status: "paid", stripe_checkout_session_id: previousCharge.sessionId })
      .eq("id", extraChargeId)
      .eq("status", "requested")
      .select("id")
      .single();
    if (healedCharge) {
      await notifyUser({
        userId: booking.owner_id,
        type: "extra_charge_requested",
        subject: `Dopłata opłacona: ${chargeCar.brand} ${chargeCar.model}`,
        body: `Najemca opłacił dodatkową opłatę ${formatZl(Number(extraCharge.amount_pln))}.`,
        emailHtml: `
          <p>Najemca opłacił zgłoszoną przez Ciebie dodatkową opłatę na GoMambo.</p>
          <p><strong>Kwota:</strong> ${formatZl(Number(extraCharge.amount_pln))}</p>
          <p><a href="${SITE_URL}/dashboard/bookings">Zobacz rezerwacje →</a></p>
        `,
        link: "/dashboard/bookings",
      });
    }
    return {
      error: "Ta dopłata została już opłacona — właśnie ją zaksięgowaliśmy. Odśwież stronę.",
    };
  }

  const checkoutResult = await createExtraChargeCheckoutSession({
    bookingId: extraCharge.booking_id,
    extraChargeId: extraCharge.id,
    ownerStripeAccountId: ownerPayout.accountId,
    amountPln: Number(extraCharge.amount_pln),
    description: `Dodatkowa opłata: ${chargeCar.brand} ${chargeCar.model}`,
    renterEmail: user.email ?? "",
    successUrl: `${SITE_URL}/dashboard/rentals?extra_charge=success`,
    cancelUrl: `${SITE_URL}/dashboard/rentals?extra_charge=cancelled`,
  });
  if (!checkoutResult.ok) {
    return { error: checkoutResult.error };
  }

  await admin
    .from("booking_extra_charges")
    // payment_method back to stripe: same reason as on the booking above.
    .update({
      stripe_checkout_session_id: checkoutResult.data.sessionId,
      payment_method: "stripe",
    })
    .eq("id", extraChargeId);

  redirect(checkoutResult.data.url);
}
