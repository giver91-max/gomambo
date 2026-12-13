import { NextResponse } from "next/server";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { addDays, toISODate } from "@/lib/calendar";
import { sendPickupInstructionsIfDue } from "@/lib/pickup-instructions";
import { notifyUser } from "@/lib/notify-user";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { DOCUMENTS_EXPIRED_REASON, missingCarDocuments } from "@/lib/car-form";
import { hasAcceptedCurrentTerms } from "@/lib/terms";
import { ownerSideReadyForReview } from "@/app/admin/cars/approval-gate";
import { ADMIN_DIGEST_MIN_AGE_HOURS, buildAdminDigest, type AdminDigestRow } from "@/lib/admin-digest";
import { moderationBodySuffix, moderationStatementHtml } from "@/lib/moderation-statement";
import { recordModerationDecision } from "@/lib/moderation-log";
import { runSelfieRetention } from "@/lib/selfie-retention-job";
import { runOrphanPhotoSweep, runStorageUsageCheck } from "@/lib/storage-housekeeping-job";
import type { IdentityVerificationStatus, PartnerStatus } from "@/types/database";

// How long a Partner has to confirm before the request lapses. Nothing has
// been charged yet, so this costs the customer nothing but their time.
const REQUEST_EXPIRY_HOURS = 24;
import {
  raiseToGoMambo,
  requestBookingVerification,
  VERIFICATION_LEAD_DAYS,
} from "@/lib/booking-verification";
import {
  reconcileDeposits,
  runDepositAutoRefunds,
  runDepositOverdue,
  runDepositReminders,
  runDepositRequests,
  runDepositReviewStart,
  runRetentionTransfers,
} from "@/lib/deposit-service";

// Same inbox as the money alerts (lib/money-alerts.ts).
const ADMIN_ALERT_EMAIL = "user@gomambo.pl";

/**
 * Runs each step of the job isolated: a Stripe or database error in one of
 * them must not stop the pickup mails, the verifications, the money steps or
 * the document checks after it. A failed step is logged and remembered, and
 * the run then reports itself as failed (see the end of GET) instead of
 * answering 200 ok. Each step processes a bounded batch (see
 * deposit-service.ts) and whatever is left is picked up by the next run.
 */
function stepRunner() {
  const failed: { name: string; message: string }[] = [];
  async function step<T>(name: string, run: () => Promise<T>): Promise<T | "error"> {
    try {
      return await run();
    } catch (error) {
      console.error(`[cron] step ${name} failed`, error);
      failed.push({ name, message: error instanceof Error ? error.message : String(error) });
      return "error";
    }
  }
  return { step, failed };
}

/** A query error from supabase-js, turned into a throw the step can catch. */
function queryFailed(what: string, error: { message: string }): Error {
  return new Error(`${what}: ${error.message}`);
}

