import "server-only";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/content-report-rules";
import {
  MODERATION_TARGET_TYPE,
  type ModerationAutomation,
  type ModerationDecisionKind,
  type ModerationGround,
} from "@/lib/moderation-statement";

/**
 * The register of moderation decisions (DSA art. 17, public.moderation_decisions,
 * migration 0054): what was decided about whom, on what ground and whether a
 * machine decided. Written with the service role only — members and admins
 * have no INSERT on the table, so an entry cannot be forged through the API.
 */

/**
 * The id of the content report a decision follows, if it really is one. The
 * id comes from the admin page's address (…&zgloszenie=…), so it is checked
 * against the table rather than trusted. Never throws: null just means the
 * decision is recorded without the link.
 */
export async function existingContentReportId(raw?: string | null): Promise<string | null> {
  if (!raw || !isUuid(raw)) return null;
  const admin = tryCreateAdminClient();
  if (!admin) return null;
  try {
    const { data, error } = await admin.from("content_reports").select("id").eq("id", raw).maybeSingle();
    if (error) {
      console.error("[moderation-log] content report lookup failed", { code: error.code, message: error.message });
      return null;
    }
    return data?.id ?? null;
  } catch (error) {
    console.error("[moderation-log] content report lookup threw", error);
    return null;
  }
}

/**
 * Adds the decision to the register. Never throws: by the time this runs the
 * decision is in force and the statement of reasons has been sent, so a failed
 * entry is logged, not turned into a failed action. Until migration 0054 is
 * applied the table does not exist and every call logs that.
 */
export async function recordModerationDecision(e: {
  kind: ModerationDecisionKind;
  targetId: string;
  targetLabel: string;
  affectedUserId: string | null;
  ground: ModerationGround;
  facts: string;
  automation: ModerationAutomation["kind"];
  contentReportId?: string | null;
  decidedBy: string | null;
}): Promise<void> {
  const admin = tryCreateAdminClient();
  if (!admin) {
    console.error("[moderation-log] skipped, admin client unavailable", { kind: e.kind });
    return;
  }
  try {
    const { error } = await admin.from("moderation_decisions").insert({
      target_type: MODERATION_TARGET_TYPE[e.kind],
      target_id: e.targetId,
      target_label: e.targetLabel.slice(0, 300),
      affected_user_id: e.affectedUserId,
      decision: e.kind,
      ground: e.ground,
      facts: e.facts.trim().slice(0, 5000),
      automation: e.automation,
      content_report_id: e.contentReportId ?? null,
      // An automated decision has no decider (CHECK moderation_decisions_automated_has_no_decider).
      decided_by: e.automation === "automated" ? null : e.decidedBy,
    });
    if (error) {
      console.error("[moderation-log] insert failed", { kind: e.kind, code: error.code, message: error.message });
    }
  } catch (error) {
    console.error("[moderation-log] insert threw", { kind: e.kind, error });
  }
}
