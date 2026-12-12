"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import { REPORT_DECISIONS, reportReference, type ReportDecision } from "@/lib/content-report-rules";
import { sendReportDecision } from "@/lib/content-reports";

// content_reports takes no writes from any session, an admin's included
// (0054): every change here goes through the service role, after the shared
// admin check (see admin-guard.ts).

const SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie.";
const TEXT_MAX = 5000;

/** "Biorę do sprawdzenia": new → in review, so a second admin sees someone is on it. */
export async function startContentReportReview(reportId: string): Promise<{ error: string | null }> {
  const { admin } = await requireAdmin("/admin/naruszenia");

  const { error } = await admin
    .from("content_reports")
    .update({ status: "in_review" })
    .eq("id", reportId)
    .eq("status", "new");
  if (error) {
    console.error("[naruszenia] could not start the review", { reportId, code: error.code, message: error.message });
    return { error: SAVE_FAILED };
  }

  revalidatePath("/admin/naruszenia");
  revalidatePath("/admin");
  return { error: null };
}

/**
 * Closes a report with the decision on it and mails the person who sent it
 * (DSA art. 16(5)) when they left an address. The decision about the content
 * itself — rejecting or taking down a car, hiding a review, deleting an
 * account — is made where that content is managed, with its own statement of
 * reasons to the author; this only answers the reporter.
 */
export async function closeContentReport(
  reportId: string,
  decision: string,
  reason: string,
  note: string
): Promise<{ error: string | null }> {
  const { admin, userId } = await requireAdmin("/admin/naruszenia");

  if (!Object.prototype.hasOwnProperty.call(REPORT_DECISIONS, decision)) {
    return { error: "Wybierz decyzję." };
  }
  const reportDecision = decision as ReportDecision;
  const trimmedReason = reason.trim();
  if (!trimmedReason || trimmedReason.length > TEXT_MAX) {
    return { error: "Napisz uzasadnienie — zostanie w historii, a osoba zgłaszająca dostanie je w e-mailu." };
  }
  const trimmedNote = note.trim();
  if (trimmedNote.length > TEXT_MAX) return { error: "Notatka jest za długa." };

  const { data: report, error } = await admin
    .from("content_reports")
    .update({
      status: "closed",
      decision: reportDecision,
      decision_reason: trimmedReason,
      admin_note: trimmedNote || null,
      decided_by: userId,
      decided_at: new Date().toISOString(),
    })
    .eq("id", reportId)
    // A double click, or a second admin, must not mail the reporter twice.
    .neq("status", "closed")
    .select("id, reporter_email, target_label, created_at")
    .maybeSingle();
  if (error) {
    console.error("[naruszenia] could not close the report", { reportId, code: error.code, message: error.message });
    return { error: SAVE_FAILED };
  }
  if (!report) return { error: "To zgłoszenie jest już zamknięte — odśwież stronę." };

  if (report.reporter_email) {
    const sent = await sendReportDecision({
      to: report.reporter_email,
      reference: reportReference(report.id),
      label: report.target_label,
      createdAt: report.created_at,
      decision: reportDecision,
      reason: trimmedReason,
    });
    if (sent) {
      const { error: stampError } = await admin
        .from("content_reports")
        .update({ decision_sent_at: new Date().toISOString() })
        .eq("id", report.id);
      if (stampError) {
        console.error("[naruszenia] decision stamp failed", { reportId, code: stampError.code, message: stampError.message });
      }
    }
  }

  revalidatePath("/admin/naruszenia");
  revalidatePath("/admin");
  return { error: null };
}
