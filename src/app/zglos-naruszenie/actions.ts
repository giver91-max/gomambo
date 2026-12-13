"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { verifyRecaptcha } from "@/lib/recaptcha";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import {
  REPORTS_PER_HOUR,
  REPORT_CATEGORIES,
  isSameOtherReport,
  parseContentReportForm,
  receiptGate,
  reportEmailKey,
  reportReference,
} from "@/lib/content-report-rules";
import {
  ADMIN_ALERT_EMAIL,
  resolveReportTarget,
  sendReportReceipt,
  type ResolvedReportTarget,
} from "@/lib/content-reports";

export type ContentReportState = {
  error: string | null;
  success?: boolean;
  reference?: string;
  receipt?: "sent" | "failed" | "none" | "duplicate" | "skipped";
};

const SEND_FAILED =
  "Nie udało się wysłać zgłoszenia. Spróbuj ponownie za chwilę albo napisz na kontakt@gomambo.pl.";

/** Alert mails to the admin per hour; above it the queue entry alone remains. */
const ADMIN_MAILS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The public report form (DSA art. 16): anyone, with or without an account,
 * can point at content they think is illegal or against the Regulamin.
 * content_reports takes no writes from anon or authenticated (0054), so the
 * row is written here with the service role — after the honeypot, the
 * validation, reCAPTCHA and the hourly limit.
 */
