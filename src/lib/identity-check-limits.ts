import type { IdentityCheckKind } from "@/types/database";

/**
 * How many paid AWS Rekognition checks one person may start, and the words
 * for a refusal. Pure (type imports only), so the node tests import it as it
 * is; the counting itself is in lib/identity-check-attempts.ts.
 *
 * Every limit only applies on a route the person consented to: without the
 * biometric consent nothing is sent to Rekognition and nothing is counted.
 *
 * Changing a number? Check the Polish plural in the messages below
 * ("5 zdjęć", but "2–4 zdjęcia", "2–4 próby").
 */
export const IDENTITY_CHECK_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Older attempts are deleted at the person's next attempt (data minimisation). */
export const IDENTITY_CHECK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const DESKTOP_SUBMITS_PER_DAY = 5;
export const PHONE_PHOTOS_PER_SESSION = 20;
export const PHONE_PHOTOS_PER_DAY = 60;
export const PHONE_FINALIZES_PER_DAY = 10;
export const BOOKING_SELFIES_PER_DAY = 10;

export type IdentityCheckRefusal = "per_day" | "per_session" | "unavailable";

const PER_DAY: Record<IdentityCheckKind, number> = {
  desktop_submit: DESKTOP_SUBMITS_PER_DAY,
  phone_photo: PHONE_PHOTOS_PER_DAY,
  phone_finalize: PHONE_FINALIZES_PER_DAY,
  booking_selfie: BOOKING_SELFIES_PER_DAY,
};

/**
 * Whether the attempt being claimed is over a limit. The counts already
 * INCLUDE that attempt (it is recorded first, then counted), so exactly
 * `limit` attempts pass. The session limit is looked at before the day.
 */
export function identityCheckRefusal(
  kind: IdentityCheckKind,
  counts: { perDay: number; perSession: number }
): "per_day" | "per_session" | null {
  if (kind === "phone_photo" && counts.perSession > PHONE_PHOTOS_PER_SESSION) return "per_session";
  return counts.perDay > PER_DAY[kind] ? "per_day" : null;
}

const CONTACT_HINT = "Jeśli automat nie przyjmuje poprawnych zdjęć, napisz do nas: kontakt@gomambo.pl.";

/** What the person is told when a check is refused, in words they can act on. */
export function identityCheckMessage(kind: IdentityCheckKind, reason: IdentityCheckRefusal): string {
  if (reason === "unavailable") {
    return "Nie udało się rozpocząć sprawdzania zdjęć. Spróbuj ponownie za chwilę.";
  }
  if (kind === "phone_photo") {
    return reason === "per_session"
      ? // The same words as NEW_CODE_HINT in verify-handoff/[token]/actions.ts.
        `W tej sesji wysłano już ${PHONE_PHOTOS_PER_SESSION} zdjęć — to limit jednej sesji. Utwórz nowy kod w profilu na GoMambo, w sekcji „Weryfikacja tożsamości”.`
      : `Wykorzystano limit ${PHONE_PHOTOS_PER_DAY} zdjęć weryfikacyjnych na dobę. Kolejne będzie można wysłać najpóźniej za 24 godziny. ${CONTACT_HINT}`;
  }
  if (kind === "phone_finalize") {
    return `Wykorzystano limit ${PHONE_FINALIZES_PER_DAY} sprawdzeń zdjęć na dobę. Kolejne będzie możliwe najpóźniej za 24 godziny — wtedy rozpocznij weryfikację od nowa w profilu na GoMambo. ${CONTACT_HINT}`;
  }
  if (kind === "booking_selfie") {
    return `Wykorzystano limit ${BOOKING_SELFIES_PER_DAY} zdjęć potwierdzających odbiór na dobę. Kolejne będzie można wysłać najpóźniej za 24 godziny. W razie problemu napisz do nas: kontakt@gomambo.pl.`;
  }
  return `Wykorzystano limit ${DESKTOP_SUBMITS_PER_DAY} prób weryfikacji na dobę. Kolejna będzie możliwa najpóźniej za 24 godziny. ${CONTACT_HINT}`;
}
