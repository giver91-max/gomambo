/**
 * N3: what "Zatwierdź" needs (approval-gate.ts), the Regulamin check, and the
 * statement marker the database writes (0054) — the app recognises a car
 * waiting for its owner's statement only by that exact string.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isAwaitingOwnerStatement,
  missingForApproval,
  OWNER_TERMS_MISSING,
  PARTNER_INACTIVE_REASON,
  RENTAL_RIGHT_PENDING_REASON,
  revertIsTakedown,
  type ApprovalFacts,
} from "../../src/app/admin/cars/approval-gate.ts";
import { CURRENT_TERMS_VERSION, hasAcceptedCurrentTerms } from "../../src/lib/terms.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const complete: ApprovalFacts = {
  registrationNumber: "SK 12345",
  insuranceDocumentPath: "owner/car/polisa.pdf",
  insuranceValidUntil: "2027-06-30",
  inspectionValidUntil: "2027-03-31",
  rentalRightConfirmedAt: "2026-12-01T10:00:00Z",
  partner: null,
  ownerVerification: "approved",
  ownerAcceptedCurrentTerms: true,
};

function migration0054(): string {
  const dir = join(ROOT, "supabase/migrations");
  const file = readdirSync(dir).find((name) => /^0054_/.test(name));
  assert.ok(file, "supabase/migrations has no 0054_ migration");
  return readFileSync(join(dir, file), "utf8");
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

test("a complete car of a verified owner under the current Regulamin needs nothing", () => {
  assert.deepEqual(missingForApproval(complete), []);
});

test("an owner without the current Regulamin blocks approval", () => {
  assert.ok(missingForApproval({ ...complete, ownerAcceptedCurrentTerms: false }).includes(OWNER_TERMS_MISSING));
});

test("a company car asks for the Regulamin only — no identity, no P2B", () => {
  const missing = missingForApproval({
    ...complete,
    partner: { status: "active", statusLabel: "aktywna" },
    ownerVerification: null,
    ownerAcceptedCurrentTerms: false,
  });
  assert.deepEqual(missing, [OWNER_TERMS_MISSING]);
});

test("a car without the rental-right statement is not approvable", () => {
  assert.ok(
    missingForApproval({ ...complete, rentalRightConfirmedAt: null }).includes("oświadczenie o prawie do wynajmu")
  );
});

test("only a paused car with the exact marker waits for its owner's statement", () => {
  assert.equal(isAwaitingOwnerStatement({ status: "paused", rejection_reason: RENTAL_RIGHT_PENDING_REASON }), true);
  assert.equal(isAwaitingOwnerStatement({ status: "paused", rejection_reason: null }), false);
  assert.equal(isAwaitingOwnerStatement({ status: "pending", rejection_reason: RENTAL_RIGHT_PENDING_REASON }), false);
  assert.equal(isAwaitingOwnerStatement({ status: "paused", rejection_reason: PARTNER_INACTIVE_REASON }), false);
});

test("only a car that was in the catalogue (or could return by itself) is taken down", () => {
  assert.equal(revertIsTakedown({ status: "approved", rejection_reason: null }), true);
  // Paused by its owner: "Wznów" would publish it.
  assert.equal(revertIsTakedown({ status: "paused", rejection_reason: null }), true);
  // Paused by the database: never in the catalogue meanwhile — a plain revert.
  for (const marker of [
    RENTAL_RIGHT_PENDING_REASON,
    PARTNER_INACTIVE_REASON,
    "Wstrzymane: wygasła polisa OC lub badanie techniczne — dodaj aktualny dokument w edycji auta.",
  ]) {
    assert.equal(revertIsTakedown({ status: "paused", rejection_reason: marker }), false, marker);
  }
  assert.equal(revertIsTakedown({ status: "rejected", rejection_reason: "Brak zdjęć" }), false);
  // The review card and the server action use the same rule.
  const card = readFileSync(join(ROOT, "src/app/admin/cars/car-review-card.tsx"), "utf8");
  const actions = readFileSync(join(ROOT, "src/app/admin/cars/actions.ts"), "utf8");
  assert.match(card, /const isTakedown = revertIsTakedown\(car\);/);
  assert.match(actions, /const takedown = revertIsTakedown\(current\);/);
});

test("hasAcceptedCurrentTerms accepts only the version in force", () => {
  assert.equal(hasAcceptedCurrentTerms(CURRENT_TERMS_VERSION), true);
  assert.equal(hasAcceptedCurrentTerms("2026-07-16"), false);
  assert.equal(hasAcceptedCurrentTerms(null), false);
  assert.equal(hasAcceptedCurrentTerms(undefined), false);
});

test("the markers match migration 0054 character for character", () => {
  const sql = migration0054();
  // enforce_car_update_rules (owner resume block and the N3 rule) and
  // enforce_car_insert_rules all write or compare the statement marker.
  assert.ok(
    occurrences(sql, RENTAL_RIGHT_PENDING_REASON) >= 3,
    "RENTAL_RIGHT_PENDING_REASON should appear at least 3 times in 0054"
  );
  // The company marker the merged enforce_car_update_rules keeps from 0042;
  // approveCar and the resume messages tell it apart by this string.
  assert.ok(sql.includes(PARTNER_INACTIVE_REASON), "PARTNER_INACTIVE_REASON is missing from 0054");
});
