/**
 * The markers the database puts on a PRIVATE owner's cars when the owner
 * withdraws the biometric consent (sync_owner_fleet_with_identity and
 * enforce_car_update_rules, migration 0054). They must be identical,
 * character for character, to the strings in that SQL — the app recognises a
 * pause by them — and scripts/tests/privacy-texts.test.mts checks that they
 * are. No imports, so the node tests import it as it is.
 *
 * Whether a car may go back to the catalogue is decided only by the database
 * trigger; the app only explains its answer.
 */
export const IDENTITY_WITHDRAWN_REASON_PREFIX = "Wstrzymane: weryfikacja tożsamości do powtórzenia";

/** Published when the consent was withdrawn. Comes back after re-verification — if it has the rental-right statement (N3). */
export const IDENTITY_WITHDRAWN_REASON =
  "Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto wróci do katalogu po jej zatwierdzeniu, jeśli ma oświadczenie o prawie do wynajmu.";

/** Already paused by the owner when the consent was withdrawn: stays paused after re-verification. */
export const IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON =
  "Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto było wstrzymane przez właściciela i takie pozostanie.";

/** What "Wznów" answers while the database keeps such a car paused. */
export const IDENTITY_RESUME_BLOCKED_MESSAGE =
  "Nie można wznowić: po wycofaniu zgody biometrycznej trzeba ponownie zweryfikować tożsamość w profilu. Auto wróci do katalogu po zatwierdzeniu weryfikacji.";

export function isIdentityWithdrawalPause(reason: string | null | undefined): boolean {
  return !!reason && reason.startsWith(IDENTITY_WITHDRAWN_REASON_PREFIX);
}
