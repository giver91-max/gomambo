import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { formatDatePl, formatDateTimePl } from "@/lib/calendar";
import { OPERATOR_ADDRESS, OPERATOR_NAME, SITE_URL } from "@/lib/site";
import { firstNameOnly } from "@/lib/utils";
import { APPEAL_TEXT } from "@/lib/moderation-statement";
import { REPORT_DECISIONS, type ReportDecision, type ReportTargetType } from "@/lib/content-report-rules";

// The server half of the public report form (DSA art. 16): what a report
// points at, and the two e-mails to the person who sent it — the receipt and
// the decision. The form's rules live in content-report-rules.ts.

/** Admin alerts inbox, the same as the other alerts (money, damage, cron). */
export const ADMIN_ALERT_EMAIL = "user@gomambo.pl";

const LABEL_MAX = 300;
const SNAPSHOT_MAX = 6000;

export type ResolvedReportTarget = {
  targetType: ReportTargetType;
  /** cars.id, reviews.id, profiles.id or partners.id; null for "other". */
  targetId: string | null;
  label: string;
  url: string | null;
  /** The content as it was when reported: its author may change or remove it later. */
  snapshot: string | null;
  /** Who gets the statement of reasons if the content is acted on. */
  ownerId: string | null;
};

/**
 * What the report points at, read with the service role — but ONLY content
 * that is public anyway: an approved car, a review that is not hidden, the
 * owner or the active company shown on an approved car. Anything else reads
 * as "not found", so the public page cannot be used to learn about cars in
 * review, rejected cars or hidden reviews. For "profile" and "partner" the
 * id is the id of the car whose page the report came from.
 */
export async function resolveReportTarget(
  admin: SupabaseClient<Database>,
  type: ReportTargetType,
  paramId: string | null,
  contentUrl: string | null
): Promise<ResolvedReportTarget | null> {
  const target = await resolve(admin, type, paramId, contentUrl);
  if (!target) return null;
  return {
    ...target,
    label: target.label.slice(0, LABEL_MAX),
    snapshot: target.snapshot === null ? null : target.snapshot.slice(0, SNAPSHOT_MAX),
  };
}

async function resolve(
  admin: SupabaseClient<Database>,
  type: ReportTargetType,
  paramId: string | null,
  contentUrl: string | null
): Promise<ResolvedReportTarget | null> {
  if (type === "other") {
    return {
      targetType: "other",
      targetId: null,
      label: "Inna treść (opisana w zgłoszeniu)",
      url: contentUrl,
      snapshot: null,
      ownerId: null,
    };
  }
  if (!paramId) return null;

  if (type === "review") {
    const { data: review, error } = await admin
      .from("reviews")
      .select("id, rating, comment, car_id, reviewer_id, created_at, deleted_at")
      .eq("id", paramId)
      .maybeSingle();
    if (error) throw new Error(`report target (review): ${error.message}`);
    if (!review || review.deleted_at !== null) return null;
    return {
      targetType: "review",
      targetId: review.id,
      label: `Opinia z ${formatDatePl(review.created_at)} (ocena ${review.rating}/5)`,
      url: `${SITE_URL}/auta/${review.car_id}`,
      snapshot: `Ocena: ${review.rating}/5\n${review.comment ?? "(bez komentarza)"}`,
      ownerId: review.reviewer_id,
    };
  }

  // car, profile and partner all start from a car in the catalogue.
  const { data: car, error: carError } = await admin
    .from("cars")
    .select("id, brand, model, year, city, description, owner_id, partner_id, status")
    .eq("id", paramId)
    .maybeSingle();
  if (carError) throw new Error(`report target (car): ${carError.message}`);
  if (!car || car.status !== "approved") return null;
  const carUrl = `${SITE_URL}/auta/${car.id}`;

  if (type === "car") {
    const label = `Ogłoszenie: ${car.brand} ${car.model} (${car.year}), ${car.city}`;
    return {
      targetType: "car",
      targetId: car.id,
      label,
      url: carUrl,
      snapshot: `${label}\n\n${car.description ?? ""}`,
      ownerId: car.owner_id,
    };
  }

  if (type === "profile") {
    // A company's car shows the company, not a person (see /auta/[id]).
    if (car.partner_id) return null;
    const { data: owner, error } = await admin
      .from("profiles")
      .select("full_name")
      .eq("id", car.owner_id)
      .maybeSingle();
    if (error) throw new Error(`report target (profile): ${error.message}`);
    return {
      targetType: "profile",
      targetId: car.owner_id,
      label: `Profil właściciela auta ${car.brand} ${car.model} (${car.city})`,
      url: carUrl,
      // Only what the site shows: the first name.
      snapshot: `Imię widoczne w serwisie: ${firstNameOnly(owner?.full_name || "") || "—"}`,
      ownerId: car.owner_id,
    };
  }

  // partner
  if (!car.partner_id) return null;
  const { data: partner, error } = await admin
    .from("partners")
    .select("id, trade_name, city, description, status")
    .eq("id", car.partner_id)
    .maybeSingle();
  if (error) throw new Error(`report target (partner): ${error.message}`);
  if (!partner || partner.status !== "active") return null;
  return {
    targetType: "partner",
    targetId: partner.id,
    label: `Wypożyczalnia: ${partner.trade_name}`,
    url: carUrl,
    snapshot: `${partner.trade_name}${partner.city ? `, ${partner.city}` : ""}\n${partner.description ?? ""}`,
    // A company's decisions are mailed to its members (decidePartner).
    ownerId: null,
  };
}

