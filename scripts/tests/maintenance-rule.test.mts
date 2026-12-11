/**
 * The maintenance gate's rule (src/lib/maintenance-rule.ts): who may start a
 * rental or its first payment while site_settings.maintenance_mode is on, and
 * which bookings count as already paid. Must match
 * public.maintenance_allows_caller() (an admin through public.is_admin(), so
 * with the two-step code when the account has it on) and
 * public.enforce_booking_maintenance_gate() in migration 0054 — checked
 * against the file once it is there.
 *
 * Also read from the source: every action that starts a rental or opens a
 * payment asks the gate before its first write or Stripe call.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAINTENANCE_ADMIN_NEEDS_CODE,
  MAINTENANCE_BOOKING_BLOCKED,
  MAINTENANCE_CHECK_FAILED,
  maintenanceAllows,
  rentalAlreadyPaid,
} from "../../src/lib/maintenance-rule";

test("maintenance off: everyone may book", () => {
  for (const adminPassedMfa of [true, false]) {
    assert.equal(maintenanceAllows(false, null, adminPassedMfa), true);
    assert.equal(maintenanceAllows(false, { role: "owner", maintenance_bypass: false }, adminPassedMfa), true);
    assert.equal(maintenanceAllows(false, { role: "admin", maintenance_bypass: false }, adminPassedMfa), true);
  }
});

test("maintenance on: only an admin or maintenance_bypass", () => {
  assert.equal(maintenanceAllows(true, null, false), false);
  assert.equal(maintenanceAllows(true, { role: "owner", maintenance_bypass: false }, false), false);
  assert.equal(maintenanceAllows(true, { role: null, maintenance_bypass: null }, false), false);
  assert.equal(maintenanceAllows(true, { role: "admin", maintenance_bypass: false }, true), true);
  assert.equal(maintenanceAllows(true, { role: "owner", maintenance_bypass: true }, false), true);
});

test("maintenance on: an admin without the two-step code does not pass, as in is_admin()", () => {
  assert.equal(maintenanceAllows(true, { role: "admin", maintenance_bypass: false }, false), false);
  assert.equal(maintenanceAllows(true, { role: "admin", maintenance_bypass: null }, false), false);
  // The bypass belongs to the account and needs no code.
  assert.equal(maintenanceAllows(true, { role: "admin", maintenance_bypass: true }, false), true);
  // A passed code makes no one else an admin.
  assert.equal(maintenanceAllows(true, { role: "owner", maintenance_bypass: false }, true), false);
  assert.equal(maintenanceAllows(true, null, true), false);
});

test("rentalAlreadyPaid: only statuses reached through a payment", () => {
  for (const s of ["paid", "partially_refunded", "refunded"]) {
    assert.equal(rentalAlreadyPaid(s), true, s);
  }
  for (const s of ["unpaid", "failed", "", null, undefined, "something_new"]) {
    assert.equal(rentalAlreadyPaid(s), false, String(s));
  }
});

test("messages are gender-neutral Polish", () => {
  for (const m of [MAINTENANCE_BOOKING_BLOCKED, MAINTENANCE_CHECK_FAILED, MAINTENANCE_ADMIN_NEEDS_CODE]) {
    assert.ok(m.length > 0);
    assert.doesNotMatch(m, /łeś|łaś/);
  }
});

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The actions behind the gate: everything that starts a rental, a payment of
 * new rental days, or a payment that settles one. maintenanceBlocksBooking
 * where money starts to move for a trip; maintenanceBlocksSettlement where it
 * settles a rental that may already be paid (deposit, extra charges).
 */
