import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { SELFIE_RETENTION_DAYS } from "@/lib/terms";
import {
  SELFIE_RETENTION_ENABLED,
  bookingSelfieDue,
  cutoffDate,
  identitySelfieDue,
  retentionCutoff,
} from "@/lib/selfie-retention";

const BATCH = 200;

export type SelfieRetentionResult = {
  /** False while SELFIE_RETENTION_ENABLED is off: nothing was read or deleted. */
  enabled: boolean;
  identity: number;
  booking: number;
  orphans: number;
};

/**
 * The daily deletion the privacy policy promises (§6): identity-verification
 * selfies SELFIE_RETENTION_DAYS after the decision, pre-pickup selfies
 * SELFIE_RETENTION_DAYS after the host's confirmation (or after the planned
 * end of the rental), and files in id-documents that nothing points at any
 * more (abandoned phone sessions, uploads never submitted).
 *
 * Irreversible, so behind SELFIE_RETENTION_ENABLED (see there). A query
 * error throws, so the cron step is reported as failed; the next run catches
 * up, a batch at a time. Every row update is conditional on the path it
 * read, so a new submission landing meanwhile is never cleared.
 */
export async function runSelfieRetention(
  admin: SupabaseClient<Database>,
  now: Date = new Date()
): Promise<SelfieRetentionResult> {
  if (!SELFIE_RETENTION_ENABLED) return { enabled: false, identity: 0, booking: 0, orphans: 0 };

  const cutoff = retentionCutoff(now, SELFIE_RETENTION_DAYS);
  const cutoffIso = cutoff.toISOString();
  const nowIso = now.toISOString();

  // 1. Identity verifications, decided long enough ago.
  const { data: identityRows, error: identityError } = await admin
    .from("identity_verifications")
    .select("id, status, selfie_path, decided_at")
    .in("status", ["approved", "rejected"])
    .not("selfie_path", "is", null)
    .lt("decided_at", cutoffIso)
    .limit(BATCH);
  if (identityError) throw new Error(`identity selfies: ${identityError.message}`);
  const identityDue = (identityRows ?? []).filter((row) => identitySelfieDue(row, cutoff));
  const identityPaths = identityDue.map((row) => row.selfie_path as string);
  if (identityPaths.length > 0) {
    const { error } = await admin.storage.from("id-documents").remove(identityPaths);
    if (error) throw new Error(`identity selfies (storage): ${error.message}`);
    for (const row of identityDue) {
      await admin
        .from("identity_verifications")
        .update({ selfie_path: null, selfie_purged_at: nowIso })
        .eq("id", row.id)
        .eq("selfie_path", row.selfie_path as string);
    }
    await admin
      .from("identity_verification_handoffs")
      .update({ selfie_path: null })
      .in("selfie_path", identityPaths);
  }

  // 2. Pre-pickup selfies: confirmed long ago, or a rental that ended long ago.
  const [confirmed, ended] = await Promise.all([
    admin
      .from("booking_verifications")
      .select("booking_id, status, selfie_path, decided_at, bookings!inner(end_date)")
      .eq("status", "approved")
      .not("selfie_path", "is", null)
      .lt("decided_at", cutoffIso)
      .limit(BATCH),
    admin
      .from("booking_verifications")
      .select("booking_id, status, selfie_path, decided_at, bookings!inner(end_date)")
      .not("selfie_path", "is", null)
      .lt("bookings.end_date", cutoffDate(cutoff))
      .limit(BATCH),
  ]);
  if (confirmed.error) throw new Error(`booking selfies: ${confirmed.error.message}`);
  if (ended.error) throw new Error(`booking selfies: ${ended.error.message}`);
  const bookingById = new Map<
    string,
    { booking_id: string; status: string; selfie_path: string | null; decided_at: string | null; end_date: string | null }
  >();
  for (const row of [...(confirmed.data ?? []), ...(ended.data ?? [])]) {
    const booking = row.bookings as unknown as { end_date: string } | null;
    bookingById.set(row.booking_id, {
      booking_id: row.booking_id,
      status: row.status,
      selfie_path: row.selfie_path,
      decided_at: row.decided_at,
      end_date: booking?.end_date ?? null,
    });
  }
  const bookingDue = Array.from(bookingById.values()).filter((row) => bookingSelfieDue(row, cutoff));
  if (bookingDue.length > 0) {
    const { error } = await admin.storage
      .from("id-documents")
      .remove(bookingDue.map((row) => row.selfie_path as string));
    if (error) throw new Error(`booking selfies (storage): ${error.message}`);
    for (const row of bookingDue) {
      await admin
        .from("booking_verifications")
        .update({ selfie_path: null, selfie_purged_at: nowIso })
        .eq("booking_id", row.booking_id)
        .eq("selfie_path", row.selfie_path as string);
    }
  }

  // 3. Files nothing points at, older than a day (a live session is spared).
  const { data: orphanRows, error: orphanError } = await admin.rpc("id_document_orphans", {
    min_age: "1 day",
  });
  if (orphanError) throw new Error(`orphaned files: ${orphanError.message}`);
  const orphans = (orphanRows ?? []).map((row) => row.name);
  if (orphans.length > 0) {
    const { error } = await admin.storage.from("id-documents").remove(orphans);
    if (error) throw new Error(`orphaned files (storage): ${error.message}`);
    // A finished or closed session may still name them.
    const handoffs = () => admin.from("identity_verification_handoffs");
    await handoffs().update({ document_front_path: null }).in("document_front_path", orphans);
    await handoffs().update({ document_back_path: null }).in("document_back_path", orphans);
    await handoffs().update({ selfie_path: null }).in("selfie_path", orphans);
  }

  return {
    enabled: true,
    identity: identityDue.length,
    booking: bookingDue.length,
    orphans: orphans.length,
  };
}