// Vercel calls this on the schedule in vercel.json and signs the call with
// CRON_SECRET. Fail closed: with no secret configured, anyone who guesses
// the path could make the platform send mail on demand.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[cron] CRON_SECRET is not set — refusing to run");
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const admin = tryCreateAdminClient();
  if (!admin) {
    console.error("[cron] service role client unavailable");
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }

  const today = toISODate(new Date());
  const tomorrow = toISODate(addDays(new Date(), 1));
  const { step, failed } = stepRunner();

  // First, so a trip that became due today has its deposit asked for in the
  // same run as its selfie (the two are requested together).
  const depositsRequested = await step("deposit-requests", () => runDepositRequests(admin));

  const pickup = await step("pickup-instructions", () => runPickupInstructions(admin, today, tomorrow));

  const verificationResult = await step("booking-verifications", () => runBookingVerifications(admin, today));

  // The deposit's day: reminders before pickup, the alarm on pickup day,
  // the owner's review window after return, the automatic refund when it
  // closes, the kept amounts whose objection window closed, and the safety
  // net for anything a webhook or a click left halfway.
  const deposits = {
    requested: depositsRequested,
    reminded: await step("deposit-reminders", () => runDepositReminders(admin)),
    overdue: await step("deposit-overdue", () => runDepositOverdue(admin)),
    reviewsStarted: await step("deposit-review-start", () => runDepositReviewStart(admin)),
    autoRefunded: await step("deposit-auto-refunds", () => runDepositAutoRefunds(admin)),
    retentionsTransferred: await step("deposit-retention-transfers", () => runRetentionTransfers(admin)),
    reconciled: await step("deposit-reconcile", () => reconcileDeposits(admin)),
  };

  const expiredRequests = await step("expire-requests", () => expireStaleRequests(admin, today));
  const carDocuments = await step("car-documents", () => runCarDocumentChecks(admin, today));
  // Off until the owner agrees to the first, irreversible run: the switch is
  // SELFIE_RETENTION_ENABLED in lib/selfie-retention.ts, and while it is off
  // the step reads nothing and reports { enabled: false }.
  const selfiesPurged = await step("selfie-retention", () => runSelfieRetention(admin));
  // Off until the owner agrees to the first, irreversible run, like the step
  // above: ORPHAN_PHOTO_SWEEP_ENABLED in lib/storage-housekeeping.ts. While
  // off it reads nothing and reports { enabled: false }.
  const orphanPhotos = await step("orphan-photos", () => runOrphanPhotoSweep(admin));
  // After the deletions, so the total is what is left: past 700 MB of the
  // plan's 1 GB the admin inbox gets a mail (each account has its own budget,
  // but many accounts together can still fill the plan).
  const storageUsage = await step("storage-usage", () => runStorageUsageCheck(admin, today, ADMIN_ALERT_EMAIL));
  // Last, so it sees the queues as the steps above left them.
  const adminDigest = await step("admin-digest", () => runAdminDigest(admin, today));

  const result = {
    ok: failed.length === 0,
    pickupInstructionsSent: pickup === "error" ? "error" : pickup.sent,
    pickupInstructionsWithheld: pickup === "error" ? "error" : pickup.withheld,
    expiredRequests,
    ...(verificationResult === "error"
      ? { verificationsRequested: "error", verificationsEscalated: "error" }
      : verificationResult),
    deposits,
    carDocuments,
    selfiesPurged,
    orphanPhotos,
    storageUsage,
    adminDigest,
    ...(failed.length > 0 ? { failed: failed.map((f) => f.name) } : {}),
  };

  if (failed.length > 0) {
    // Logs on the Hobby plan are gone within the hour, so a failed step that
    // only logged would never be seen. One mail per failed run: Vercel does
    // not retry a cron call, and a manual re-run cannot double anything for
    // users — every step claims its rows before it sends (pickup timestamp,
    // verification insert, escalation and status claims, reminder date) — so
    // a second mail would only come with a second failure. The 500 marks the
    // run as failed in the Vercel dashboard as well.
    const n = failed.length;
    const howMany =
      n === 1
        ? "1 krok się nie powiódł"
        : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)
          ? `${n} kroki się nie powiodły`
          : `${n} kroków się nie powiodło`;
    await sendNotificationEmail({
      to: ADMIN_ALERT_EMAIL,
      subject: `GoMambo: codzienne zadanie — ${howMany}`,
      html: `
        <p>Codzienne zadanie (${escapeHtml(today)}) wykonało pozostałe kroki, ale te się nie powiodły:</p>
        <ul>${failed
          .map((f) => `<li><strong>${escapeHtml(f.name)}</strong>: ${escapeHtml(f.message.slice(0, 500))}</li>`)
          .join("")}</ul>
        <p>Następne uruchomienie (jutro o 7:00 UTC) nadrobi to, co zostało do zrobienia.${
          failed.some((f) => f.name === "car-documents")
            ? " Wyjątek: przypomnienia o OC i przeglądzie na 30 i 7 dni przed terminem idą tylko w ten jeden dzień, więc dzisiejsze mogły przepaść."
            : ""
        }</p>
      `,
    });
    return NextResponse.json(result, { status: 500 });
  }

  return NextResponse.json(result);
}

/**
 * Pickup details for trips starting today or tomorrow. The mail body, the
 * withholding rule and the one-send claim all live in
 * sendPickupInstructionsIfDue, because an approval landing after this job
 * has run must be able to send the same thing.
 */
