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

/**
 * What "Wznów" answers while the database keeps a published car paused
 * (IDENTITY_WITHDRAWN_REASON). The same condition as the marker: after
 * approval the database restores the car, and rule (8) pauses it again if
 * the owner never made the rental-right statement.
 */
export const IDENTITY_RESUME_BLOCKED_MESSAGE =
  "Nie można wznowić: po wycofaniu zgody biometrycznej trzeba ponownie zweryfikować tożsamość w profilu. Auto wróci do katalogu po zatwierdzeniu weryfikacji, jeśli ma oświadczenie o prawie do wynajmu.";

/** The same for a car the owner had paused (IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON): approval only lifts the marker. */
export const IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE =
  "Nie można wznowić: po wycofaniu zgody biometrycznej trzeba ponownie zweryfikować tożsamość w profilu. Po zatwierdzeniu weryfikacji auto będzie można wznowić.";

export function isIdentityWithdrawalPause(reason: string | null | undefined): boolean {
  return !!reason && reason.startsWith(IDENTITY_WITHDRAWN_REASON_PREFIX);
}

/** What "Wznów" answers for a car carrying either identity marker. */
export function identityResumeBlockedMessage(reason: string | null | undefined): string {
  return reason === IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON
    ? IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE
    : IDENTITY_RESUME_BLOCKED_MESSAGE;
}
