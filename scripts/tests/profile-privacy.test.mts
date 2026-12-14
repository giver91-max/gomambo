/**
 * Since 0054 the profiles table answers a user session with that user's own
 * row only (admins: every row). Someone else's name and avatar come from the
 * profile_cards view; their phone, payout account, role and settings only
 * from the service role on the server. This guard fails when new code embeds
 * profiles from a place that runs with a user session and is not on the list
 * below — such an embed silently returns null for the other person.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "src");

// Embeds of profiles that are allowed, and why.
const ALLOWED_PREFIXES = [
  "src/app/admin/", // admin session (is_admin sees every row) or service role
];
const ALLOWED_FILES = new Set([
  "src/lib/pickup-instructions.ts", // service role; the only path of the owner's phone to the renter
  "src/lib/deposit-service.ts", // service role
  "src/app/dashboard/bookings/actions.ts", // requestExtraCharge: the owner's own row (booking.owner_id === user.id)
  "src/app/api/cron/daily/route.ts", // service role (cron)
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const files = walk(SRC).map((path) => ({
  rel: relative(ROOT, path).split("\\").join("/"),
  text: readFileSync(path, "utf8"),
}));

test("no user-session code embeds someone else's profiles row", () => {
  const offenders = files
    .filter(({ rel }) => !ALLOWED_PREFIXES.some((p) => rel.startsWith(p)) && !ALLOWED_FILES.has(rel))
    .filter(({ text }) => /\bprofiles\s*[!(]/.test(text))
    .map(({ rel }) => rel);
  assert.deepEqual(offenders, [], "Use profile_cards (name, avatar) or the service role (anything else).");
});

test("the renter's payment paths read the owner's payout account with the service role", () => {
  const payment = files.find(({ rel }) => rel === "src/app/dashboard/rentals/payment-actions.ts");
  assert.ok(payment);
  assert.doesNotMatch(payment.text, /stripe_connect_account_id, stripe_connect_onboarded\)\)/);
  assert.equal(payment.text.match(/getOwnerPayoutAccount\(createAdminClient\(\), booking\.owner_id\)/g)?.length, 3);
  // The car too: the renter's session no longer sees a car out of the
  // catalogue, and a car that is gone is not "payout setup missing".
  assert.doesNotMatch(payment.text, /cars\(brand, model, price_per_day/);
  assert.match(payment.text, /async function readBookingCar[\s\S]*?createAdminClient\(\)\s*\.from\("cars"\)/);
  // A failed read is not a missing setup; the renter hears that the
  // wynajmujący was asked only when the notice really exists.
  assert.equal(payment.text.match(/kind === "unavailable"/g)?.length, 3);
  assert.equal(payment.text.match(/await requestOwnerPayoutSetup\(createAdminClient\(\), booking\.owner_id\)/g)?.length, 3);
  const lib = files.find(({ rel }) => rel === "src/lib/owner-payout.ts");
  assert.ok(lib);
  assert.match(lib.text, /\.gte\("created_at"/, "at most one notice a day");
  assert.match(lib.text, /type: "payment_failed"/);
});

test("counterparty names come from profile_cards", () => {
  for (const rel of [
    "src/app/dashboard/messages/page.tsx",
    "src/app/dashboard/bookings/page.tsx",
    "src/app/dashboard/rentals/page.tsx",
    "src/app/auta/page.tsx",
    "src/app/auta/[id]/page.tsx",
  ]) {
    const file = files.find((f) => f.rel === rel);
    assert.ok(file, rel);
    assert.ok(file.text.includes("profile_cards"), `${rel} nie czyta profile_cards`);
    // What is left on profiles in these pages is the visitor's own row
    // (role, maintenance_bypass); a read by any other id would come back empty.
    for (const match of file.text.matchAll(/\.from\("profiles"\)/g)) {
      const chain = file.text.slice(match.index, file.text.indexOf(";", match.index));
      assert.match(chain, /\.eq\("id", user\.id\)/, `${rel}: profiles read for someone other than the visitor`);
    }
  }
});