async function runPickupInstructions(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  today: string,
  tomorrow: string
): Promise<{ sent: number; withheld: number }> {
  const { data: due, error } = await admin
    .from("bookings")
    .select("id")
    // A RANGE, not an exact match on tomorrow: instant book means a rental
    // can be booked and paid after today's run for a trip starting tomorrow
    // — or today. Those renters have the least time to ask anything.
    .gte("start_date", today)
    .lte("start_date", tomorrow)
    .eq("status", "accepted")
    .eq("payment_status", "paid")
    .is("pickup_instructions_sent_at", null);
  if (error) throw queryFailed("pickup instructions query", error);

  let sent = 0;
  let withheld = 0;
  for (const booking of due ?? []) {
    if (await sendPickupInstructionsIfDue(admin, booking.id)) {
      sent += 1;
    } else {
      withheld += 1;
    }
  }
  return { sent, withheld };
}

/**
 * Opens the pre-rental verification VERIFICATION_LEAD_DAYS before each trip,
 * and hands GoMambo the ones nobody acted on before the last day. Rafał's
 * rule: the owner must actually confirm — silence is not consent — but a
 * paid trip is never cancelled just because the owner was away, so it
 * escalates to a human instead.
 */
async function runBookingVerifications(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  today: string
): Promise<{ verificationsRequested: number; verificationsEscalated: number }> {
  const leadDate = toISODate(addDays(new Date(), VERIFICATION_LEAD_DAYS));

  // Everything from today up to the lead date: a booking made less than two
  // days out never has a T-2 moment, and those are the riskiest of all, so
  // they are asked as soon as the job next runs.
  // A failed query is collected rather than thrown straight away, so the
  // escalation half below still runs; the step fails at the end.
  const errors: string[] = [];

  const { data: due, error: dueError } = await admin
    .from("bookings")
    .select("id, renter_id, start_date, cars(brand, model, year)")
    .gte("start_date", today)
    .lte("start_date", leadDate)
    .eq("status", "accepted")
    .eq("payment_status", "paid");
  if (dueError) errors.push(`verification requests query: ${dueError.message}`);

  let requested = 0;
  for (const booking of due ?? []) {
    const car = booking.cars as unknown as { brand: string; model: string; year: number } | null;
    const created = await requestBookingVerification(admin, {
      id: booking.id,
      renter_id: booking.renter_id,
      start_date: booking.start_date,
      carLabel: car ? `${car.brand} ${car.model} (${car.year})` : "auto",
    });
    if (created) requested += 1;
  }

  // The 24-hour deadline. Rafał's rule: confirmation has to happen at the
  // latest 24h before pickup — after that it is either an urgent phone call
  // to the renter or a cancellation, and both are human decisions, so this
  // only raises the alarm.
  //
  // requested_at < today stops a row created seconds earlier in the loop
  // above from being flagged in the same run: a trip booked for tomorrow
  // would otherwise reach the renter's inbox and the urgent queue at the
  // same moment, giving nobody a chance to act.
  const deadline = toISODate(addDays(new Date(), 1));
  const { data: stale, error: staleError } = await admin
    .from("booking_verifications")
    .select("booking_id, status, bookings!inner(start_date, status, renter_id, owner_id, cars(brand, model, year))")
    .in("status", ["pending_renter", "pending_owner"])
    .is("escalated_at", null)
    .lt("requested_at", today)
    .lte("bookings.start_date", deadline)
    .eq("bookings.status", "accepted");
  if (staleError) errors.push(`verification escalations query: ${staleError.message}`);

  let escalated = 0;
  for (const row of stale ?? []) {
    const { data: claimed } = await admin
      .from("booking_verifications")
      .update({ status: "escalated", escalated_at: new Date().toISOString() })
      .eq("booking_id", row.booking_id)
      .is("escalated_at", null)
      .select("booking_id")
      .maybeSingle();
    if (!claimed) continue;

    const booking = row.bookings as unknown as {
      cars: { brand: string; model: string; year: number } | null;
    } | null;
    const car = booking?.cars;
    const carLabel = car ? `${car.brand} ${car.model} (${car.year})` : "auto";

    const waitingOn =
      row.status === "pending_renter"
        ? "Najemca nie przesłał selfie na 24 h przed odbiorem."
        : "Wynajmujący nie potwierdził najemcy na 24 h przed odbiorem.";

    await raiseToGoMambo(admin, row.booking_id, carLabel, `${waitingOn} Skontaktuj się pilnie albo anuluj rezerwację.`);

    // Both sides get told directly, because the deadline has passed and a
    // notification nobody reads is not a contact attempt.
    const bookingRow = row.bookings as unknown as { renter_id: string; owner_id: string } | null;
    if (bookingRow) {
      await notifyUser({
        userId: bookingRow.renter_id,
        type: "booking_verification_requested",
        subject: `PILNE: potwierdź tożsamość — odbiór ${carLabel} jutro`,
        body:
          row.status === "pending_renter"
            ? `Bez selfie nie wydamy auta. Zrób je teraz albo odezwij się do nas — inaczej będziemy musieli odwołać rezerwację.`
            : `Czekamy na potwierdzenie od wynajmującego. Zajmujemy się tym — odezwiemy się do Ciebie.`,
        emailHtml: `
          <p><strong>Odbiór auta jest jutro, a potwierdzenie tożsamości wciąż nie jest gotowe.</strong></p>
          <p>${escapeHtml(waitingOn)}</p>
          <p>Skontaktuj się z nami niezwłocznie — bez potwierdzenia nie możemy wydać auta i rezerwacja może zostać odwołana ze zwrotem wpłaty.</p>
          <p><a href="${SITE_URL}/dashboard/rentals">Otwórz rezerwację →</a></p>
        `,
        link: "/dashboard/rentals",
      });

      if (row.status === "pending_owner") {
        await notifyUser({
          userId: bookingRow.owner_id,
          type: "booking_verification_pending_owner",
          subject: `PILNE: potwierdź najemcę — wydanie ${carLabel} jutro`,
          body: "Bez Twojego potwierdzenia nie wyślemy najemcy danych do odbioru. Zostało mniej niż 24 h.",
          emailHtml: `
            <p><strong>Wydanie auta jest jutro, a najemca wciąż nie jest przez Ciebie potwierdzony.</strong></p>
            <p>Bez tego nie wyślemy mu numeru rejestracyjnego ani kontaktu do Ciebie. Jeśli nie zdążysz, zrobi to za Ciebie GoMambo.</p>
            <p><a href="${SITE_URL}/dashboard/bookings">Potwierdź teraz →</a></p>
          `,
          link: "/dashboard/bookings",
        });
      }
    }
    escalated += 1;
  }

  if (errors.length > 0) {
    throw new Error(`${errors.join("; ")} (requested ${requested}, escalated ${escalated})`);
  }
  return { verificationsRequested: requested, verificationsEscalated: escalated };
}

