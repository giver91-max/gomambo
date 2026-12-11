/**
 * Which selfies the retention job deletes (privacy policy §6): identity
 * selfies 30 days after the decision, pre-pickup selfies 30 days after the
 * host's confirmation or after the planned end of the rental.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bookingSelfieDue,
  identitySelfieDue,
  retentionCutoff,
} from "../../src/lib/selfie-retention";

const now = new Date("2026-12-11T07:00:00Z");
const cutoff = retentionCutoff(now, 30);
const SELFIE = "user/selfie.jpg";

test("the cutoff is 30 days before now", () => {
  assert.equal(cutoff.toISOString(), "2026-11-11T07:00:00.000Z");
});

test("identity selfies: due 30 days after an approval or a rejection", () => {
  const row = (status: string, decided_at: string | null, selfie_path: string | null = SELFIE) => ({
    status,
    decided_at,
    selfie_path,
  });
  assert.equal(identitySelfieDue(row("approved", "2026-11-10T12:00:00Z"), cutoff), true);
  assert.equal(identitySelfieDue(row("approved", "2026-11-12T12:00:00Z"), cutoff), false);
  assert.equal(identitySelfieDue(row("rejected", "2026-11-01T12:00:00Z"), cutoff), true);
  assert.equal(identitySelfieDue(row("pending", null), cutoff), false);
  assert.equal(identitySelfieDue(row("withdrawn", "2026-11-01T12:00:00Z"), cutoff), false);
  assert.equal(identitySelfieDue(row("approved", "2026-11-01T12:00:00Z", null), cutoff), false);
  assert.equal(identitySelfieDue(row("approved", null), cutoff), false);
});

test("pre-pickup selfies: due after the confirmation or after the rental ended", () => {
  const row = (
    status: string,
    decided_at: string | null,
    end_date: string | null,
    selfie_path: string | null = SELFIE
  ) => ({ status, decided_at, end_date, selfie_path });
  assert.equal(bookingSelfieDue(row("approved", "2026-11-01T12:00:00Z", "2026-11-05"), cutoff), true);
  assert.equal(bookingSelfieDue(row("approved", "2026-12-01T12:00:00Z", "2026-12-20"), cutoff), false);
  assert.equal(bookingSelfieDue(row("pending_owner", null, "2026-11-10"), cutoff), true);
  // A rental ending on the cutoff date is not due yet.
  assert.equal(bookingSelfieDue(row("pending_owner", null, "2026-11-11"), cutoff), false);
  assert.equal(bookingSelfieDue(row("escalated", null, "2026-10-01"), cutoff), true);
  assert.equal(bookingSelfieDue(row("approved", "2026-11-01T12:00:00Z", "2026-11-05", null), cutoff), false);
});
