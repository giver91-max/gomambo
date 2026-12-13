/**
 * src/types/database.ts is written by hand, so nothing ties its unions to the
 * CHECK constraints in supabase/migrations. These checks do: a value the code
 * may write is one the database accepts, and a value the database may hold is
 * one the code knows about (a Record<…> over the union then covers it).
 *
 * Read from the source, not run against a database. The values for 0054 are
 * in database.ts before the migration file exists; until it does, a list from
 * an older migration only has to be contained in the union, and the lists
 * 0054 introduces are skipped.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = readFileSync(join(ROOT, "src/types/database.ts"), "utf8");
const MIGRATIONS_DIR = join(ROOT, "supabase/migrations");
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => /^\d{4}_.*\.sql$/.test(name))
  .sort();
const HAS_0054 = MIGRATIONS.some((name) => name.startsWith("0054_"));

function stripTsComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function stripSqlComments(text: string): string {
  return text.replace(/--.*$/gm, "");
}

/** The string literals of the type expression that starts at `start`, up to its `;`. */
function literalsFrom(text: string, start: number): string[] {
  const end = text.indexOf(";", start);
  assert.ok(end > start, "unterminated type in database.ts");
  return [...text.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const TS = stripTsComments(TYPES);

/** `export type Name = "a" | "b";` */
function tsUnion(name: string): string[] {
  const match = new RegExp(`export type ${name}\\s*=`).exec(TS);
  assert.ok(match, `type ${name} not found in database.ts`);
  return literalsFrom(TS, match.index + match[0].length);
}

/** A field typed inline inside `export type Name = { … field: "a" | "b"; … }`. */
function tsField(typeName: string, field: string): string[] {
  const head = new RegExp(`export type ${typeName}\\s*=\\s*\\{`).exec(TS);
  assert.ok(head, `type ${typeName} not found in database.ts`);
  const body = TS.slice(head.index, TS.indexOf("\n};", head.index));
  const fieldMatch = new RegExp(`\\n\\s*${field}:`).exec(body);
  assert.ok(fieldMatch, `${typeName}.${field} not found in database.ts`);
  return literalsFrom(TS, head.index + fieldMatch.index + fieldMatch[0].length);
}

type SqlList = { migration: string; values: string[] };

/**
 * The quoted values of `<column> in (…)` after the LAST `anchor` in the
 * newest migration that has the anchor at all; null when none has it.
 */
function sqlList(anchor: RegExp, column: string): SqlList | null {
  for (const migration of [...MIGRATIONS].reverse()) {
    const sql = stripSqlComments(readFileSync(join(MIGRATIONS_DIR, migration), "utf8"));
    const global = new RegExp(anchor.source, anchor.flags.includes("g") ? anchor.flags : anchor.flags + "g");
    const hits = [...sql.matchAll(global)];
    if (hits.length === 0) continue;
    const from = hits[hits.length - 1].index!;
    const list = new RegExp(`\\b${column}\\s+in\\s*\\(([^)]*)\\)`, "i").exec(sql.slice(from));
    assert.ok(list, `${migration}: "${column} in (…)" not found after ${anchor}`);
    return { migration, values: [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) };
  }
  return null;
}

const sorted = (values: string[]) => [...new Set(values)].sort();

/** A CHECK that already exists before 0054 and that 0054 rewrites. */
function rewrittenBy0054(label: string, ts: string[], anchor: RegExp, column: string) {
  test(`${label}: database.ts matches the CHECK`, () => {
    const db = sqlList(anchor, column);
    assert.ok(db, `${label}: CHECK not found in any migration`);
    if (HAS_0054) {
      assert.deepEqual(sorted(ts), sorted(db.values), `${label}: database.ts and ${db.migration} differ`);
      return;
    }
    // Before 0054 is written: the union may be ahead of the database, never behind it.
    const missing = db.values.filter((value) => !ts.includes(value));
    assert.deepEqual(missing, [], `${label}: ${db.migration} allows values database.ts does not know`);
  });
}

/** A CHECK that 0054 introduces. */
function introducedBy0054(label: string, ts: string[], anchor: RegExp, column: string) {
  test(`${label}: database.ts matches the CHECK in 0054`, (t) => {
    if (!HAS_0054) {
      t.skip("0054 is not written yet");
      return;
    }
    const db = sqlList(anchor, column);
    assert.ok(db, `${label}: CHECK not found in any migration`);
    assert.deepEqual(sorted(ts), sorted(db.values), `${label}: database.ts and ${db.migration} differ`);
  });
}

rewrittenBy0054(
  "notifications.type",
  tsUnion("NotificationType"),
  /add constraint notifications_type_check/i,
  "type",
);
rewrittenBy0054(
  "admin_notifications.type",
  tsField("AdminNotification", "type"),
  /add constraint admin_notifications_type_check/i,
  "type",
);

introducedBy0054(
  "identity_verifications.status",
  tsUnion("IdentityVerificationStatus"),
  /add constraint identity_verifications_status_check/i,
  "status",
);
introducedBy0054(
  "car_private.rental_right_source",
  tsUnion("RentalRightSource"),
  /add constraint car_private_rental_right_source_check/i,
  "rental_right_source",
);
introducedBy0054(
  "identity_check_attempts.kind",
  tsUnion("IdentityCheckKind"),
  /create table (if not exists )?public\.identity_check_attempts\b/i,
  "kind",
);
introducedBy0054(
  "consent_events.kind",
  tsField("ConsentEvent", "kind"),
  /create table (if not exists )?public\.consent_events\b/i,
  "kind",
);
introducedBy0054(
  "consent_events.action",
  tsField("ConsentEvent", "action"),
  /create table (if not exists )?public\.consent_events\b/i,
  "action",
);
introducedBy0054(
  "consent_events.context",
  tsUnion("ConsentEventContext"),
  /create table (if not exists )?public\.consent_events\b/i,
  "context",
);
introducedBy0054(
  "content_reports.target_type",
  tsUnion("ContentReportTargetType"),
  /create table (if not exists )?public\.content_reports\b/i,
  "target_type",
);
introducedBy0054(
  "content_reports.status",
  tsUnion("ContentReportStatus"),
  /create table (if not exists )?public\.content_reports\b/i,
  "status",
);
introducedBy0054(
  "content_reports.decision",
  tsUnion("ContentReportDecision"),
  /create table (if not exists )?public\.content_reports\b/i,
  "decision",
);
introducedBy0054(
  "moderation_decisions.target_type",
  tsField("ModerationDecisionRow", "target_type"),
  /create table (if not exists )?public\.moderation_decisions\b/i,
  "target_type",
);
introducedBy0054(
  "moderation_decisions.automation",
  tsField("ModerationDecisionRow", "automation"),
  /create table (if not exists )?public\.moderation_decisions\b/i,
  "automation",
);

test("the 0054 additions are in database.ts", () => {
  // What the code of this batch writes; each must be in its union before the
  // code that writes it, so a Record<…> over the union lists it.
  assert.ok(tsUnion("NotificationType").includes("car_unpublished"));
  assert.ok(tsUnion("NotificationType").includes("review_hidden"));
  assert.ok(tsField("AdminNotification", "type").includes("content_reported"));
  assert.ok(tsUnion("IdentityVerificationStatus").includes("withdrawn"));
  for (const column of ["rental_right_confirmed_by", "rental_right_source"]) {
    assert.match(TS, new RegExp(`export type CarPrivate = \\{[^}]*\\b${column}:`), `CarPrivate.${column}`);
  }
  for (const column of ["decided_at", "selfie_purged_at", "biometric_consent_withdrawn_at"]) {
    assert.match(TS, new RegExp(`export type IdentityVerification = \\{[^}]*\\b${column}:`), `IdentityVerification.${column}`);
  }
  assert.match(TS, /export type IdentityVerificationHandoff = \{[^}]*\bbiometric_consent: boolean;/);
  for (const column of ["biometric_consent_at", "biometric_consent_version", "selfie_purged_at"]) {
    assert.match(TS, new RegExp(`export type BookingVerification = \\{[^}]*\\b${column}:`), `BookingVerification.${column}`);
  }
  for (const table of ["identity_check_attempts", "consent_events", "content_reports", "moderation_decisions"]) {
    assert.match(TS, new RegExp(`\\n\\s{6}${table}: \\{\\s*Row:`), `Tables.${table}`);
  }
  assert.match(TS, /Views: \{\s*profile_cards: \{\s*Row: ProfileCard;/);
  assert.match(TS, /referencedRelation: "profile_cards";/, "cars → profile_cards relationship");
  assert.match(TS, /Functions: \{\s*id_document_orphans: \{/);
  for (const fn of ["storage_usage", "storage_photo_orphans"]) {
    assert.match(TS, new RegExp(`\\n\\s{6}${fn}: \\{\\s*Args:`), `Functions.${fn}`);
  }
  for (const column of ["reporter_email_key", "receipt_skipped_at"]) {
    assert.match(TS, new RegExp(`export type ContentReport = \\{[^}]*\\b${column}:`), `ContentReport.${column}`);
  }
});
