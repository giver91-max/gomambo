import type { Quad } from "./types";
import { cornerJitter } from "./geometry";

/**
 * When the live camera may take the photo by itself. Normally as soon as the
 * card is in the frame, sharp and steady. Two situations start disarmed:
 *
 * - "retake": the photo just taken was not good enough, and the same picture
 *   again at once would not help. The camera waits for a change: the card out
 *   of view for two passes, the person adjusting (card found but not ready
 *   for two passes after it was ready), or the corners more than 10 % of the
 *   frame's width away from where they were in the rejected shot.
 * - "back": the back of the licence, right after the front. The front still
 *   lies face up and must not be photographed again by itself. Only the card
 *   leaving the view re-arms (the hand turning it over covers it); moving the
 *   phone over the same front must not, so the retake rules do not apply.
 *
 * Either way a card is only "gone" after it has been seen: the first frames of
 * a camera that is still starting are often black.
 *
 * Until re-armed the shutter works as always, and the hint says to use it.
 */
export type Disarm = "retake" | "back" | null;

export type ArmState = {
  disarm: Disarm;
  /** Corners in the rejected shot (retake only), in the same px as the passes. */
  ref: Quad | null;
  seen: boolean;
  readySeen: boolean;
  misses: number;
  off: number;
};

export const ARM = {
  /** Passes without the card that re-arm a retake. */
  retakeMisses: 2,
  /** The same for the back: a little longer, so a one-off miss on the front lying there does not count. */
  backMisses: 3,
  /** Passes with the card found but not ready, after it was ready, that re-arm a retake. */
  offPasses: 2,
  /** Corner shift, as a share of the frame's width, that re-arms a retake. */
  moved: 0.1,
} as const;

export function armStart(disarm: Disarm, ref: Quad | null = null): ArmState {
  return { disarm, ref: disarm === "retake" ? ref : null, seen: false, readySeen: false, misses: 0, off: 0 };
}

export function isArmed(s: ArmState): boolean {
  return s.disarm === null;
}

/** One pass of the live analysis: `quad` is the card found (null: none), `frameWidth` the guide frame's width, both in the same px. */
export function armStep(s: ArmState, pass: { quad: Quad | null; ready: boolean; frameWidth: number }): ArmState {
  if (s.disarm === null) return s;
  const rearmed: ArmState = { ...s, disarm: null, ref: null, misses: 0, off: 0 };
  if (!pass.quad) {
    if (!s.seen) return s;
    const misses = s.misses + 1;
    return misses >= (s.disarm === "back" ? ARM.backMisses : ARM.retakeMisses) ? rearmed : { ...s, misses };
  }
  const next: ArmState = { ...s, seen: true, misses: 0 };
  if (s.disarm === "back") return next;
  if (s.ref && cornerJitter(s.ref, pass.quad) > ARM.moved * pass.frameWidth) return rearmed;
  if (pass.ready) return { ...next, readySeen: true, off: 0 };
  if (!s.readySeen) return next;
  const off = s.off + 1;
  return off >= ARM.offPasses ? rearmed : { ...next, off };
}