const MAIL_FOOTER = `<p style="color:#888;font-size:12px">GoMambo · ${escapeHtml(OPERATOR_NAME)}, ${escapeHtml(
  OPERATOR_ADDRESS
)} · kontakt@gomambo.pl</p>`;

/**
 * The receipt (art. 16(4)). Deliberately WITHOUT the reporter's text or name:
 * anyone can type any address into the form, and a receipt quoting the text
 * would let them send arbitrary words from the GoMambo domain to a stranger.
 */
export async function sendReportReceipt({
  to,
  reference,
  label,
  categoryLabel,
  createdAt,
}: {
  to: string;
  reference: string;
  label: string;
  categoryLabel: string;
  createdAt: string;
}): Promise<boolean> {
  return sendNotificationEmail({
    to,
    subject: `Otrzymaliśmy Twoje zgłoszenie (nr ${reference})`,
    html: `
      <p>Dziękujemy — otrzymaliśmy Twoje zgłoszenie naruszenia w serwisie GoMambo.</p>
      <ul>
        <li><strong>Numer zgłoszenia:</strong> ${escapeHtml(reference)}</li>
        <li><strong>Dotyczy:</strong> ${escapeHtml(label)}</li>
        <li><strong>Rodzaj naruszenia:</strong> ${escapeHtml(categoryLabel)}</li>
        <li><strong>Data otrzymania:</strong> ${escapeHtml(formatDateTimePl(createdAt))}</li>
      </ul>
      <p>Zgłoszenie sprawdzi osoba z zespołu GoMambo — starannie i bez zbędnej zwłoki. O decyzji poinformujemy Cię mailem na ten adres. Jeśli chcesz coś dodać, odpowiedz na tę wiadomość.</p>
      ${MAIL_FOOTER}
    `,
  });
}

/** The decision on the report, with the reasons and how to appeal (art. 16(5)). */
export async function sendReportDecision({
  to,
  reference,
  label,
  createdAt,
  decision,
  reason,
}: {
  to: string;
  reference: string;
  label: string;
  createdAt: string;
  decision: ReportDecision;
  reason: string;
}): Promise<boolean> {
  return sendNotificationEmail({
    to,
    subject: `Decyzja w sprawie Twojego zgłoszenia (nr ${reference})`,
    html: `
      <p>Sprawdziliśmy Twoje zgłoszenie z dnia ${escapeHtml(formatDatePl(createdAt))} dotyczące: <strong>${escapeHtml(label)}</strong>.</p>
      <p><strong>Decyzja:</strong> ${escapeHtml(REPORT_DECISIONS[decision].reporter)}</p>
      <p><strong>Uzasadnienie:</strong></p>
      <p style="white-space:pre-wrap">${escapeHtml(reason)}</p>
      <p>Zgłoszenie rozpatrzyła osoba z zespołu GoMambo, bez użycia narzędzi automatycznych.</p>
      <p><strong>Jak się odwołać:</strong> ${escapeHtml(APPEAL_TEXT)}</p>
      ${MAIL_FOOTER}
    `,
  });
}
