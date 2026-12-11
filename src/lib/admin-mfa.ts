import { safeRedirectPath } from "./safe-redirect";

/**
 * Two-step verification (TOTP) for the admin panel — SEC-V2. Pure helpers
 * shared by the middleware (edge), server and client components and the node
 * tests, so nothing here may import "server-only" or an "@/" alias.
 *
 * Nothing changes for an account until it has a VERIFIED factor: an enrolment
 * that was started and never confirmed does not count, and no account has a
 * factor before the admin turns it on in /admin/bezpieczenstwo.
 */

export const MFA_CHALLENGE_PATH = "/weryfikacja-dwuetapowa";

/** Shown as the account's issuer in the authenticator app. */
export const MFA_ISSUER = "GoMambo";

type FactorLike = {
  id?: string;
  status: string;
  factor_type?: string;
  friendly_name?: string | null;
  created_at?: string;
};

/**
 * Whether the account has a confirmed second factor. Any factor type counts,
 * exactly as in the database's is_admin().
 */
export function hasVerifiedFactor(factors: readonly FactorLike[] | null | undefined): boolean {
  return (factors ?? []).some((f) => f.status === "verified");
}

/**
 * Whether this session still has to enter a code.
 *
 * `factors` MUST come from getUser() (the Auth server), never from
 * getSession() or the AAL helper's nextLevel: both read the copy of the user
 * kept in the cookie, which the browser can edit. `currentLevel` is the aal
 * claim of the access token getUser() has just validated.
 */
export function sessionNeedsMfaCode(
  factors: readonly FactorLike[] | null | undefined,
  currentLevel: string | null | undefined
): boolean {
  return hasVerifiedFactor(factors) && currentLevel !== "aal2";
}

/** The code page, coming back to `target` once the code is accepted. */
export function mfaChallengeHref(target: string): string {
  return `${MFA_CHALLENGE_PATH}?redirect=${encodeURIComponent(target)}`;
}

/**
 * Where the code page sends the browser afterwards: a path on this site
 * (see safe-redirect.ts), and never the code page itself, which would only
 * redirect to itself.
 */
export function mfaReturnPath(raw: string | null | undefined): string {
  const p = safeRedirectPath(raw);
  if (
    p === MFA_CHALLENGE_PATH ||
    p.startsWith(`${MFA_CHALLENGE_PATH}?`) ||
    p.startsWith(`${MFA_CHALLENGE_PATH}/`)
  ) {
    return "/dashboard";
  }
  return p;
}

/** Six digits, with any spaces or dashes the person typed taken out; null otherwise. */
export function normalizeTotpCode(raw: string): string | null {
  const code = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}

export type MfaDevice = { id: string; name: string; createdAt: string };

/** The confirmed authenticator-app factors, as the pages list them. */
export function verifiedTotpDevices(factors: readonly FactorLike[] | null | undefined): MfaDevice[] {
  return (factors ?? [])
    .filter((f) => f.status === "verified" && f.factor_type === "totp")
    .map((f) => ({
      id: f.id!,
      name: f.friendly_name?.trim() || "Aplikacja uwierzytelniająca",
      createdAt: f.created_at ?? "",
    }));
}

export const MFA_CODE_FORMAT_MESSAGE = "Wpisz 6 cyfr z aplikacji uwierzytelniającej.";

export const ADMIN_NEEDS_CODE_MESSAGE =
  "Ta operacja wymaga potwierdzenia kodem z aplikacji uwierzytelniającej. Odśwież stronę i wpisz kod.";

export const SESSION_EXPIRED_MESSAGE = "Sesja wygasła — zaloguj się ponownie i spróbuj jeszcze raz.";

export const MFA_NETWORK_MESSAGE =
  "Nie udało się połączyć z serwerem. Sprawdź internet i spróbuj ponownie.";

/** Supabase Auth's MFA errors (English, by stable code) in Polish. */
export function mfaErrorMessage(
  error: { code?: string; status?: number } | null | undefined
): string {
  switch (error?.code) {
    case "mfa_verification_failed":
    case "mfa_verification_rejected":
      return "Nieprawidłowy kod. Wpisz aktualny kod z aplikacji — zmienia się co 30 sekund. Jeśli to nie pomaga, sprawdź, czy telefon ustawia godzinę automatycznie.";
    case "mfa_challenge_expired":
      return "Kod wygasł. Wpisz nowy kod z aplikacji.";
    case "mfa_factor_not_found":
      return "Nie znaleziono tego urządzenia. Odśwież stronę i spróbuj ponownie.";
    case "mfa_factor_name_conflict":
      return "Masz już urządzenie o tej nazwie. Wpisz inną nazwę.";
    case "too_many_enrolled_mfa_factors":
      return "Osiągnięto limit urządzeń. Usuń jedno z listy i spróbuj ponownie.";
    case "insufficient_aal":
      return "Najpierw potwierdź logowanie kodem z aplikacji. Odśwież stronę.";
    case "mfa_ip_address_mismatch":
      return "Zmieniło się połączenie z internetem w trakcie weryfikacji. Wpisz kod jeszcze raz.";
    case "mfa_totp_enroll_not_enabled":
    case "mfa_totp_verify_not_enabled":
      return "Kody z aplikacji są wyłączone w ustawieniach Supabase (Authentication → Multi-Factor → TOTP). Włącz je i spróbuj ponownie.";
    case "session_not_found":
    case "session_expired":
    case "refresh_token_not_found":
      return SESSION_EXPIRED_MESSAGE;
    case "over_request_rate_limit":
      return "Zbyt wiele prób w krótkim czasie. Odczekaj chwilę i spróbuj ponownie.";
    default:
      if (error?.status === 429) {
        return "Zbyt wiele prób w krótkim czasie. Odczekaj chwilę i spróbuj ponownie.";
      }
      return "Nie udało się sprawdzić kodu. Spróbuj ponownie za chwilę.";
  }
}
