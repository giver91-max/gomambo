"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { verifyRecaptcha } from "@/lib/recaptcha";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import {
  REPORT_CATEGORIES,
  parseContentReportForm,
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
  receipt?: "sent" | "failed" | "none" | "duplicate";
};

const SEND_FAILED =
  "Nie udało się wysłać zgłoszenia. Spróbuj ponownie za chwilę albo napisz na kontakt@gomambo.pl.";

/** Reports one account or one e-mail address may send per hour. */
const REPORTS_PER_HOUR = 10;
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

  // The hourly limit, per account, or per address for someone signed out.
  // Anonymous reports without an address are held back by reCAPTCHA alone.
  if (user || value.reporterEmail) {
    let recent = admin
      .from("content_reports")
      .select("id", { count: "exact", head: true })
      .gte("created_at", hourAgo);
    recent = user ? recent.eq("reporter_id", user.id) : recent.eq("reporter_email", value.reporterEmail!);
    const { count, error } = await recent;
    if (error) {
      console.error("[content-report] limit check failed", { code: error.code, message: error.message });
      return { error: SEND_FAILED };
    }
    if ((count ?? 0) >= REPORTS_PER_HOUR) {
      return {
        error:
          "W ciągu ostatniej godziny wysłano już 10 zgłoszeń. Spróbuj ponownie później albo napisz na kontakt@gomambo.pl.",
      };
    }
  }

  // The same person reporting the same content again within a day while the
  // first report is still open: no second row and no second round of mails.
  if (target.targetId && (user || value.reporterEmail)) {
    let duplicate = admin
      .from("content_reports")
      .select("id")
      .eq("target_type", target.targetType)
      .eq("target_id", target.targetId)
      .neq("status", "closed")
      .gte("created_at", new Date(now - DAY_MS).toISOString())
      .limit(1);
    duplicate = user
      ? duplicate.eq("reporter_id", user.id)
      : duplicate.eq("reporter_email", value.reporterEmail!);
    const { data: dup, error } = await duplicate.maybeSingle();
    if (error) {
      console.error("[content-report] duplicate check failed", { code: error.code, message: error.message });
      return { error: SEND_FAILED };
    }
    if (dup) {
      return { error: null, success: true, reference: reportReference(dup.id), receipt: "duplicate" };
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
  if (value.reporterEmail) {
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
