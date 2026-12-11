/**
 * Two-step verification for the admin panel (SEC-V2): when a session still
 * needs a code, where the code page sends the browser back to (never off
 * the site, never to itself), how a typed code is cleaned up, which factors
 * are listed as devices, and the Polish wording of Supabase Auth's MFA errors.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as mfa from "../../src/lib/admin-mfa";
import {
  ADMIN_NEEDS_CODE_MESSAGE,
  MFA_CHALLENGE_PATH,
  MFA_CODE_FORMAT_MESSAGE,
  MFA_NETWORK_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  hasVerifiedFactor,
  mfaChallengeHref,
  mfaErrorMessage,
  mfaReturnPath,
  normalizeTotpCode,
  sessionNeedsMfaCode,
  verifiedTotpDevices,
} from "../../src/lib/admin-mfa";

const verified = { id: "f1", status: "verified", factor_type: "totp" };
const unverified = { id: "f2", status: "unverified", factor_type: "totp" };

const GENERIC = "Nie udało się sprawdzić kodu. Spróbuj ponownie za chwilę.";

const ALL_CODES = [
  "mfa_verification_failed",
  "mfa_verification_rejected",
  "mfa_challenge_expired",
  "mfa_factor_not_found",
  "mfa_factor_name_conflict",
  "too_many_enrolled_mfa_factors",
  "insufficient_aal",
  "mfa_ip_address_mismatch",
  "mfa_totp_enroll_not_enabled",
  "mfa_totp_verify_not_enabled",
  "session_not_found",
  "session_expired",
  "refresh_token_not_found",
  "over_request_rate_limit",
  "xyz",
];

test("hasVerifiedFactor: only a confirmed factor counts", () => {
  assert.equal(hasVerifiedFactor(undefined), false);
  assert.equal(hasVerifiedFactor(null), false);
  assert.equal(hasVerifiedFactor([]), false);
  assert.equal(hasVerifiedFactor([{ status: "unverified" }]), false);
  assert.equal(hasVerifiedFactor([{ status: "verified" }]), true);
  // Any factor type, as in is_admin().
  assert.equal(hasVerifiedFactor([{ status: "verified", factor_type: "phone" }]), true);
});

test("sessionNeedsMfaCode: a code only with a confirmed factor and below aal2", () => {
  assert.equal(sessionNeedsMfaCode(undefined, "aal1"), false);
  assert.equal(sessionNeedsMfaCode([verified], "aal1"), true);
  assert.equal(sessionNeedsMfaCode([verified], "aal2"), false);
  assert.equal(sessionNeedsMfaCode([verified], null), true);
  assert.equal(sessionNeedsMfaCode([verified], undefined), true);
  assert.equal(sessionNeedsMfaCode([unverified], "aal1"), false);
  assert.equal(sessionNeedsMfaCode([unverified, verified], "aal1"), true);
});

test("normalizeTotpCode: six digits, spaces and dashes taken out", () => {
  assert.equal(normalizeTotpCode("123456"), "123456");
  assert.equal(normalizeTotpCode(" 123 456 "), "123456");
  assert.equal(normalizeTotpCode("123-456"), "123456");
  assert.equal(normalizeTotpCode("12345"), null);
  assert.equal(normalizeTotpCode("1234567"), null);
  assert.equal(normalizeTotpCode("12a456"), null);
  assert.equal(normalizeTotpCode(""), null);
});

test("mfaReturnPath: a path on this site, never the code page itself", () => {
  assert.equal(mfaReturnPath(undefined), "/dashboard");
  assert.equal(mfaReturnPath(null), "/dashboard");
  assert.equal(mfaReturnPath("/admin/users?x=1"), "/admin/users?x=1");
  assert.equal(mfaReturnPath("/nowe-haslo"), "/nowe-haslo");
  assert.equal(mfaReturnPath("https://evil.pl"), "/dashboard");
  assert.equal(mfaReturnPath("//evil.pl"), "/dashboard");
  assert.equal(mfaReturnPath("javascript:alert(1)"), "/dashboard");
  assert.equal(mfaReturnPath("/weryfikacja-dwuetapowa"), "/dashboard");
  assert.equal(mfaReturnPath("/weryfikacja-dwuetapowa?redirect=/admin"), "/dashboard");
  assert.equal(mfaReturnPath("/weryfikacja-dwuetapowa/x"), "/dashboard");
});

test("mfaChallengeHref: the target travels encoded in ?redirect", () => {
  assert.equal(MFA_CHALLENGE_PATH, "/weryfikacja-dwuetapowa");
  assert.equal(
    mfaChallengeHref("/admin/users?x=1"),
    "/weryfikacja-dwuetapowa?redirect=%2Fadmin%2Fusers%3Fx%3D1"
  );
  // And comes back out of the code page unchanged.
  const back = new URL(mfaChallengeHref("/admin/users?x=1"), "https://gomambo.invalid");
  assert.equal(mfaReturnPath(back.searchParams.get("redirect")), "/admin/users?x=1");
});

test("mfaErrorMessage: Auth's codes in Polish, a safe fallback otherwise", () => {
  assert.equal(
    mfaErrorMessage({ code: "mfa_challenge_expired" }),
    "Kod wygasł. Wpisz nowy kod z aplikacji."
  );
  assert.ok(mfaErrorMessage({ code: "mfa_verification_failed" }).startsWith("Nieprawidłowy kod."));
  assert.ok(mfaErrorMessage({ code: "mfa_verification_rejected" }).startsWith("Nieprawidłowy kod."));
  assert.match(mfaErrorMessage({ status: 429 }), /Zbyt wiele prób/);
  assert.match(mfaErrorMessage({ code: "over_request_rate_limit" }), /Zbyt wiele prób/);
  assert.equal(mfaErrorMessage({ code: "session_expired" }), SESSION_EXPIRED_MESSAGE);
  assert.equal(mfaErrorMessage({ code: "refresh_token_not_found" }), SESSION_EXPIRED_MESSAGE);
  assert.equal(mfaErrorMessage({ code: "xyz" }), GENERIC);
  assert.equal(mfaErrorMessage(null), GENERIC);
  assert.equal(mfaErrorMessage(undefined), GENERIC);
});

test("verifiedTotpDevices: confirmed app factors only, with a name to show", () => {
  const devices = verifiedTotpDevices([
    { id: "a", status: "verified", factor_type: "totp", friendly_name: "Telefon", created_at: "2026-12-11T10:00:00Z" },
    { id: "b", status: "unverified", factor_type: "totp", friendly_name: "Porzucone" },
    { id: "c", status: "verified", factor_type: "phone", friendly_name: "SMS" },
    { id: "d", status: "verified", factor_type: "totp", friendly_name: "   " },
    { id: "e", status: "verified", factor_type: "totp" },
  ]);
  assert.deepEqual(devices, [
    { id: "a", name: "Telefon", createdAt: "2026-12-11T10:00:00Z" },
    { id: "d", name: "Aplikacja uwierzytelniająca", createdAt: "" },
    { id: "e", name: "Aplikacja uwierzytelniająca", createdAt: "" },
  ]);
  assert.deepEqual(verifiedTotpDevices(undefined), []);
});

test("texts address people without gendered verb forms", () => {
  const gendered = /łeś|łaś|ałeś|ałaś/;
  const texts = [
    ADMIN_NEEDS_CODE_MESSAGE,
    MFA_CODE_FORMAT_MESSAGE,
    MFA_NETWORK_MESSAGE,
    SESSION_EXPIRED_MESSAGE,
    ...Object.values(mfa).filter((v): v is string => typeof v === "string"),
    ...ALL_CODES.map((code) => mfaErrorMessage({ code })),
    mfaErrorMessage({ status: 429 }),
    mfaErrorMessage(null),
  ];
  for (const text of texts) {
    assert.doesNotMatch(text, gendered, text);
  }
});
