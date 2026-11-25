/**
 * When the live camera may take the photo by itself (lib/card/auto-capture.ts).
 * Two production failures this guards against:
 * - after "Zrób ponownie" the photo never took itself again while the card
 *   stayed in view (the hint said "Nie ruszaj telefonem…" forever);
 * - on the back step, opened automatically right after the front, the front
 *   still lying face up was photographed again as the back.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Quad } from "../../src/lib/card/types";
import { rectQuad, scaleQuad } from "../../src/lib/card/geometry";
import { ARM, armStart, armStep, isArmed, type ArmState } from "../../src/lib/card/auto-capture";

const FRAME = 600; // guide frame width, px
const card: Quad = rectQuad({ x: 100, y: 100, width: 560, height: 353 });
const shift = (q: Quad, dx: number, dy = 0): Quad => scaleQuad(q, 1, dx, dy);

type Pass = { quad: Quad | null; ready: boolean };
function run(s: ArmState, passes: Pass[]): ArmState {
  for (const p of passes) s = armStep(s, { ...p, frameWidth: FRAME });
  return s;
}
const repeat = (p: Pass, n: number): Pass[] => Array.from({ length: n }, () => p);
const ready: Pass = { quad: card, ready: true };
const none: Pass = { quad: null, ready: false };

test("a normal start is armed and stays armed", () => {
  const s = run(armStart(null), [none, ready, { quad: card, ready: false }, none]);
  assert.ok(isArmed(s));
});

test("back: the front lying still in view is never shot again by itself", () => {
  // Ready and steady for a long time; the phone moved about over the same card; adjusting distance.
  let s = run(armStart("back"), repeat(ready, 50));
  assert.ok(!isArmed(s));
  s = run(s, [{ quad: shift(card, 200), ready: true }, { quad: shift(card, -150, 60), ready: false }, { quad: card, ready: false }]);
  assert.ok(!isArmed(s), "moving the phone over the same front must not re-arm");
  s = run(s, repeat({ quad: card, ready: false }, 10));
  assert.ok(!isArmed(s), "adjusting must not re-arm");
  // A one-off miss (or two) on the card lying there is not a turn.
  s = run(s, [none, none, ready]);
  assert.ok(!isArmed(s));
});

test("back: the card covered while it is turned over re-arms", () => {
  let s = run(armStart("back"), repeat(ready, 5));
  s = run(s, repeat(none, ARM.backMisses - 1));
  assert.ok(!isArmed(s));
  s = run(s, [none]);
  assert.ok(isArmed(s));
});

test("back: black frames of a camera that is still starting are not a turned card", () => {
  let s = run(armStart("back"), repeat(none, 10));
  assert.ok(!isArmed(s), "nothing seen yet");
  s = run(s, repeat(ready, 5));
  assert.ok(!isArmed(s));
});

test("retake: the card left where the rejected shot was stays disarmed; the shutter is the way", () => {
  const s = run(armStart("retake", card), repeat(ready, 40));
  assert.ok(!isArmed(s));
});

test("retake: re-arms when the corners move more than 10 % of the frame from the rejected shot", () => {
  const small = run(armStart("retake", card), [ready, { quad: shift(card, 0.08 * FRAME), ready: true }]);
  assert.ok(!isArmed(small), "8 % is the same picture");
  const big = run(armStart("retake", card), [ready, { quad: shift(card, 0.12 * FRAME), ready: true }]);
  assert.ok(isArmed(big));
});

test("retake: re-arms when the person adjusts (not ready for two passes after ready) or the card leaves", () => {
  const one = run(armStart("retake", card), [ready, { quad: card, ready: false }, ready]);
  assert.ok(!isArmed(one), "a single soft pass is jitter");
  const two = run(armStart("retake", card), [ready, ...repeat({ quad: card, ready: false }, ARM.offPasses)]);
  assert.ok(isArmed(two));
  // Not ready from the start (camera still focusing) is not an adjustment.
  const focusing = run(armStart("retake", card), repeat({ quad: card, ready: false }, 6));
  assert.ok(!isArmed(focusing));
  const gone = run(armStart("retake", card), [ready, ...repeat(none, ARM.retakeMisses)]);
  assert.ok(isArmed(gone));
  // Without the rejected shot's corners (a manual shot with no card found) the other rules still work.
  const noRef = run(armStart("retake", null), [ready, ...repeat(none, ARM.retakeMisses)]);
  assert.ok(isArmed(noRef));
});

test("arming is cheap and does not mutate the previous state", () => {
  const s0 = armStart("retake", card);
  const s1 = armStep(s0, { quad: card, ready: true, frameWidth: FRAME });
  assert.equal(s0.readySeen, false);
  assert.equal(s1.readySeen, true);
  const t0 = performance.now();
  let s = armStart("back");
  for (let i = 0; i < 100000; i++) s = armStep(s, { quad: i % 7 ? card : null, ready: i % 3 === 0, frameWidth: FRAME });
  assert.ok(performance.now() - t0 < 200);
});