/**
 * A Partner booking waits at 'requested' until the company confirms it.
 * Nothing else in the system ever touches that state, so an unanswered
 * request would sit there for ever — blocking nothing, but leaving the
 * customer waiting for an answer that is never coming and the dates
 * ambiguous for everyone.
 *
 * Nobody has paid at this point (payment requires 'accepted'), so expiring a
 * request costs no money and needs no refund.
 */
async function expireStaleRequests(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  today: string
): Promise<number> {
  const cutoff = new Date(Date.now() - REQUEST_EXPIRY_HOURS * 60 * 60 * 1000).toISOString();

  const { data: stale, error } = await admin
    .from("bookings")
    .select("id, renter_id, owner_id, start_date, end_date, created_at, cars(brand, model, year)")
    .eq("status", "requested")
    // Unanswered for too long, OR the dates have simply passed — a request
    // for last week can never become a rental.
    // Quoted on purpose: an ISO timestamp carries dots and a colon, and
    // PostgREST's or() grammar is delimiter-based. The other .or() calls in
    // this codebase pass bare uuids, which have no reserved characters.
    .or(`created_at.lt."${cutoff}",start_date.lt."${today}"`);
  if (error) throw queryFailed("stale requests query", error);

  let expired = 0;
  for (const booking of stale ?? []) {
    const { data: claimed } = await admin
      .from("bookings")
      .update({ status: "declined" })
      .eq("id", booking.id)
      .eq("status", "requested")
      .select("id")
      .maybeSingle();
    if (!claimed) continue;

    const car = booking.cars as unknown as { brand: string; model: string; year: number } | null;
    const label = car ? `${car.brand} ${car.model} (${car.year})` : "auto";

    await notifyUser({
      userId: booking.renter_id,
      type: "booking_declined",
      subject: `Rezerwacja wygasła: ${label}`,
      body: `Wypożyczalnia nie potwierdziła rezerwacji ${label} (${booking.start_date} – ${booking.end_date}) na czas. Nie pobraliśmy żadnej płatności — wybierz inny termin albo inne auto.`,
      emailHtml: `
        <p>Twoja rezerwacja wygasła, bo wypożyczalnia nie potwierdziła jej na czas.</p>
        <ul>
          <li><strong>Auto:</strong> ${escapeHtml(label)}</li>
          <li><strong>Termin:</strong> ${booking.start_date} – ${booking.end_date}</li>
        </ul>
        <p><strong>Nie pobraliśmy żadnej płatności</strong> — płatność następuje dopiero po potwierdzeniu.</p>
        <p><a href="${SITE_URL}/auta">Zobacz inne auta →</a></p>
      `,
      link: "/dashboard/rentals",
    });

    await notifyUser({
      userId: booking.owner_id,
      type: "booking_declined",
      subject: `Niepotwierdzona rezerwacja wygasła: ${label}`,
      body: `Rezerwacja ${label} na ${booking.start_date} – ${booking.end_date} wygasła, bo nie została potwierdzona w ciągu ${REQUEST_EXPIRY_HOURS} godzin.`,
      emailHtml: `
        <p>Rezerwacja wygasła, bo nie została potwierdzona w ciągu ${REQUEST_EXPIRY_HOURS} godzin.</p>
        <ul>
          <li><strong>Auto:</strong> ${escapeHtml(label)}</li>
          <li><strong>Termin:</strong> ${booking.start_date} – ${booking.end_date}</li>
        </ul>
        <p>Szybsze potwierdzanie to mniej straconych rezerwacji — klient w tym czasie szuka dalej.</p>
        <p><a href="${SITE_URL}/dashboard/bookings">Twoje rezerwacje →</a></p>
      `,
      link: "/dashboard/bookings",
    });

    expired += 1;
  }

  return expired;
}

