/**
 * The admins' daily digest (N6): no mail when nothing waits on GoMambo,
 * escaped labels, Warsaw time, a capped list per section, and the counts of
 * what waits on owners and companies listed only when non-zero.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_DIGEST_MAX_ROWS,
  ADMIN_DIGEST_MIN_AGE_HOURS,
  buildAdminDigest,
  type AdminDigestInput,
  type AdminDigestRow,
} from "../../src/lib/admin-digest";

const SITE = "https://www.gomambo.pl";

const empty: AdminDigestInput = {
  verifications: [],
  cars: [],
  partners: [],
  carsWaitingOnOwner: 0,
  partnersWaitingOnCompany: 0,
};

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

test("the thresholds are the ones the texts describe", () => {
  assert.equal(ADMIN_DIGEST_MIN_AGE_HOURS, 24);
  assert.equal(ADMIN_DIGEST_MAX_ROWS, 20);
});

test("nothing waiting on GoMambo: no mail, even with cars waiting on their owners", () => {
  assert.equal(buildAdminDigest(empty, SITE), null);
  assert.equal(buildAdminDigest({ ...empty, carsWaitingOnOwner: 3 }, SITE), null);
  assert.equal(buildAdminDigest({ ...empty, carsWaitingOnOwner: 3, partnersWaitingOnCompany: 2 }, SITE), null);
});

test("one verification: subject with the total, escaped label, Warsaw time, only its own section", () => {
  const digest = buildAdminDigest(
    { ...empty, verifications: [{ label: "<b>Jan</b>", waitingSince: "2026-12-10T07:00:00Z" }] },
    SITE
  );
  assert.ok(digest);
  assert.ok(digest.subject.endsWith("— 1"), digest.subject);
  assert.equal(digest.subject, "GoMambo: zaległe sprawdzenia (ponad 24 h) — 1");
  assert.ok(digest.html.includes("&lt;b&gt;Jan&lt;/b&gt;"));
  assert.ok(!digest.html.includes("<b>Jan</b>"));
  assert.ok(digest.html.includes("10.12.2026"));
  // 07:00 UTC in December is 08:00 in Warsaw (CET).
  assert.ok(digest.html.includes("08:00"));
  assert.ok(digest.html.includes(`${SITE}/admin/verifications`));
  assert.ok(digest.html.includes("Weryfikacje tożsamości (1)"));
  assert.ok(!digest.html.includes("/admin/cars"));
  assert.ok(!digest.html.includes("/admin/partnerzy"));
  assert.ok(!digest.html.includes("Bez działania po stronie GoMambo"));
});

test("a long section lists the first 20 and sums up the rest", () => {
  const cars: AdminDigestRow[] = Array.from({ length: 25 }, (_, i) => ({
    label: `Auto testowe ${i + 1}`,
    waitingSince: "2026-12-01T10:00:00Z",
  }));
  const digest = buildAdminDigest({ ...empty, cars }, SITE);
  assert.ok(digest);
  assert.ok(digest.subject.endsWith("— 25"), digest.subject);
  assert.equal(count(digest.html, "<li>Auto testowe "), 20);
  assert.ok(digest.html.includes("<li>Auto testowe 20 "));
  assert.ok(!digest.html.includes("Auto testowe 21 "));
  assert.ok(digest.html.includes("… i jeszcze 5"));
  assert.ok(digest.html.includes("Auta do zatwierdzenia (25)"));
  assert.ok(digest.html.includes(`${SITE}/admin/cars`));
  assert.ok(!digest.html.includes("/admin/verifications"));
});

test("a section at the cap has no summing-up line", () => {
  const partners: AdminDigestRow[] = Array.from({ length: 20 }, (_, i) => ({
    label: `Firma ${i + 1}`,
    waitingSince: "2026-12-01T10:00:00Z",
  }));
  const digest = buildAdminDigest({ ...empty, partners }, SITE);
  assert.ok(digest);
  assert.equal(count(digest.html, "<li>Firma "), 20);
  assert.ok(!digest.html.includes("i jeszcze"));
  assert.ok(digest.html.includes(`${SITE}/admin/partnerzy`));
});

test("owner and company counts appear in the no-action sentence, zero counts do not", () => {
  const one: AdminDigestRow[] = [{ label: "Firma X, Kraków", waitingSince: "2026-12-01T10:00:00Z" }];

  const both = buildAdminDigest({ ...empty, partners: one, carsWaitingOnOwner: 4, partnersWaitingOnCompany: 2 }, SITE);
  assert.ok(both);
  const sentence = both.html.slice(both.html.indexOf("Bez działania po stronie GoMambo"));
  assert.ok(sentence.startsWith("Bez działania po stronie GoMambo"));
  assert.ok(sentence.includes("Auta czekające na uzupełnienie przez właściciela: 4"));
  assert.ok(sentence.includes("Wypożyczalnie czekające na dokument rejestrowy: 2"));

  const carsOnly = buildAdminDigest({ ...empty, partners: one, carsWaitingOnOwner: 4 }, SITE);
  assert.ok(carsOnly);
  assert.ok(carsOnly.html.includes("Auta czekające na uzupełnienie przez właściciela: 4"));
  assert.ok(!carsOnly.html.includes("Wypożyczalnie czekające na dokument rejestrowy"));

  const companiesOnly = buildAdminDigest({ ...empty, partners: one, partnersWaitingOnCompany: 1 }, SITE);
  assert.ok(companiesOnly);
  assert.ok(!companiesOnly.html.includes("Auta czekające na uzupełnienie"));
  assert.ok(companiesOnly.html.includes("Wypożyczalnie czekające na dokument rejestrowy: 1"));

  const none = buildAdminDigest({ ...empty, partners: one }, SITE);
  assert.ok(none);
  assert.ok(!none.html.includes("Bez działania po stronie GoMambo"));
});

test("sections keep their order and the subject counts all of them", () => {
  const row: AdminDigestRow = { label: "x", waitingSince: "2026-12-01T10:00:00Z" };
  const digest = buildAdminDigest({ ...empty, verifications: [row, row], cars: [row], partners: [row] }, SITE);
  assert.ok(digest);
  assert.ok(digest.subject.endsWith("— 4"), digest.subject);
  const v = digest.html.indexOf("Weryfikacje tożsamości (2)");
  const c = digest.html.indexOf("Auta do zatwierdzenia (1)");
  const p = digest.html.indexOf("Wypożyczalnie do weryfikacji (1)");
  assert.ok(v >= 0 && c > v && p > c);
});
