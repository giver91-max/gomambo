import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import {
  ORPHAN_PHOTO_BUCKETS,
  ORPHAN_PHOTO_SWEEP_ENABLED,
  STORAGE_ALERT_BYTES,
  STORAGE_PLAN_BYTES,
  formatMegabytes,
  summarizeStorageUsage,
} from "@/lib/storage-housekeeping";

export type StorageUsageResult = {
  totalBytes: number;
  totalFiles: number;
  overLimit: boolean;
  /** The alert mail went out (only when over the limit). */
  alerted: boolean;
};

/**
 * The daily check of how much the whole project stores. Past
 * STORAGE_ALERT_BYTES the admin inbox gets a mail with the sums per bucket,
 * every day until it is back under. A query error throws, so the cron step
 * is reported as failed.
 */
export async function runStorageUsageCheck(
  admin: SupabaseClient<Database>,
  today: string,
  alertTo: string
): Promise<StorageUsageResult> {
  const { data, error } = await admin.rpc("storage_usage");
  if (error) throw new Error(`storage usage: ${error.message}`);
  const summary = summarizeStorageUsage(data ?? []);
  let alerted = false;
  if (summary.overLimit) {
    alerted = await sendNotificationEmail({
      to: alertTo,
      subject: `GoMambo: pliki zajmują już ${formatMegabytes(summary.totalBytes)} z ${formatMegabytes(STORAGE_PLAN_BYTES)}`,
      html: `
        <p>Pliki w Supabase Storage zajmują ${escapeHtml(formatMegabytes(summary.totalBytes))} (${summary.totalFiles} plików) — ponad próg alarmowy ${escapeHtml(formatMegabytes(STORAGE_ALERT_BYTES))}. Darmowy plan mieści ${escapeHtml(formatMegabytes(STORAGE_PLAN_BYTES))}; po jego zapełnieniu nowe zdjęcia i dokumenty nie będą się zapisywać.</p>
        <ul>${summary.buckets
          .map(
            (b) =>
              `<li><strong>${escapeHtml(b.bucket)}</strong>: ${escapeHtml(formatMegabytes(b.bytes))} (${b.files} plików)</li>`
          )
          .join("")}</ul>
        <p>Każde konto ma własny limit miejsca, ale wiele kont razem może zapełnić plan. Sprawdź w panelu Supabase (Storage), czyje foldery rosną, albo przejdź na wyższy plan. Ta wiadomość przychodzi codziennie (${escapeHtml(today)}), dopóki pliki zajmują więcej niż próg.</p>
      `,
    });
  }
  return { totalBytes: summary.totalBytes, totalFiles: summary.totalFiles, overLimit: summary.overLimit, alerted };
}

export type OrphanPhotoSweepResult = {
  /** False while ORPHAN_PHOTO_SWEEP_ENABLED is off: nothing was read or deleted. */
  enabled: boolean;
  avatars: number;
  carImages: number;
};

/**
 * Deletes photos nothing points at (public.storage_photo_orphans: older than
 * a day, no profile avatar, car photo row or company logo names them), a
 * batch per bucket a day. Irreversible, so behind ORPHAN_PHOTO_SWEEP_ENABLED.
 * A query or storage error throws; the next run catches up.
 */
export async function runOrphanPhotoSweep(admin: SupabaseClient<Database>): Promise<OrphanPhotoSweepResult> {
  if (!ORPHAN_PHOTO_SWEEP_ENABLED) return { enabled: false, avatars: 0, carImages: 0 };

  const removed: Record<(typeof ORPHAN_PHOTO_BUCKETS)[number], number> = { avatars: 0, "car-images": 0 };
  for (const bucket of ORPHAN_PHOTO_BUCKETS) {
    const { data, error } = await admin.rpc("storage_photo_orphans", { target_bucket: bucket, min_age: "1 day" });
    if (error) throw new Error(`orphaned photos (${bucket}): ${error.message}`);
    const names = (data ?? []).map((row) => row.name);
    if (names.length === 0) continue;
    const { error: removeError } = await admin.storage.from(bucket).remove(names);
    if (removeError) throw new Error(`orphaned photos (${bucket}, storage): ${removeError.message}`);
    removed[bucket] = names.length;
  }
  return { enabled: true, avatars: removed.avatars, carImages: removed["car-images"] };
}
