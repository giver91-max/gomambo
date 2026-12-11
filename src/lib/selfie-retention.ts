/**
 * Which selfies are due for deletion (privacy policy §6). Pure — the node
 * tests import it as it is; the deleting is lib/selfie-retention-job.ts.
 */

/**
 * OFF until the site owner agrees in writing to the first run. That run
 * deletes, irreversibly and without a backup (selfies are deliberately not
 * backed up), every selfie of a verification decided more than
 * SELFIE_RETENTION_DAYS ago and every orphaned file in id-documents. The
 * operator switches it on (true) after that consent and after reading the
 * dry-run counts (T14/T16 of the privacy-biometric review); until then the
 * job does nothing at all.
 */
export const SELFIE_RETENTION_ENABLED = false;

export const DAY_MS = 86_400_000;

/** Anything decided before this instant is past retention. */
export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** The cutoff as a calendar date (YYYY-MM-DD, UTC), for comparing end_date. */
export function cutoffDate(cutoff: Date): string {
  return cutoff.toISOString().slice(0, 10);
}

/** An identity verification's selfie: kept until SELFIE_RETENTION_DAYS after the approval or rejection. */
export function identitySelfieDue(
  row: { status: string; selfie_path: string | null; decided_at: string | null },
  cutoff: Date
): boolean {
  return (
    !!row.selfie_path &&
    (row.status === "approved" || row.status === "rejected") &&
    !!row.decided_at &&
    Date.parse(row.decided_at) < cutoff.getTime()
  );
}

/**
 * A pre-pickup selfie: kept until SELFIE_RETENTION_DAYS after the host (or
 * GoMambo) confirmed the renter, or — when that never happened — after the
 * planned end of the rental. A rental ending ON the cutoff date is not due yet.
 */
export function bookingSelfieDue(
  row: { status: string; selfie_path: string | null; decided_at: string | null; end_date: string | null },
  cutoff: Date
): boolean {
  if (!row.selfie_path) return false;
  if (row.status === "approved" && row.decided_at && Date.parse(row.decided_at) < cutoff.getTime()) {
    return true;
  }
  return !!row.end_date && row.end_date < cutoffDate(cutoff);
}
