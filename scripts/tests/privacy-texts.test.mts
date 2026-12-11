/**
 * Consent and privacy texts: the consent versions, what the biometric
 * consent tells the user, the privacy policy naming every recipient, and the
 * withdrawal pause reasons kept identical in code and in migration 0054.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  BIOMETRIC_CONSENT_DETAILS,
  BIOMETRIC_CONSENT_TEXT,
  BIOMETRIC_CONSENT_VERSION,
  BOOKING_BIOMETRIC_CONSENT_TEXT,
  BOOKING_SELFIE_RETENTION_NOTE,
  BOOKING_SHARE_ACK_TEXT,
  CURRENT_TERMS_VERSION,
  SELFIE_RETENTION_DAYS,
} from "../../src/lib/terms";
import {
  IDENTITY_RESUME_BLOCKED_MESSAGE,
  IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON,
  IDENTITY_WITHDRAWN_REASON,
  IDENTITY_WITHDRAWN_REASON_PREFIX,
  isIdentityWithdrawalPause,
} from "../../src/lib/identity-withdrawal";

const ROOT = new URL("../../", import.meta.url);

test("versions: a new biometric consent, the terms unchanged", () => {
  assert.equal(BIOMETRIC_CONSENT_VERSION, "2026-12-11");
  assert.equal(CURRENT_TERMS_VERSION, "2026-11-12");
  assert.equal(SELFIE_RETENTION_DAYS, 30);
});

test("the biometric consent says who, where, how long and how to withdraw", () => {
  const consent = [BIOMETRIC_CONSENT_TEXT, ...BIOMETRIC_CONSENT_DETAILS].join("\n");
  for (const needle of [
    "Amazon Rekognition",
    "Amazon Web Services",
    "Unii Europejskiej",
    "30 dni",
    "Wycofaj zgodę biometryczną",
    "człowiek",
  ]) {
    assert.ok(consent.includes(needle), needle);
  }
  assert.ok(BOOKING_BIOMETRIC_CONSENT_TEXT.includes("Amazon Rekognition"));
});

test("consent texts are gender-neutral", () => {
  const texts = [
    BIOMETRIC_CONSENT_TEXT,
    ...BIOMETRIC_CONSENT_DETAILS,
    BOOKING_SHARE_ACK_TEXT,
    BOOKING_BIOMETRIC_CONSENT_TEXT,
    BOOKING_SELFIE_RETENTION_NOTE,
    IDENTITY_WITHDRAWN_REASON,
    IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON,
    IDENTITY_RESUME_BLOCKED_MESSAGE,
  ];
  // A past-tense verb ending in -łeś/-łaś (not "właściciel").
  for (const text of texts) assert.doesNotMatch(text, /ł[ae]ś(?!\p{L})/iu, text);
});

test("the privacy policy names every recipient and legal basis", () => {
  const policy = readFileSync(new URL("src/app/polityka-prywatnosci/page.tsx", ROOT), "utf8");
  for (const needle of [
    "Stripe Payments Europe",
    "Amazon Rekognition",
    "art. 22",
    "art. 6 ust. 1 lit. c",
    "art. 9 ust. 2 lit. a",
    "OpenStreetMap",
    "Resend",
    "Vercel",
    "Supabase",
    "SMSAPI",
    "reCAPTCHA",
    "CookieSettingsLink",
    "SELFIE_RETENTION_DAYS",
  ]) {
    assert.ok(policy.includes(needle), needle);
  }
  assert.ok(!policy.includes("trenowania"));
});

test("the other side of a booking is not promised a phone number", () => {
  const policy = readFileSync(new URL("src/app/polityka-prywatnosci/page.tsx", ROOT), "utf8");
  const start = policy.indexOf("druga strona wynajmu albo rozmowy");
  assert.ok(start >= 0);
  const sentence = policy.slice(start, policy.indexOf(".", start));
  assert.ok(sentence.includes("imię i nazwisko, zdjęcie profilowe i wiadomości"), sentence);
  assert.ok(!sentence.includes("telefon"), sentence);
});

test("the withdrawal pause reasons match migration 0054 exactly", () => {
  const dir = new URL("supabase/migrations/", ROOT);
  const file = readdirSync(dir).find((name) => /^0054_.*\.sql$/.test(name));
  assert.ok(file, "0054 migration");
  const sql = readFileSync(new URL(file, dir), "utf8");
  assert.ok(sql.includes(IDENTITY_WITHDRAWN_REASON));
  assert.ok(sql.includes(IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON));
  assert.ok(IDENTITY_WITHDRAWN_REASON.startsWith(IDENTITY_WITHDRAWN_REASON_PREFIX));
  assert.ok(IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON.startsWith(IDENTITY_WITHDRAWN_REASON_PREFIX));
  assert.equal(
    isIdentityWithdrawalPause(
      "Wstrzymane: wygasła polisa OC lub badanie techniczne — dodaj aktualny dokument w edycji auta."
    ),
    false
  );
});