// Days before an OC policy or inspection ends on which the owner is reminded.
// Matched exactly against today's date; the pause is the safety net for a day
// the job did not run.
const DOCUMENT_REMINDER_DAYS = [30, 7];

const plDate = (iso: string) => iso.split("-").reverse().join(".");

type CarDocumentRow = {
  car_id: string;
  insurance_valid_until: string | null;
  inspection_valid_until: string | null;
  cars: { owner_id: string; brand: string; model: string; status: string } | null;
};

/**
 * Keeps the catalogue to cars that may legally be driven (0051). Owners are
 * reminded 30 and 7 days before their OC policy or technical inspection
 * runs out; on the day after, the listing is paused — renting out a car
 * without OC is a UFG penalty for the driver and leaves a renter uninsured.
 * enforce_car_update_rules keeps it paused until a current document is in.
 */
async function runCarDocumentChecks(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  today: string
): Promise<{ paused: number; reminded: number }> {
  let paused = 0;
  let reminded = 0;
  // Collected, not thrown at once, so a failed pause query does not also
  // cost the day's reminders; the step fails at the end. Until now these
  // only reached console.error and the run still answered 200 ok.
  const errors: string[] = [];

  const { data: expired, error: expiredError } = await admin
    .from("car_private")
    .select("car_id, insurance_valid_until, inspection_valid_until, cars!inner(owner_id, brand, model, status)")
    .or(`insurance_valid_until.lt.${today},inspection_valid_until.lt.${today}`)
    .eq("cars.status", "approved");
  if (expiredError) errors.push(`expired car documents query: ${expiredError.message}`);

  for (const row of (expired ?? []) as unknown as CarDocumentRow[]) {
    if (!row.cars) continue;
    const { data: moved } = await admin
      .from("cars")
      .update({ status: "paused", rejection_reason: DOCUMENTS_EXPIRED_REASON })
      .eq("id", row.car_id)
      .eq("status", "approved")
      .select("id");
    if (!moved?.length) continue;
    paused += 1;

    const insuranceExpired = !!row.insurance_valid_until && row.insurance_valid_until < today;
    const inspectionExpired = !!row.inspection_valid_until && row.inspection_valid_until < today;
    const what = [
      insuranceExpired ? `polisa OC (ważna do ${plDate(row.insurance_valid_until!)})` : null,
      inspectionExpired ? `badanie techniczne (ważne do ${plDate(row.inspection_valid_until!)})` : null,
    ]
      .filter(Boolean)
      .join(" i ");
    // The verb agrees with what expired: "polisa" is feminine, "badanie"
    // neuter, both together plural ("Wygasła badanie" used to be mailed).
    const expired = insuranceExpired && inspectionExpired ? "Wygasły" : inspectionExpired ? "Wygasło" : "Wygasła";
    const carLabel = `${row.cars.brand} ${row.cars.model}`;
    // An automated moderation decision (DSA art. 17): the statement says a
    // machine took it, it reaches the owner even with e-mails turned off,
    // and it goes to the register without a decider.
    const facts = `${expired} ${what} auta ${carLabel}.`;
    await notifyUser({
      userId: row.cars.owner_id,
      type: "car_documents",
      alwaysEmail: true,
      subject: `Wstrzymaliśmy ogłoszenie: ${carLabel}`,
      body: `${expired} ${what} auta ${carLabel}, więc ogłoszenie jest wstrzymane. Dodaj aktualny dokument i jego datę w edycji auta — sprawdzimy go i przywrócimy ogłoszenie.${moderationBodySuffix("car_documents")}`,
      emailHtml: `
        <p>${expired} ${escapeHtml(what)} auta <strong>${escapeHtml(carLabel)}</strong>, więc wstrzymaliśmy ogłoszenie — bez ważnego OC i przeglądu auta nie wolno wynajmować.</p>
        ${moderationStatementHtml({
          kind: "car_paused_documents",
          facts,
          ground: "car_documents",
          automation: {
            kind: "automated",
            how: "codzienne sprawdzenie dat ważności polisy OC i badania technicznego podanych w ogłoszeniu",
          },
        })}
        <p>Dodaj aktualny dokument i jego datę w edycji auta. Sprawdzimy go i przywrócimy ogłoszenie.</p>
        <p><a href="${SITE_URL}/dashboard/cars/${row.car_id}/edit">Przejdź do edycji auta →</a></p>
      `,
      link: `/dashboard/cars/${row.car_id}/edit`,
    });
    await recordModerationDecision({
      kind: "car_paused_documents",
      targetId: row.car_id,
      targetLabel: carLabel,
      affectedUserId: row.cars.owner_id,
      ground: "car_documents",
      facts,
      automation: "automated",
      decidedBy: null,
    });
  }

  // Reminders: every document ending in exactly 30 or 7 days, one message per
  // car. The day is claimed on car_private.documents_reminded_on first, the
  // same claim-then-send as the rest of this job, so a second run on the same
  // day sends nothing.
  const due = new Map<string, { row: CarDocumentRow; items: string[] }>();
  for (const days of DOCUMENT_REMINDER_DAYS) {
    const target = toISODate(addDays(new Date(), days));
    const { data: rows, error: dueError } = await admin
      .from("car_private")
      .select("car_id, insurance_valid_until, inspection_valid_until, cars!inner(owner_id, brand, model, status)")
      .or(`insurance_valid_until.eq.${target},inspection_valid_until.eq.${target}`)
      .in("cars.status", ["approved", "paused", "pending"]);
    if (dueError) errors.push(`car document reminders query (${days} days): ${dueError.message}`);

    for (const row of (rows ?? []) as unknown as CarDocumentRow[]) {
      if (!row.cars) continue;
      const entry = due.get(row.car_id) ?? { row, items: [] };
      if (row.insurance_valid_until === target) {
        entry.items.push(`polisa OC kończy się ${plDate(target)} (za ${days} dni)`);
      }
      if (row.inspection_valid_until === target) {
        entry.items.push(`badanie techniczne kończy się ${plDate(target)} (za ${days} dni)`);
      }
      due.set(row.car_id, entry);
    }
  }

  for (const [carId, { row, items }] of Array.from(due.entries())) {
    const { data: claimed } = await admin
      .from("car_private")
      .update({ documents_reminded_on: today })
      .eq("car_id", carId)
      .or(`documents_reminded_on.is.null,documents_reminded_on.neq.${today}`)
      .select("car_id");
    if (!claimed?.length || !row.cars) continue;

    const carLabel = `${row.cars.brand} ${row.cars.model}`;
    const summary = items.join("; ");
    await notifyUser({
      userId: row.cars.owner_id,
      type: "car_documents",
      subject: `Kończą się dokumenty auta: ${carLabel}`,
      body: `${carLabel}: ${summary}. Dodaj nowy dokument i datę w edycji auta przed tym dniem, inaczej ogłoszenie zostanie wstrzymane.`,
      emailHtml: `
        <p>Auto <strong>${escapeHtml(carLabel)}</strong>:</p>
        <ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
        <p>Dodaj nowy dokument i jego datę w edycji auta przed tym dniem — inaczej wstrzymamy ogłoszenie, bo bez ważnego OC i przeglądu auta nie wolno wynajmować. Po zmianie ogłoszenie na chwilę wróci do naszej weryfikacji.</p>
        <p><a href="${SITE_URL}/dashboard/cars/${carId}/edit">Przejdź do edycji auta →</a></p>
      `,
      link: `/dashboard/cars/${carId}/edit`,
    });
    reminded += 1;
  }

  if (errors.length > 0) {
    throw new Error(`${errors.join("; ")} (paused ${paused}, reminded ${reminded})`);
  }
  return { paused, reminded };
}

