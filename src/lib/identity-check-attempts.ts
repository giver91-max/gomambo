import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, IdentityCheckKind } from "@/types/database";
import {
  IDENTITY_CHECK_RETENTION_MS,
  IDENTITY_CHECK_WINDOW_MS,
  identityCheckRefusal,
  type IdentityCheckRefusal,
} from "@/lib/identity-check-limits";

/**
 * Takes one paid AWS Rekognition check for a person, or refuses it (SEC-9).
 * Called right before the first Rekognition request of a route, and only on a
 * route the person consented to: the manual route (no biometric consent)
 * never reaches AWS and never touches identity_check_attempts.
 *
 * Record first, then count — the pattern of createVerificationHandoff. To get
 * past a limit, requests fired at once would have to overtake each other, and
 * they cannot: whichever counts last sees every insert made before it. A
 * refused attempt deletes its own row, so retrying after the limit does not
 * push the 24-hour window forward.
 *
 * Fails CLOSED: without the table (0054 not applied) or on a database error
 * the check is refused as "unavailable" — an unbounded loop of paid requests
 * is the thing this exists to stop.
 */
export async function claimIdentityCheck(
  admin: SupabaseClient<Database>,
  attempt: { userId: string; kind: IdentityCheckKind; handoffId?: string }
): Promise<{ ok: true } | { ok: false; reason: IdentityCheckRefusal }> {
  const { userId, kind } = attempt;
  const handoffId = attempt.handoffId ?? null;

  const { data: row, error: insertError } = await admin
    .from("identity_check_attempts")
    .insert({ user_id: userId, kind, handoff_id: handoffId })
    .select("id")
    .single();
  if (insertError || !row) {
    console.error("[identity-check] could not record the attempt", {
      kind,
      message: insertError?.message,
    });
    return { ok: false, reason: "unavailable" };
  }

  const dropOwnRow = async () => {
    const { error } = await admin.from("identity_check_attempts").delete().eq("id", row.id);
    if (error) {
      console.error("[identity-check] could not remove a refused attempt", {
        kind,
        message: error.message,
      });
    }
  };

  // One after the other, not in Promise.all: the order is part of the
  // argument above.
  const since = new Date(Date.now() - IDENTITY_CHECK_WINDOW_MS).toISOString();
  const day = await admin
    .from("identity_check_attempts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", kind)
    .gte("created_at", since);

  let perSession = 0;
  let sessionError: { message: string } | null = null;
  if (kind === "phone_photo" && handoffId) {
    const session = await admin
      .from("identity_check_attempts")
      .select("id", { count: "exact", head: true })
      .eq("handoff_id", handoffId)
      .eq("kind", "phone_photo");
    sessionError = session.error;
    perSession = session.count ?? -1;
  }

  if (day.error || day.count === null || sessionError || perSession < 0) {
    console.error("[identity-check] could not count the attempts", {
      kind,
      message: day.error?.message ?? sessionError?.message ?? "no count",
    });
    await dropOwnRow();
    return { ok: false, reason: "unavailable" };
  }

  const refusal = identityCheckRefusal(kind, { perDay: day.count, perSession });
  if (refusal) {
    await dropOwnRow();
    return { ok: false, reason: refusal };
  }

  // Best effort, and not part of the count: attempts older than a week go.
  const { error: pruneError } = await admin
    .from("identity_check_attempts")
    .delete()
    .eq("user_id", userId)
    .lt("created_at", new Date(Date.now() - IDENTITY_CHECK_RETENTION_MS).toISOString());
  if (pruneError) {
    console.error("[identity-check] could not prune old attempts", { message: pruneError.message });
  }

  return { ok: true };
}
