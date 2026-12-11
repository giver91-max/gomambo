/**
 * The company activation gate (OWN-7, src/lib/partner-verification.ts): only
 * a KRS extract or CEIDG printout marked as checked opens it, and a repeated
 * NIP is reported by name and status. Must match enforce_partner_column_rules
 * in migration 0054 (kinds 'krs' and 'ceidg', verified_at not null).
 *
 * Also read from the source: decidePartner checks the gate before its write,
 * and the admin card passes the gate's inputs to the decision buttons.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ACTIVATION_NEEDS_VERIFIED_EXTRACT,
  REGISTRATION_EXTRACT_KINDS,
  duplicateNipMessage,
  formatNipDuplicates,
  hasVerifiedRegistrationExtract,
} from "../../src/lib/partner-verification";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => readFileSync(ROOT + file, "utf8");
const CHECKED = "2026-12-11T10:00:00Z";

test("no documents: the gate stays shut", () => {
  assert.equal(hasVerifiedRegistrationExtract([]), false);
});

test("a checked document of another kind does not open the gate", () => {
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "insurance", verified_at: CHECKED }]), false);
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "nip_confirmation", verified_at: CHECKED }]), false);
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "other", verified_at: CHECKED }]), false);
});

test("an extract not yet checked does not open the gate", () => {
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "krs", verified_at: null }]), false);
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "ceidg", verified_at: null }]), false);
});

test("a checked KRS extract or CEIDG printout opens it", () => {
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "ceidg", verified_at: CHECKED }]), true);
  assert.equal(hasVerifiedRegistrationExtract([{ kind: "krs", verified_at: CHECKED }]), true);
  assert.equal(
    hasVerifiedRegistrationExtract([
      { kind: "other", verified_at: CHECKED },
      { kind: "krs", verified_at: CHECKED },
    ]),
    true
  );
});

test("the kinds match the database rule in migration 0054", () => {
  assert.deepEqual([...REGISTRATION_EXTRACT_KINDS].sort(), ["ceidg", "krs"]);
});

test("duplicate NIP holders are listed by name and status", () => {
  assert.equal(
    formatNipDuplicates([
      { tradeName: "A", statusLabel: "Zweryfikowana" },
      { tradeName: "B", statusLabel: "Współpraca zakończona" },
    ]),
    "A (Zweryfikowana), B (Współpraca zakończona)"
  );
  assert.equal(formatNipDuplicates([]), "");
  assert.ok(duplicateNipMessage("A (Zweryfikowana)").startsWith("Ten sam NIP ma już w GoMambo: A (Zweryfikowana)."));
  assert.ok(duplicateNipMessage("A (Zweryfikowana)").includes("Powtórzony NIP sprawdzony"));
});

test("the refusal names the document kinds as the company's upload menu does", () => {
  // The same labels as PARTNER_DOCUMENT_KINDS in src/app/dashboard/firma/document-kinds.ts.
  const kinds = read("src/app/dashboard/firma/document-kinds.ts");
  assert.match(kinds, /\{ value: "krs", label: "Odpis z KRS" \}/);
  assert.match(kinds, /\{ value: "ceidg", label: "Wydruk z CEIDG" \}/);
  assert.ok(ACTIVATION_NEEDS_VERIFIED_EXTRACT.includes("„Odpis z KRS”"));
  assert.ok(ACTIVATION_NEEDS_VERIFIED_EXTRACT.includes("„Wydruk z CEIDG”"));
  assert.ok(ACTIVATION_NEEDS_VERIFIED_EXTRACT.includes("„Oznacz jako sprawdzony”"));
});

test("the texts use no gendered past forms", () => {
  for (const text of [ACTIVATION_NEEDS_VERIFIED_EXTRACT, duplicateNipMessage("A (Zweryfikowana)")]) {
    assert.doesNotMatch(text, /łeś|łaś/);
  }
});

test("decidePartner checks the gate before it writes, and maps the database refusal", () => {
  const source = read("src/app/admin/partnerzy/actions.ts");
  const body = source.slice(source.indexOf("export async function decidePartner"));
  const gate = body.indexOf("activationGateError(admin, partnerId, options.acceptDuplicateNip === true)");
  const write = body.indexOf('.from("partners")\n    .update(');
  assert.ok(gate > 0, "no activation gate in decidePartner");
  assert.ok(write > 0, "no partners update in decidePartner");
  assert.ok(gate < write, "the gate runs after the write");
  // 23514 is enforce_partner_column_rules refusing the activation (0054).
  assert.match(body, /error\.code === "23514"[\s\S]{0,120}ACTIVATION_NEEDS_VERIFIED_EXTRACT/);
  // One signature for both specs: the moderation ground and the duplicate-NIP confirmation.
  assert.match(
    source,
    /options: \{ ground\?: string; acceptDuplicateNip\?: boolean \} = \{\}/
  );
});

test("the admin card hands the gate's inputs to the decision buttons", () => {
  const page = read("src/app/admin/partnerzy/page.tsx");
  assert.match(page, /canActivate=\{hasVerifiedExtract\}/);
  assert.match(page, /duplicateNipOf=\{duplicateNipOf\}/);
  const card = read("src/app/admin/partnerzy/decide-partner.tsx");
  // The activation button stays visible, only disabled.
  assert.match(card, /disabled=\{isPending \|\| activationBlocked\}/);
  assert.match(card, /acceptDuplicateNip: next === "active" && acceptDuplicateNip/);
  assert.match(card, /<ModerationReasonFields/);
});