type AdminDigestResult = {
  verifications: number;
  cars: number;
  partners: number;
  carsWaitingOnOwner: number;
  partnersWaitingOnCompany: number;
  sent: boolean;
};

type DigestCarRow = {
  id: string;
  brand: string;
  model: string;
  year: number;
  owner_id: string;
  partner_id: string | null;
  updated_at: string;
  owner: { full_name: string | null; terms_version: string | null } | null;
  partners: { status: PartnerStatus; trade_name: string } | null;
  car_private:
    | {
        registration_number: string | null;
        insurance_document_path: string | null;
        insurance_valid_until: string | null;
        inspection_valid_until: string | null;
        rental_right_confirmed_at: string | null;
      }
    | {
        registration_number: string | null;
        insurance_document_path: string | null;
        insurance_valid_until: string | null;
        inspection_valid_until: string | null;
        rental_right_confirmed_at: string | null;
      }[]
    | null;
};

/**
 * N6: one mail a day to the admin inbox listing what has waited on GoMambo
 * itself for more than a day — identity verifications, cars and companies in
 * review — built by lib/admin-digest.ts. Nothing is sent when nothing waits
 * on GoMambo; items waiting on their owners are only counted. A failed send
 * throws, so the run is marked failed and the failure mail goes out.
 */