export async function submitContentReport(
  _prev: ContentReportState,
  formData: FormData
): Promise<ContentReportState> {
  // Honeypot: real users never fill a field named "website" that isn't shown.
  if (String(formData.get("website") ?? "")) {
    return { error: null, success: true, receipt: "none" };
  }

  const parsed = parseContentReportForm({
    typ: String(formData.get("typ") ?? ""),
    id: String(formData.get("id") ?? ""),
    category: String(formData.get("category") ?? ""),
    explanation: String(formData.get("explanation") ?? ""),
    contentUrl: String(formData.get("contentUrl") ?? ""),
    reporterName: String(formData.get("reporterName") ?? ""),
    reporterEmail: String(formData.get("reporterEmail") ?? ""),
    goodFaith: formData.get("goodFaith") === "on",
  });
  if (!parsed.ok) return { error: parsed.error };
  const value = parsed.value;

  const recaptchaToken = String(formData.get("recaptchaToken") ?? "") || null;
  if (!(await verifyRecaptcha(recaptchaToken, "content_report"))) {
    return { error: "Weryfikacja antyspamowa nie powiodła się. Spróbuj ponownie." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const admin = tryCreateAdminClient();
  if (!admin) return { error: SEND_FAILED };

  let target: ResolvedReportTarget | null;
  try {
    target = await resolveReportTarget(admin, value.targetType, value.targetParamId, value.contentUrl);
  } catch (error) {
    console.error("[content-report] target lookup failed", error);
    return { error: SEND_FAILED };
  }
  if (!target) {
    return {
      error:
        "Nie znaleźliśmy tej treści — mogła zostać już usunięta lub ukryta. Jeśli nadal ją widzisz, zgłoś ją jako inną treść i wklej link.",
    };
  }

  const now = Date.now();
  const hourAgo = new Date(now - HOUR_MS).toISOString();
  const dayAgo = new Date(now - DAY_MS).toISOString();

  // Who the limits count: the mailbox the receipt would go to (one key for
  // every spelling of it: lower case, no +tag, Gmail without dots), and for
  // someone signed in also the account — its e-mail field is editable, so
  // the account alone would let one person reach any number of mailboxes,
  // and the mailbox alone would let one account report without limit.
  // Anonymous reports without an address get no receipt and are held back
  // by reCAPTCHA alone.
  const emailKey = reportEmailKey(value.reporterEmail);
  const who: { column: "reporter_email_key" | "reporter_id"; value: string }[] = [
    ...(emailKey ? [{ column: "reporter_email_key" as const, value: emailKey }] : []),
    ...(user ? [{ column: "reporter_id" as const, value: user.id }] : []),
  ];

  // The hourly limit, for each of them.
  for (const { column, value: id } of who) {
    const { count, error } = await admin
      .from("content_reports")
      .select("id", { count: "exact", head: true })
      .eq(column, id)
      .gte("created_at", hourAgo);
    if (error) {
      console.error("[content-report] limit check failed", { code: error.code, message: error.message });
      return { error: SEND_FAILED };
    }
    if ((count ?? 0) >= REPORTS_PER_HOUR) {
      return {
        error: `W ciągu ostatniej godziny wysłano już ${REPORTS_PER_HOUR} zgłoszeń. Spróbuj ponownie później albo napisz na kontakt@gomambo.pl.`,
      };
    }
  }

  // The same person reporting the same content again within a day while the
  // first report is still open: no second row and no second round of mails.
  // "Other" content has no id: the same link, or without one the same
  // description, is the same content (isSameOtherReport).
  for (const { column, value: id } of who) {
    let duplicateId: string | null = null;
    if (target.targetId) {
      const { data, error } = await admin
        .from("content_reports")
        .select("id")
        .eq(column, id)
        .eq("target_type", target.targetType)
        .eq("target_id", target.targetId)
        .neq("status", "closed")
        .gte("created_at", dayAgo)
        .limit(1)
        .maybeSingle();
      if (error) {
        console.error("[content-report] duplicate check failed", { code: error.code, message: error.message });
        return { error: SEND_FAILED };
      }
      duplicateId = data?.id ?? null;
    } else {
      // At most REPORTS_PER_HOUR × 24 rows a day per key; compared here, so
      // a 5000-character description never goes into a query string.
      const { data, error } = await admin
        .from("content_reports")
        .select("id, target_url, explanation")
        .eq(column, id)
        .eq("target_type", "other")
        .neq("status", "closed")
        .gte("created_at", dayAgo)
        .order("created_at", { ascending: false })
        .limit(REPORTS_PER_HOUR * 24);
      if (error) {
        console.error("[content-report] duplicate check failed", { code: error.code, message: error.message });
        return { error: SEND_FAILED };
      }
      duplicateId =
        (data ?? []).find((row) =>
          isSameOtherReport(row, { contentUrl: target.url, explanation: value.explanation })
        )?.id ?? null;
    }
    if (duplicateId) {
      return { error: null, success: true, reference: reportReference(duplicateId), receipt: "duplicate" };
    }
  }

  const { data: inserted, error: insertError } = await admin
    .from("content_reports")
    .insert({
      target_type: target.targetType,
      target_id: target.targetId,
      target_label: target.label,
      target_url: target.url,
      target_snapshot: target.snapshot,
      target_owner_id: target.ownerId,
      category: value.category,
      explanation: value.explanation,
      reporter_id: user?.id ?? null,
      reporter_name: value.reporterName,
      reporter_email: value.reporterEmail,
      // The database fills the same value itself (report_email_key, 0054).
      reporter_email_key: emailKey,
      good_faith_confirmed: true,
    })
    .select("id, created_at")
    .single();
  if (insertError || !inserted) {
    console.error("[content-report] insert failed", { code: insertError?.code, message: insertError?.message });
    return { error: SEND_FAILED };
  }

  const reference = reportReference(inserted.id);
  const categoryLabel = REPORT_CATEGORIES[value.category];

  let receipt: ContentReportState["receipt"] = "none";
  if (value.reporterEmail && emailKey) {
    // Anyone can type any address into the form, so the receipts are capped
    // on their own: overall per hour, and per mailbox per day. Past a cap
    // the report is kept (and reaches the admin) but no receipt goes out.
    const gate = await receiptGateFor(admin, emailKey, hourAgo, dayAgo);
    if (gate === "send") {
      const sent = await sendReportReceipt({
        to: value.reporterEmail,
        reference,
        label: target.label,
        categoryLabel,
        createdAt: inserted.created_at,
      });
      receipt = sent ? "sent" : "failed";
      if (sent) {
        const { error } = await admin
          .from("content_reports")
          .update({ receipt_sent_at: new Date().toISOString() })
          .eq("id", inserted.id);
        if (error) console.error("[content-report] receipt stamp failed", { code: error.code, message: error.message });
      }
    } else {
      receipt = "skipped";
      console.warn("[content-report] receipt held back", { cap: gate });
      const { error } = await admin
        .from("content_reports")
        .update({ receipt_skipped_at: new Date().toISOString() })
        .eq("id", inserted.id);
      if (error) console.error("[content-report] receipt skip stamp failed", { code: error.code, message: error.message });
    }
  }

  const { error: queueError } = await admin.from("admin_notifications").insert({
    type: "content_reported",
    body: `Zgłoszenie naruszenia nr ${reference}: ${target.label} — ${categoryLabel}.`,
    link: "/admin/naruszenia",
  });
  if (queueError) {
    console.error("[content-report] admin queue insert failed", { code: queueError.code, message: queueError.message });
  }

  // A flood of reports must not become a flood of mail: past the hourly cap
  // the queue entry above is all the admin gets.
  const { count: lastHour } = await admin
    .from("content_reports")
    .select("id", { count: "exact", head: true })
    .gte("created_at", hourAgo);
  if ((lastHour ?? 0) <= ADMIN_MAILS_PER_HOUR) {
    const reporter = [value.reporterName, value.reporterEmail].filter(Boolean).join(" / ") || "bez danych kontaktowych";
    await sendNotificationEmail({
      to: ADMIN_ALERT_EMAIL,
      subject: `Zgłoszenie naruszenia: ${target.label}`.replace(/[\r\n]+/g, " ").slice(0, 200),
      // The link is shown as text, not as <a>: it came through a public form.
      html: `
        <p>Nowe zgłoszenie naruszenia (DSA, art. 16) — nr ${escapeHtml(reference)}.</p>
        <ul>
          <li><strong>Dotyczy:</strong> ${escapeHtml(target.label)}</li>
          <li><strong>Rodzaj:</strong> ${escapeHtml(categoryLabel)}</li>
          <li><strong>Link:</strong> ${escapeHtml(target.url ?? "—")}</li>
          <li><strong>Osoba zgłaszająca:</strong> ${escapeHtml(reporter)}</li>
        </ul>
        <p style="white-space:pre-wrap">${escapeHtml(value.explanation)}</p>
        <p><a href="${SITE_URL}/admin/naruszenia">Otwórz zgłoszenia naruszeń →</a></p>
      `,
    });
  } else {
    console.warn("[content-report] admin mail skipped, hourly cap reached", { lastHour });
  }

  revalidatePath("/admin/naruszenia");
  revalidatePath("/admin");
  return { error: null, success: true, reference, receipt };
}

/**
 * Which receipt cap, if any, holds this one back: the receipts sent in the
 * last hour to anyone, and in the last day to this mailbox. A failed count
 * holds the receipt back too: a missing receipt is a smaller harm than an
 * uncapped one.
 */
async function receiptGateFor(
  admin: NonNullable<ReturnType<typeof tryCreateAdminClient>>,
  emailKey: string,
  hourAgo: string,
  dayAgo: string
): Promise<ReturnType<typeof receiptGate>> {
  const [lastHour, mailboxToday] = await Promise.all([
    admin
      .from("content_reports")
      .select("id", { count: "exact", head: true })
      .gte("receipt_sent_at", hourAgo),
    admin
      .from("content_reports")
      .select("id", { count: "exact", head: true })
      .eq("reporter_email_key", emailKey)
      .gte("receipt_sent_at", dayAgo),
  ]);
  if (lastHour.error || mailboxToday.error) {
    console.error("[content-report] receipt cap check failed", {
      message: lastHour.error?.message ?? mailboxToday.error?.message,
    });
    return "hourly_cap";
  }
  return receiptGate({ sentLastHour: lastHour.count ?? 0, sentToMailboxToday: mailboxToday.count ?? 0 });
}