const PAYMENT_ACTIONS = "src/app/dashboard/rentals/payment-actions.ts";
const GATED_ACTIONS: { file: string; fn: string; gate: "maintenanceBlocksBooking" | "maintenanceBlocksSettlement" }[] = [
  { file: "src/app/auta/[id]/inquiry-actions.ts", fn: "sendInquiry", gate: "maintenanceBlocksBooking" },
  { file: "src/app/dashboard/bookings/actions.ts", fn: "requestExtraCharge", gate: "maintenanceBlocksSettlement" },
  { file: PAYMENT_ACTIONS, fn: "createBookingCheckoutSession", gate: "maintenanceBlocksBooking" },
  { file: PAYMENT_ACTIONS, fn: "declareBankTransfer", gate: "maintenanceBlocksBooking" },
  { file: PAYMENT_ACTIONS, fn: "requestBookingExtension", gate: "maintenanceBlocksBooking" },
  { file: PAYMENT_ACTIONS, fn: "payDeposit", gate: "maintenanceBlocksSettlement" },
  { file: PAYMENT_ACTIONS, fn: "declareExtraChargeBankTransfer", gate: "maintenanceBlocksSettlement" },
  { file: PAYMENT_ACTIONS, fn: "payExtraCharge", gate: "maintenanceBlocksSettlement" },
];

/** What a gated action must not reach before asking the gate. */
const FIRST_EFFECTS = [
  ".insert(",
  ".update(",
  ".upsert(",
  "getOrCreateConversation(",
  "createRentalCheckoutSession(",
  "createDepositPaymentSession(",
  "createExtraChargeCheckoutSession(",
];

/** The body of a top-level `export async function`, up to its closing brace at column 0. */
function functionBody(source: string, fn: string): string {
  const start = source.indexOf(`export async function ${fn}(`);
  assert.notEqual(start, -1, `${fn} not found`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `end of ${fn} not found`);
  return source.slice(start, end);
}

for (const { file, fn, gate } of GATED_ACTIONS) {
  test(`${fn} asks ${gate} after getUser() and before its first write`, () => {
    const source = readFileSync(join(ROOT, file), "utf8");
    assert.match(
      source,
      new RegExp(`import\\s*\\{[^}]*\\b${gate}\\b[^}]*\\}\\s*from\\s*"@/lib/maintenance"`),
      `${file} must import ${gate} from @/lib/maintenance`
    );
    const body = functionBody(source, fn);
    const gateAt = body.indexOf(`await ${gate}(supabase, user.id`);
    assert.notEqual(gateAt, -1, `${fn} must call ${gate}(supabase, user.id…)`);
    assert.ok(body.indexOf("auth.getUser()") < gateAt, `${fn}: the gate needs the user first`);
    for (const effect of FIRST_EFFECTS) {
      const at = body.indexOf(effect);
      assert.ok(at === -1 || gateAt < at, `${fn}: ${effect} comes before the gate`);
    }
  });
}

test("every renter payment action is on the gated list, each with one gate", () => {
  const source = readFileSync(join(ROOT, PAYMENT_ACTIONS), "utf8");
  const exported = [...source.matchAll(/export\s+async\s+function\s+(\w+)/g)].map((m) => m[1]).sort();
  const gated = GATED_ACTIONS.filter((a) => a.file === PAYMENT_ACTIONS)
    .map((a) => a.fn)
    .sort();
  assert.deepEqual(exported, gated, "a new payment action needs its maintenance gate (and a line in GATED_ACTIONS)");
  assert.equal(source.match(/await maintenanceBlocks(Booking|Settlement)\(supabase, user\.id/g)?.length, 6);
});

test("migration 0054 raises the same text and lets an admin through is_admin() only", (t) => {
  const dir = join(ROOT, "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.startsWith("0054_") && name.endsWith(".sql"));
  if (!file) {
    t.skip("0054 is not written yet");
    return;
  }
  const sql = readFileSync(join(dir, file), "utf8");
  // sendInquiry shows the trigger's message as it is.
  assert.ok(sql.includes(MAINTENANCE_BOOKING_BLOCKED), "the trigger's message differs from MAINTENANCE_BOOKING_BLOCKED");

  const start = sql.indexOf("create or replace function public.maintenance_allows_caller()");
  assert.notEqual(start, -1, "maintenance_allows_caller() not found in 0054");
  const end = sql.indexOf("$$;", sql.indexOf("$$", start) + 2);
  const fnSql = sql.slice(start, end);
  assert.match(fnSql, /public\.is_admin\(\)/, "maintenance_allows_caller() must ask public.is_admin()");
  assert.doesNotMatch(fnSql, /role\s*=\s*'admin'/, "maintenance_allows_caller() must not read the role itself");
  assert.match(fnSql, /maintenance_bypass/);
});