async function runAdminDigest(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  today: string
): Promise<AdminDigestResult> {
  const cutoff = new Date(Date.now() - ADMIN_DIGEST_MIN_AGE_HOURS * 3_600_000).toISOString();

  const [verificationsRes, carsRes, partnersRes] = await Promise.all([
    // From updated_at, i.e. the last submission: a resubmission keeps the old
    // created_at, and admin_alerted_at is stamped seconds after the upload.
    admin
      .from("identity_verifications")
      .select("updated_at, user:profiles!identity_verifications_user_id_fkey(full_name)")
      .eq("status", "pending")
      .lt("updated_at", cutoff)
      .order("updated_at"),
    admin
      .from("cars")
      .select(
        `id, brand, model, year, owner_id, partner_id, updated_at,
         owner:profiles(full_name, terms_version),
         partners(status, trade_name),
         car_private(registration_number, insurance_document_path, insurance_valid_until, inspection_valid_until, rental_right_confirmed_at)`
      )
      .eq("status", "pending")
      .lt("updated_at", cutoff)
      .order("updated_at"),
    admin
      .from("partners")
      .select("id, trade_name, city, updated_at, partner_documents(id)")
      .eq("status", "pending")
      .lt("updated_at", cutoff)
      .order("updated_at"),
  ]);
  if (verificationsRes.error) throw queryFailed("admin digest: verifications", verificationsRes.error);
  if (carsRes.error) throw queryFailed("admin digest: cars", carsRes.error);
  if (partnersRes.error) throw queryFailed("admin digest: partners", partnersRes.error);

  const verifications: AdminDigestRow[] = (
    (verificationsRes.data ?? []) as unknown as { updated_at: string; user: { full_name: string | null } | null }[]
  ).map((v) => ({
    label: v.user?.full_name?.trim() || "konto bez imienia",
    waitingSince: v.updated_at,
  }));

  // Whose move it is on each car: the same owner-side rule the owner's panel
  // and the admin card use.
  const cars = (carsRes.data ?? []) as unknown as DigestCarRow[];
  const ownerIds = Array.from(new Set(cars.filter((c) => !c.partner_id).map((c) => c.owner_id)));
  const partnerIds = Array.from(new Set(cars.map((c) => c.partner_id).filter((id): id is string => !!id)));
  const [ownerVerificationsRes, partnerDocumentsRes] = await Promise.all([
    ownerIds.length > 0
      ? admin.from("identity_verifications").select("user_id, status").in("user_id", ownerIds)
      : Promise.resolve({ data: [] as { user_id: string; status: IdentityVerificationStatus }[], error: null }),
    partnerIds.length > 0
      ? admin.from("partner_documents").select("partner_id").in("partner_id", partnerIds)
      : Promise.resolve({ data: [] as { partner_id: string }[], error: null }),
  ]);
  if (ownerVerificationsRes.error) throw queryFailed("admin digest: owner verifications", ownerVerificationsRes.error);
  if (partnerDocumentsRes.error) throw queryFailed("admin digest: company documents", partnerDocumentsRes.error);
  const verificationByOwner = new Map(
    (ownerVerificationsRes.data ?? []).map((v) => [v.user_id, v.status as IdentityVerificationStatus])
  );
  const documentsByPartner = new Map<string, number>();
  for (const doc of partnerDocumentsRes.data ?? []) {
    documentsByPartner.set(doc.partner_id, (documentsByPartner.get(doc.partner_id) ?? 0) + 1);
  }

  const carRows: AdminDigestRow[] = [];
  let carsWaitingOnOwner = 0;
  for (const car of cars) {
    const priv = Array.isArray(car.car_private) ? car.car_private[0] ?? null : car.car_private;
    const expired =
      (!!priv?.insurance_valid_until && priv.insurance_valid_until < today) ||
      (!!priv?.inspection_valid_until && priv.inspection_valid_until < today);
    const onGoMambo =
      missingCarDocuments(priv).length === 0 &&
      !expired &&
      // "Zatwierdź" also waits for the Regulamin in force, which the owner
      // is asked to accept at their next login.
      hasAcceptedCurrentTerms(car.owner?.terms_version) &&
      ownerSideReadyForReview({
        carPartnerId: car.partner_id,
        partner:
          car.partner_id && car.partners ? { partnerId: car.partner_id, status: car.partners.status } : null,
        partnerDocumentCount: car.partner_id ? documentsByPartner.get(car.partner_id) ?? 0 : 0,
        ownerVerification: verificationByOwner.get(car.owner_id) ?? null,
      });
    if (!onGoMambo) {
      carsWaitingOnOwner += 1;
      continue;
    }
    carRows.push({
      label: `${car.brand} ${car.model} (${car.year}) — ${
        car.partners?.trade_name ?? (car.owner?.full_name?.trim() || "właściciel bez imienia")
      }`,
      waitingSince: car.updated_at,
    });
  }

  const partnerRows: AdminDigestRow[] = [];
  let partnersWaitingOnCompany = 0;
  for (const partner of (partnersRes.data ?? []) as unknown as {
    trade_name: string;
    city: string | null;
    updated_at: string;
    partner_documents: { id: string }[] | null;
  }[]) {
    if ((partner.partner_documents ?? []).length === 0) {
      partnersWaitingOnCompany += 1;
      continue;
    }
    partnerRows.push({
      label: `${partner.trade_name}${partner.city ? `, ${partner.city}` : ""}`,
      waitingSince: partner.updated_at,
    });
  }

  const counts = {
    verifications: verifications.length,
    cars: carRows.length,
    partners: partnerRows.length,
    carsWaitingOnOwner,
    partnersWaitingOnCompany,
  };
  const digest = buildAdminDigest(
    { verifications, cars: carRows, partners: partnerRows, carsWaitingOnOwner, partnersWaitingOnCompany },
    SITE_URL
  );
  if (!digest) return { ...counts, sent: false };

  // One a day by the schedule (vercel.json); a manual re-run sends it again,
  // to the admin inbox only.
  const sent = await sendNotificationEmail({ to: ADMIN_ALERT_EMAIL, subject: digest.subject, html: digest.html });
  if (!sent) throw new Error("admin digest e-mail not sent");
  return { ...counts, sent: true };
}
