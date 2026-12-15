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
  IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE,
  IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON,
  IDENTITY_WITHDRAWN_REASON,
  IDENTITY_WITHDRAWN_REASON_PREFIX,
  identityResumeBlockedMessage,
  isIdentityWithdrawalPause,
} from "../../src/lib/identity-withdrawal";
import { SELFIE_RETENTION_ENABLED } from "../../src/lib/selfie-retention";

const ROOT = new URL("../../", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
/** JSX text wraps across lines; compare it as one line. */
const flat = (text: string) => text.replace(/\s+/g, " ");
const STATEMENT_CONDITION = "oświadczenie o prawie do wynajmu";

test("versions: a new biometric consent, the terms unchanged", () => {
  assert.equal(BIOMETRIC_CONSENT_VERSION, "2026-12-15");
  assert.equal(CURRENT_TERMS_VERSION, "2026-11-12");
  assert.equal(SELFIE_RETENTION_DAYS, 30);
});

test("the biometric consent says who, where, how long and how to withdraw", () => {
  const consent = [BIOMETRIC_CONSENT_TEXT, ...BIOMETRIC_CONSENT_DETAILS].join("\n");
  for (const needle of [
    "Amazon Rekognition",
    "Amazon Web Services",
    "Unii Europejskiej",
    "Jak długo",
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
    IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE,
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

test("\"Wznów\" promises the catalogue only on the marker's own condition", () => {
  // Published when the consent was withdrawn: back only with the statement (N3).
  assert.equal(identityResumeBlockedMessage(IDENTITY_WITHDRAWN_REASON), IDENTITY_RESUME_BLOCKED_MESSAGE);
  assert.ok(IDENTITY_WITHDRAWN_REASON.includes(STATEMENT_CONDITION));
  assert.ok(IDENTITY_RESUME_BLOCKED_MESSAGE.includes(`wróci do katalogu`));
  assert.ok(IDENTITY_RESUME_BLOCKED_MESSAGE.includes(STATEMENT_CONDITION));
  // Paused by the owner: approval only lifts the marker, the car stays paused.
  assert.equal(
    identityResumeBlockedMessage(IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON),
    IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE
  );
  assert.ok(!IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE.includes("katalog"));
  assert.ok(IDENTITY_RESUME_BLOCKED_OWNER_PAUSED_MESSAGE.includes("wznowić"));

  // The admin's approval answer makes the same distinction.
  const admin = flat(read("src/app/admin/cars/actions.ts"));
  const held = admin.slice(admin.indexOf("function approvalHeldMessage"));
  assert.ok(held.includes("reason === IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON"), "owner-paused branch");
  assert.ok(held.includes(`jeśli ma ${STATEMENT_CONDITION}`), "statement condition");
});

test("the privacy policy's withdrawal paragraph states the conditions of the cars' return", () => {
  const policy = flat(read("src/app/polityka-prywatnosci/page.tsx"));
  const start = policy.indexOf("Zgodę możesz wycofać w każdej chwili");
  assert.ok(start >= 0);
  const paragraph = policy.slice(start, policy.indexOf("</p>", start));
  assert.ok(paragraph.includes(STATEMENT_CONDITION), paragraph);
  assert.ok(paragraph.includes("wygasłego OC"), paragraph);
  assert.ok(paragraph.includes("wstrzymane wcześniej przez Ciebie pozostają wstrzymane"), paragraph);
  assert.ok(paragraph.includes("Odrzucona weryfikacja pozostaje odrzucona"), paragraph);
  assert.ok(!paragraph.includes("wracają do katalogu po zatwierdzeniu"), paragraph);
});

test("the withdrawal dialog and e-mail announce only what the withdrawal does", () => {
  const dialog = flat(read("src/app/dashboard/profile/biometric-consent-button.tsx"));
  assert.ok(
    dialog.includes('identityConsentActive && (identityStatus === "approved" || identityStatus === "pending")'),
    "re-verification tied to an active identity consent"
  );
  assert.ok(dialog.includes("{mustReverify && hasListedCars && ("), "car line");
  assert.ok(dialog.includes("{mustReverify && hasUpcomingRentals && ("), "rentals line");
  // The page decides as withdrawBiometricConsent does.
  const page = flat(read("src/app/dashboard/profile/page.tsx"));
  assert.ok(page.includes("identityConsentActive={identityConsentActive}"));

  const lib = flat(read("src/lib/biometric-consent.ts"));
  // Each marker counted exactly, never by the shared prefix.
  assert.ok(!lib.includes("IDENTITY_WITHDRAWN_REASON_PREFIX"));
  assert.ok(lib.includes("countMarked(IDENTITY_WITHDRAWN_REASON)"));
  assert.ok(lib.includes("countMarked(IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON)"));
  assert.ok(lib.includes("pozostaną wstrzymane — po weryfikacji możesz je wznowić"));
});

test("the phone route never says photos checked with the consent were not sent to AWS", () => {
  const actions = flat(read("src/app/verify-handoff/[token]/actions.ts"));
  // Without the consent, neither a photo nor the finalize goes past photos
  // already checked with it.
  assert.ok(actions.includes("if (!withConsent && holdsPhotosCheckedWithConsent(handoff))"));
  assert.ok(actions.includes("if (consentGiven === false && holdsPhotosCheckedWithConsent(handoff))"));
  // Going on without it removes them and records the change of mind.
  const restart = actions.slice(actions.indexOf("export async function restartHandoffWithoutConsent"));
  assert.ok(restart.includes("biometric_consent: false"));
  assert.ok(restart.includes('action: "withdrawn"'));
  // The consent is recorded before the first photo reaches AWS.
  const upload = actions.slice(
    actions.indexOf("export async function uploadHandoffPhoto"),
    actions.indexOf("export async function restartHandoffWithoutConsent")
  );
  assert.ok(upload.indexOf('action: "granted"') > 0);
  assert.ok(upload.indexOf('action: "granted"') < upload.indexOf("detectFace("));

  const flow = flat(read("src/app/verify-handoff/[token]/handoff-phone-flow.tsx"));
  assert.ok(flow.includes("const [consentGiven, setConsentGiven] = useState(false);"), "never pre-ticked");
  assert.ok(flow.includes("restartHandoffWithoutConsent(token)"));
  assert.ok(flat(read("src/app/verify-handoff/[token]/page.tsx")).includes("photosCheckedWithConsent={"));
});

test("the phone route never lets the automat skip photos taken without the consent", () => {
  const actions = flat(read("src/app/verify-handoff/[token]/actions.ts"));
  // The mirror image of the guards above: with the consent, neither a photo
  // nor the finalize goes past photos taken without it.
  assert.ok(actions.includes("if (withConsent && holdsPhotosTakenWithoutConsent(handoff))"));
  assert.ok(actions.includes("if (consentGiven === true && holdsPhotosTakenWithoutConsent(handoff))"));
  // Switching to the consent removes them first; nothing was withdrawn.
  const restart = actions.slice(actions.indexOf("export async function restartHandoffWithConsent"));
  assert.ok(restart.length > 0 && actions.includes("export async function restartHandoffWithConsent"));
  assert.ok(restart.includes("document_front_path: null"));
  assert.ok(!restart.includes('action: "withdrawn"'));

  const flow = flat(read("src/app/verify-handoff/[token]/handoff-phone-flow.tsx"));
  assert.ok(flow.includes("restartHandoffWithConsent(token)"));
  assert.ok(flow.includes("zrobisz je od nowa"));
  assert.ok(flat(read("src/app/verify-handoff/[token]/page.tsx")).includes("photosTakenWithoutConsent={"));
});

test("the face-match score stays in the panel, out of notifications and e-mails", () => {
  const alerts = flat(read("src/lib/identity-alerts.ts"));
  assert.ok(!alerts.includes("faceMatchScore"));
  assert.ok(!alerts.includes("describeAssessment"));
  assert.ok(!/zgodność/.test(alerts));
  assert.ok(alerts.includes("Do sprawdzenia w panelu."));
  // Old queue entries are redacted by 0054 into the same wording.
  const dir = new URL("supabase/migrations/", ROOT);
  const file = readdirSync(dir).find((name) => /^0054_.*\.sql$/.test(name));
  assert.ok(file);
  const sql = readFileSync(new URL(file, dir), "utf8");
  assert.ok(sql.includes("'\\1 Do sprawdzenia w panelu.'"));
  // A pre-pickup selfie kept after a withdrawal goes right after the decision.
  for (const rel of ["src/app/dashboard/rentals/verification-actions.ts", "src/app/admin/weryfikacje-najmu/actions.ts"]) {
    assert.ok(read(rel).includes("purgeWithdrawnPickupSelfie(admin, bookingId, booking.renter_id)"), rel);
  }
});

test("without an approved identity there is no pickup confirmation and no pickup data", () => {
  const host = flat(read("src/app/dashboard/rentals/verification-actions.ts"));
  const refusal = host.indexOf("return { error: RENTER_IDENTITY_NOT_APPROVED }");
  const approve = host.indexOf('.update({ status: "approved"', refusal);
  assert.ok(refusal > 0 && approve > refusal, "checked before the approval");
  const instructions = flat(read("src/lib/pickup-instructions.ts"));
  assert.ok(instructions.includes('.from("identity_verifications")'));
  assert.ok(instructions.includes('if (renterIdentity?.status !== "approved") return false;'));
  // Held instructions go out as soon as an identity is approved again.
  for (const rel of [
    "src/app/admin/verifications/actions.ts",
    "src/app/dashboard/profile/identity-actions.ts",
    "src/app/verify-handoff/[token]/actions.ts",
  ]) {
    assert.ok(read(rel).includes("sendHeldPickupInstructions("), rel);
  }
});

// The texts promise only the deletion that runs. While the age-based job is
// off, no text may name a period after the decision or an automatic clean-up;
// switching the job on means restoring that wording (and a new consent
// version) in the same change.
test("retention texts match SELFIE_RETENTION_ENABLED", () => {
  const policy = flat(readFileSync(new URL("src/app/polityka-prywatnosci/page.tsx", ROOT), "utf8"));
  const section6 = policy.slice(policy.indexOf("6. Okres przechowywania danych"), policy.indexOf("7. Twoje prawa"));
  const consent = [...BIOMETRIC_CONSENT_DETAILS, BOOKING_SELFIE_RETENTION_NOTE].join("\n");
  const promisesAge = (text: string) =>
    /SELFIE_RETENTION_DAYS|\b30 dni\b|w ciągu 2 dni|usuwamy automatycznie/.test(text);
  assert.equal(promisesAge(section6), SELFIE_RETENTION_ENABLED, "policy section 6");
  assert.equal(promisesAge(consent), SELFIE_RETENTION_ENABLED, "consent texts");
});
