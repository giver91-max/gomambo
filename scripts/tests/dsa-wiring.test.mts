/**
 * DSA art. 16 and 17 in the app, read from the source: every moderation path
 * sends the statement of reasons and records the decision, the report links
 * and the contact point are where people look for them, the receipt cannot
 * be used to send arbitrary text, and the daily job runs its last three steps
 * in the agreed order with the irreversible selfie deletion still off.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DECISION_TEXT, type ModerationDecisionKind } from "../../src/lib/moderation-statement";
import { SELFIE_RETENTION_ENABLED } from "../../src/lib/selfie-retention";
import { ORPHAN_PHOTO_SWEEP_ENABLED } from "../../src/lib/storage-housekeeping";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Every place a moderation decision is taken. */
const MODERATION_FILES = [
  "src/app/admin/cars/actions.ts", // car_rejected, car_unpublished
  "src/app/dashboard/cars/[id]/edit/actions.ts", // car_deleted (an admin removing someone else's car)
  "src/app/api/cron/daily/route.ts", // car_paused_documents (automated)
  "src/app/admin/reviews/actions.ts", // review_hidden
  "src/app/admin/verifications/actions.ts", // identity_rejected
  "src/app/admin/partnerzy/actions.ts", // partner_*
  "src/app/admin/users/actions.ts", // account_deleted
];

test("every moderation path sends the statement of reasons and records the decision", () => {
  for (const rel of MODERATION_FILES) {
    const text = read(rel);
    assert.match(text, /moderationStatementHtml\(/, `${rel}: no statement of reasons`);
    assert.match(text, /recordModerationDecision\(/, `${rel}: decision not recorded`);
  }
});

test("every decision kind is taken somewhere", () => {
  const all = MODERATION_FILES.map(read).join("\n");
  for (const kind of Object.keys(DECISION_TEXT) as ModerationDecisionKind[]) {
    // decidePartner picks its kind at run time from the new status.
    if (kind.startsWith("partner_")) continue;
    assert.ok(all.includes(`kind: "${kind}"`), `${kind} is never recorded`);
  }
  assert.match(read("src/app/admin/partnerzy/actions.ts"), /kind: statement\.kind/);
});

test("statements reach people who turned e-mail notifications off", () => {
  for (const rel of MODERATION_FILES) {
    // The account is gone by the time the mail is sent: it goes straight to the address.
    if (rel === "src/app/admin/users/actions.ts") {
      assert.match(read(rel), /sendNotificationEmail\(/);
      continue;
    }
    assert.match(read(rel), /alwaysEmail: /, `${rel}: notifyUser without alwaysEmail`);
  }
});

test("the receipt quotes neither the reporter's text nor their name", () => {
  const text = read("src/lib/content-reports.ts");
  const start = text.indexOf("export async function sendReportReceipt");
  const end = text.indexOf("export async function sendReportDecision");
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(text.slice(start, end), /explanation|reporterName|reporter_name/);
});

test("the car page links to the report form for the listing, its reviews, the owner and the company", () => {
  const page = read("src/app/auta/[id]/page.tsx");
  for (const typ of ["car", "review", "profile", "partner"]) {
    assert.ok(page.includes(`/zglos-naruszenie?typ=${typ}&id=`), `no "Zgłoś" link for ${typ}`);
  }
});

test("both footers link the report form and name the DSA contact point in Polish and English", () => {
  for (const rel of ["src/components/site-footer.tsx", "src/components/landing-page.tsx"]) {
    const text = read(rel);
    assert.ok(text.includes('href="/zglos-naruszenie"'), `${rel}: no report link`);
    assert.match(text, /Punkt kontaktowy DSA/, `${rel}: no contact point`);
    assert.match(text, /DSA point of contact/, `${rel}: no English contact point`);
  }
});

test("the daily job: car documents, then selfie retention, then the admin digest", () => {
  const route = read("src/app/api/cron/daily/route.ts");
  const at = (name: string) => route.indexOf(`step("${name}"`);
  assert.ok(at("car-documents") > 0, "no car-documents step");
  assert.ok(at("selfie-retention") > at("car-documents"), "selfie-retention not after car-documents");
  assert.ok(at("admin-digest") > at("selfie-retention"), "admin-digest not after selfie-retention");
  assert.match(route, /\bselfiesPurged,/);
  assert.match(route, /\badminDigest,/);
});

test("the daily job: the orphaned-photo sweep and the storage total after the selfies, before the digest", () => {
  const route = read("src/app/api/cron/daily/route.ts");
  const at = (name: string) => route.indexOf(`step("${name}"`);
  assert.ok(at("orphan-photos") > at("selfie-retention"), "orphan-photos not after selfie-retention");
  assert.ok(at("storage-usage") > at("orphan-photos"), "storage-usage not after orphan-photos");
  assert.ok(at("admin-digest") > at("storage-usage"), "admin-digest not after storage-usage");
  assert.match(route, /\borphanPhotos,/);
  assert.match(route, /\bstorageUsage,/);
});

test("the report form caps the receipts and counts mailboxes, not spellings", () => {
  const action = read("src/app/zglos-naruszenie/actions.ts");
  assert.match(action, /reportEmailKey\(value\.reporterEmail\)/);
  assert.match(action, /"reporter_email_key"/);
  assert.match(action, /receiptGateFor\(/);
  assert.match(action, /receipt_skipped_at/);
  // The old per-spelling lookups are gone.
  assert.doesNotMatch(action, /eq\("reporter_email",/);
});

// A tripwire, not a rule: switch it together with SELFIE_RETENTION_ENABLED
// once the owner has agreed to the first run and read the dry-run counts.
test("the irreversible selfie deletion stays off until the owner agrees", () => {
  assert.equal(SELFIE_RETENTION_ENABLED, false);
});

// The same for the orphaned-photo sweep (avatars, car-images): switch it
// together with ORPHAN_PHOTO_SWEEP_ENABLED once the owner has agreed to the
// first run and read the dry-run count.
test("the irreversible orphaned-photo sweep stays off until the owner agrees", () => {
  assert.equal(ORPHAN_PHOTO_SWEEP_ENABLED, false);
});
