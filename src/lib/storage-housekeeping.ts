/**
 * The project-wide side of the storage limits (SEC-9). Pure, no imports: the
 * node tests import it as it is; the work is done by
 * lib/storage-housekeeping-job.ts in the daily cron.
 *
 * The bucket limits cap one file and the upload policies cap one account's
 * folder (migration 0054, sections 2 and 7e). Signups are open, so many
 * accounts, each under its budget, can still fill the plan: the daily job
 * sums what the whole project stores and mails the admin inbox past
 * STORAGE_ALERT_BYTES. It warns; it does not stop uploads.
 */

/** The storage the Supabase Free plan includes. */
export const STORAGE_PLAN_BYTES = 1024 * 1024 * 1024;

/** Past this the daily job mails the admin inbox (every day it stays above). */
export const STORAGE_ALERT_BYTES = 700 * 1024 * 1024;

/**
 * OFF until the site owner agrees to the first run. Once on, the daily job
 * deletes, irreversibly (Storage keeps no copies), every file in avatars and
 * car-images older than a day that no profile, car photo row or company logo
 * points at (public.storage_photo_orphans). The dry run of 0054 reports how
 * many files that is; switch it on (true) after reading that count and with
 * the owner's consent, together with the tripwire in
 * scripts/tests/dsa-wiring.test.mts. While off, the job reads nothing.
 */
export const ORPHAN_PHOTO_SWEEP_ENABLED = false;

/** The buckets the sweep looks at; public.storage_photo_orphans accepts only these. */
export const ORPHAN_PHOTO_BUCKETS = ["avatars", "car-images"] as const;

export type StorageUsageRow = { bucket: string; files: number | string; bytes: number | string };

export type StorageUsageSummary = {
  totalBytes: number;
  totalFiles: number;
  overLimit: boolean;
  buckets: { bucket: string; files: number; bytes: number }[];
};

/** The per-bucket sums of public.storage_usage(), added up; bigint may arrive as a string. */
export function summarizeStorageUsage(rows: StorageUsageRow[], limit = STORAGE_ALERT_BYTES): StorageUsageSummary {
  const buckets = rows
    .map((row) => ({ bucket: row.bucket, files: Number(row.files) || 0, bytes: Number(row.bytes) || 0 }))
    .sort((a, b) => b.bytes - a.bytes || a.bucket.localeCompare(b.bucket));
  const totalBytes = buckets.reduce((sum, b) => sum + b.bytes, 0);
  const totalFiles = buckets.reduce((sum, b) => sum + b.files, 0);
  return { totalBytes, totalFiles, overLimit: totalBytes > limit, buckets };
}

/** Whole megabytes (MiB), rounded up so a nearly full plan never reads as less than it is. */
export function formatMegabytes(bytes: number): string {
  return `${Math.ceil(Math.max(0, bytes) / (1024 * 1024))} MB`;
}
