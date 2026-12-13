/**
 * DSA art. 16 and 17: the statement of reasons sent with every moderation
 * decision (src/lib/moderation-statement.ts) and the rules of the public
 * report form (src/lib/content-report-rules.ts). The kinds, grounds,
 * categories and limits are also the CHECK lists of content_reports and
 * moderation_decisions in migration 0054.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APPEAL_TEXT,
  DECISION_TEXT,
  GROUNDS_FOR,
  MODERATION_GROUNDS,
  MODERATION_TARGET_TYPE,
  defaultGround,
  groundAllowed,
  isModerationGround,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
  type ModerationDecisionKind,
} from "../../src/lib/moderation-statement";
import {
  RECEIPTS_PER_HOUR,
  RECEIPTS_PER_MAILBOX_PER_DAY,
  REPORT_CATEGORIES,
  REPORT_DECISIONS,
  isGomamboUrl,
  isSameOtherReport,
  parseContentReportForm,
  receiptGate,
  reportEmailKey,
  reportReference,
} from "../../src/lib/content-report-rules";

const KINDS = Object.keys(DECISION_TEXT) as ModerationDecisionKind[];

test("(1) the facts are escaped", () => {
  const html = moderationStatementHtml({
    kind: "car_rejected",
    facts: '<a href="x">klik</a>',
    ground: "listing_rules",
    automation: { kind: "human" },
  });
  assert.ok(!html.includes('<a href="x">'));
  assert.ok(html.includes("&lt;a href=&quot;x&quot;&gt;"));
});

test("(2) every statement is complete: decision, scope, ground and how to appeal", () => {
  for (const kind of KINDS) {
    const ground = defaultGround(kind);
    const html = moderationStatementHtml({ kind, facts: "Fakty.", ground, automation: { kind: "human" } });
    assert.ok(html.includes(DECISION_TEXT[kind].decision), kind);
    assert.ok(html.includes(DECISION_TEXT[kind].scope), kind);
    assert.ok(html.includes(MODERATION_GROUNDS[ground].basis), kind);
    assert.ok(html.includes("kontakt@gomambo.pl"), kind);
    assert.ok(html.includes("14 dni"), kind);
  }
});

test("(3) a decision after a report says so", () => {
  const base = { kind: "car_unpublished" as const, facts: "Fakty.", ground: "listing_rules" as const, automation: { kind: "human" as const } };
  assert.ok(moderationStatementHtml({ ...base, afterNotice: true }).includes("po zgłoszeniu naruszenia"));
  assert.ok(!moderationStatementHtml({ ...base, afterNotice: false }).includes("po zgłoszeniu naruszenia"));
  assert.ok(!moderationStatementHtml(base).includes("po zgłoszeniu naruszenia"));
});

test("(4) automation is stated", () => {
  const automated = moderationStatementHtml({
    kind: "car_paused_documents",
    facts: "Wygasła polisa OC.",
    ground: "car_documents",
    automation: { kind: "automated", how: "codzienne sprawdzenie dat" },
  });
  assert.ok(automated.includes("automatycznie"));
  assert.ok(automated.includes("codzienne sprawdzenie dat"));
  const human = moderationStatementHtml({
    kind: "car_rejected",
    facts: "Fakty.",
    ground: "listing_rules",
    automation: { kind: "human" },
  });
  assert.ok(human.includes("bez użycia narzędzi automatycznych"));
  const assisted = moderationStatementHtml({
    kind: "identity_rejected",
    facts: "Fakty.",
    ground: "identity_verification",
    automation: { kind: "human_assisted", tool: "porównania zdjęć" },
  });
  assert.ok(assisted.includes("Pomocniczo korzystała z porównania zdjęć."));
});

test("(5) every decision has grounds, all of them known", () => {
  for (const kind of KINDS) {
    assert.ok(GROUNDS_FOR[kind].length >= 1, kind);
    for (const g of GROUNDS_FOR[kind]) assert.ok(isModerationGround(g), `${kind}: ${g}`);
    assert.equal(defaultGround(kind), GROUNDS_FOR[kind][0]);
    assert.ok(MODERATION_TARGET_TYPE[kind], kind);
  }
  assert.equal(groundAllowed("review_hidden", "listing_rules"), false);
  assert.equal(groundAllowed("partner_suspended", "company_verification"), true);
  assert.equal(groundAllowed("partner_suspended", "toString"), false);
  assert.equal(isModerationGround("constructor"), false);
  // The company decisions share one list — the admin card offers one select for all its buttons.
  const partnerKinds: ModerationDecisionKind[] = [
    "partner_changes_requested",
    "partner_suspended",
    "partner_terminated",
    "partner_back_to_review",
  ];
  for (const kind of partnerKinds) assert.deepEqual(GROUNDS_FOR[kind], GROUNDS_FOR.partner_suspended);
});

test("(6) the texts use no gendered past forms", () => {
  const texts = [
    ...Object.values(DECISION_TEXT).flatMap((t) => [t.decision, t.scope]),
    ...Object.values(MODERATION_GROUNDS).flatMap((g) => [g.label, g.short, g.basis]),
    ...Object.values(REPORT_CATEGORIES),
    ...Object.values(REPORT_DECISIONS).flatMap((d) => [d.admin, d.reporter]),
    APPEAL_TEXT,
  ];
  for (const text of texts) assert.doesNotMatch(text, /łeś|łaś/, text);
});

const valid = {
  typ: "car",
  id: "3F2A9C1E-0000-4000-8000-000000000000",
  category: "fraud",
  explanation: "Zdjęcia pochodzą z innego portalu.",
  contentUrl: "",
  reporterName: "",
  reporterEmail: "",
  goodFaith: true,
};

test("(7) the report form is validated with the exact messages", () => {
  const ok = parseContentReportForm(valid);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.targetType, "car");
    assert.equal(ok.value.targetParamId, "3f2a9c1e-0000-4000-8000-000000000000");
    assert.equal(ok.value.reporterEmail, null);
  }

  const badId = parseContentReportForm({ ...valid, id: "zly" });
  assert.ok(badId.ok && badId.value.targetType === "other" && badId.value.targetParamId === null);

  assert.deepEqual(parseContentReportForm({ ...valid, category: "" }), {
    ok: false,
    error: "Wybierz, czego dotyczy zgłoszenie.",
  });
  assert.deepEqual(parseContentReportForm({ ...valid, explanation: "a".repeat(19) }), {
    ok: false,
    error: "Opisz, dlaczego ta treść narusza prawo lub Regulamin — co najmniej 20 znaków.",
  });
  assert.deepEqual(parseContentReportForm({ ...valid, goodFaith: false }), {
    ok: false,
    error: "Potwierdź, że zgłoszenie składasz w dobrej wierze.",
  });
  assert.deepEqual(parseContentReportForm({ ...valid, reporterEmail: "zly" }), {
    ok: false,
    error: "Sprawdź adres e-mail albo zostaw to pole puste.",
  });

  const email = parseContentReportForm({ ...valid, reporterEmail: " Jan@Example.PL " });
  assert.ok(email.ok && email.value.reporterEmail === "jan@example.pl");

  const other = { ...valid, typ: "other", id: "" };
  for (const url of ["https://evil.com/x", "https://gomambo.pl.evil.com/", "javascript:alert(1)"]) {
    const result = parseContentReportForm({ ...other, contentUrl: url });
    assert.equal(result.ok, false, url);
  }
  for (const url of ["https://www.gomambo.pl/auta/abc", "https://gomambo.pl/"]) {
    const result = parseContentReportForm({ ...other, contentUrl: url });
    assert.ok(result.ok && result.value.contentUrl === url, url);
  }
  // A link is kept only for "other" content; a known target needs none.
  const carWithUrl = parseContentReportForm({ ...valid, contentUrl: "https://evil.com/x" });
  assert.ok(carWithUrl.ok && carWithUrl.value.contentUrl === null);

  assert.equal(isGomamboUrl("not a url"), false);
});

test("(8) the report number is the first 8 hex digits", () => {
  assert.equal(reportReference("3f2a9c1e-0000-4000-8000-000000000000"), "3F2A9C1E");
});

test("(9) the in-app suffix names the ground and the appeal address", () => {
  const suffix = moderationBodySuffix("listing_rules");
  assert.ok(suffix.includes("§ 5 Regulaminu"));
  assert.ok(suffix.includes("kontakt@gomambo.pl"));
  assert.equal(withPeriod(" Brak dokumentu "), "Brak dokumentu.");
  assert.equal(withPeriod("Brak dokumentu!"), "Brak dokumentu!");
});

// The same cases are asserted against public.report_email_key in the dry
// run of 0054 (dsa-reporting T10): the two must agree.
test("(10) one key per mailbox: case, +tags and Gmail dots do not make a new one", () => {
  assert.equal(reportEmailKey("Jan.Kowalski+spam@GoogleMail.com"), "jankowalski@gmail.com");
  assert.equal(reportEmailKey("j.a.n.kowalski@gmail.com"), "jankowalski@gmail.com");
  assert.equal(reportEmailKey("  JAN@Example.PL "), "jan@example.pl");
  assert.equal(reportEmailKey("\tJan@Example.PL\r\n"), "jan@example.pl");
  // Dots matter outside Gmail; the +tag goes everywhere.
  assert.equal(reportEmailKey("jan.kowalski+1@example.com"), "jan.kowalski@example.com");
  assert.equal(reportEmailKey("jan.kowalski+2@example.com"), reportEmailKey("Jan.Kowalski@example.com"));
  // A local part that starts with "+" is kept whole.
  assert.equal(reportEmailKey("+abc@example.com"), "+abc@example.com");
  assert.equal(reportEmailKey(""), null);
  assert.equal(reportEmailKey(null), null);
  assert.equal(reportEmailKey("bez-malpy"), "bez-malpy");
});

test("(11) the receipt caps: overall per hour, then per mailbox per day", () => {
  assert.equal(RECEIPTS_PER_HOUR, 30);
  assert.equal(RECEIPTS_PER_MAILBOX_PER_DAY, 5);
  assert.equal(receiptGate({ sentLastHour: 0, sentToMailboxToday: 0 }), "send");
  assert.equal(receiptGate({ sentLastHour: 29, sentToMailboxToday: 4 }), "send");
  assert.equal(receiptGate({ sentLastHour: 30, sentToMailboxToday: 0 }), "hourly_cap");
  assert.equal(receiptGate({ sentLastHour: 0, sentToMailboxToday: 5 }), "mailbox_cap");
  assert.equal(receiptGate({ sentLastHour: 31, sentToMailboxToday: 9 }), "hourly_cap");
});

test("(12) a repeat of \"other\" content: the same link, or without one the same description", () => {
  const earlier = { target_url: "https://www.gomambo.pl/auta/x", explanation: "Opis pierwszy, dość długi." };
  assert.equal(isSameOtherReport(earlier, { contentUrl: "https://www.gomambo.pl/auta/x", explanation: "Inny opis." }), true);
  assert.equal(isSameOtherReport(earlier, { contentUrl: "https://www.gomambo.pl/auta/y", explanation: earlier.explanation }), false);
  const noLink = { target_url: null, explanation: "Opis bez linku, dość długi." };
  assert.equal(isSameOtherReport(noLink, { contentUrl: null, explanation: " Opis bez linku, dość długi. " }), true);
  assert.equal(isSameOtherReport(noLink, { contentUrl: null, explanation: "Zupełnie inna treść zgłoszenia." }), false);
  assert.equal(isSameOtherReport(earlier, { contentUrl: null, explanation: earlier.explanation }), false);
});
