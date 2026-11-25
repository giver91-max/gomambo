/**
 * Card detection on synthetic photos (scripts/tests/synthetic.mts): the live
 * guide-frame mode and the whole-photo mode, including the production case
 * of 2026-11-25 — a portrait photo of a wooden table with a small licence in
 * it — and the traps found in review: the portrait photo or the category
 * table inside the card winning over the card, sides snapping to plank
 * seams, plain card-shaped objects, a sheet of paper under the card, a card
 * held too close or too far from the live camera, a busy desk, and a card
 * running off the edge of the photo.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { grayFromRgba, median, quadError, renderScene, rng } from "./synthetic.mts";
import type { Background, CardStyle } from "./synthetic.mts";
import type { Pt } from "../../src/lib/card/types";
import { detectCard } from "../../src/lib/card/detect";
import { CARD_ASPECT, FRAME_GATE, LIVE_MIN_FILL, liveFit, quadArea, quadBounds } from "../../src/lib/card/geometry";

/** Corner error as a share of the card's long side. */
function rel(err: number, long: number): number {
  return err / long;
}

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

// The live camera: the guide frame plus 25 % padding, at most 480 px.
const F = 320;
const GW = 480;
const GH = Math.round(480 / CARD_ASPECT);
const FRAME = { x: (GW - F) / 2, y: (GH - F / CARD_ASPECT) / 2, width: F, height: F / CARD_ASPECT };

test("guided: card filling 40–95 % of the frame, ±15°, tilt, every background", () => {
  const bgs: Background[] = ["wood", "harshWood", "gradient", "white", "dark", "skin", "clutter"];
  const errs: number[] = [];
  const times: number[] = [];
  let misses = 0;
  let wrong = 0;
  let missesNoClutter = 0;
  const N = 84;
  for (let s = 1; s <= N; s++) {
    const r = rng(s * 131 + 9);
    const area = 0.4 + r() * 0.55;
    const long = F * Math.sqrt(area);
    const rot = (r() - 0.5) * 30;
    const tilt = r() * 15;
    const bg = bgs[s % bgs.length];
    const cx = GW / 2 + (r() - 0.5) * 0.1 * F;
    const cy = GH / 2 + (r() - 0.5) * 0.1 * (F / CARD_ASPECT);
    const style: CardStyle = r() < 0.5 ? "front" : "back";
    const sc = renderScene({ width: GW, height: GH, seed: 1000 + s, bg, card: { cx, cy, long, rot, tilt, style } });
    const g = grayFromRgba(sc.rgba);
    const t0 = performance.now();
    const d = detectCard(g, { mode: "guided", frame: FRAME, refine: true });
    times.push(performance.now() - t0);
    if (!d) {
      misses++;
      if (bg !== "clutter") missesNoClutter++;
      continue;
    }
    const e = rel(quadError(d.quad, sc.quad!, true), long);
    errs.push(e);
    if (e > 0.15) wrong++;
  }
  assert.equal(wrong, 0, "a detection on the wrong object");
  assert.ok(misses <= Math.ceil(0.06 * N), `misses ${misses}/${N}`);
  assert.ok(missesNoClutter <= 1, `misses on plain backgrounds ${missesNoClutter}`);
  assert.ok(median(errs) < 0.006, `median corner error ${(median(errs) * 100).toFixed(2)} % of the card`);
  assert.ok(percentile(errs, 0.95) < 0.035, `p95 corner error ${(percentile(errs, 0.95) * 100).toFixed(2)} %`);
  // Live budget: one pass on a 480-px frame. Phones are 5–10× slower than a dev machine.
  assert.ok(median(times) < 25, `guided median ${median(times).toFixed(1)} ms`);
});

test("guided: a card held too close (1.3–2× the frame) is still found and called big; too far (0.22–0.44×) small", () => {
  // The live region is the frame plus 25 % padding (2/3 of it), as in
  // DocumentPhotoCapture's analyse(). Too close used to find nothing at all
  // above 1.3×, so the camera said "Ustaw przód w ramce" and then pointed to
  // the shutter — at a distance where the lens cannot focus.
  const bgs: Background[] = ["wood", "harshWood", "gradient", "white", "dark", "skin", "clutter"];
  for (const ratio of [1.3, 1.5, 1.8, 2.0, 0.22, 0.28, 0.36, 0.4, 0.44]) {
    let found = 0;
    let wrong = 0;
    let fits = 0;
    for (let s = 0; s < 14; s++) {
      const r = rng(s * 53 + Math.round(ratio * 100));
      const long = F * Math.sqrt(ratio);
      const sc = renderScene({
        width: GW,
        height: GH,
        seed: 3000 + s,
        bg: bgs[s % 7],
        card: { cx: GW / 2, cy: GH / 2, long, rot: (r() - 0.5) * (ratio > 1.4 ? 4 : 10), tilt: r() * 6, style: s % 2 ? "back" : "front" },
      });
      const b = quadBounds(sc.quad!);
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= GW && b.y + b.height <= GH, "the card must lie in the region");
      const g = grayFromRgba(sc.rgba);
      const d = detectCard(g, { mode: "guided", frame: FRAME, refine: true });
      if (!d) continue;
      found++;
      if (rel(quadError(d.quad, sc.quad!, true), long) > 0.15) wrong++;
      if (liveFit(d.quad, FRAME, g.width, g.height) === (ratio > 1 ? "big" : "small")) fits++;
    }
    assert.equal(wrong, 0, `${ratio}×: a detection on the wrong object`);
    assert.ok(found >= 12, `${ratio}×: found ${found}/14`);
    assert.equal(fits, found, `${ratio}×: ${found - fits} detections not called ${ratio > 1 ? "big" : "small"}`);
  }
  // The boundaries themselves.
  const q = (k: number) => {
    const w = FRAME.width * Math.sqrt(k);
    const h = w / CARD_ASPECT;
    return [
      { x: GW / 2 - w / 2, y: GH / 2 - h / 2 },
      { x: GW / 2 + w / 2, y: GH / 2 - h / 2 },
      { x: GW / 2 + w / 2, y: GH / 2 + h / 2 },
      { x: GW / 2 - w / 2, y: GH / 2 + h / 2 },
    ] as [Pt, Pt, Pt, Pt];
  };
  assert.equal(liveFit(q(0.7), FRAME, GW, GH), "ok");
  assert.equal(liveFit(q(1.1), FRAME, GW, GH), "ok");
  assert.equal(liveFit(q(1.15), FRAME, GW, GH), "big");
  assert.equal(liveFit(q(0.43), FRAME, GW, GH), "small");
  // Under 60 % of the frame's area the card is still too far for the size
  // gate after the shot (70 % of the frame's width = 49 % of its area, with margin).
  assert.equal(liveFit(q(0.55), FRAME, GW, GH), "small");
  assert.equal(liveFit(q(0.62), FRAME, GW, GH), "ok");
  // A card the live view calls fitting is at least 5 % over the size gate.
  assert.ok(Math.sqrt(LIVE_MIN_FILL) >= FRAME_GATE * 1.05);
  assert.ok(Math.abs(quadArea(q(0.7)) / (FRAME.width * FRAME.height) - 0.7) < 1e-9);
  // Touching the edge of the analysed region is "big" whatever the area.
  const edge = q(0.8).map((p) => ({ x: p.x - (GW / 2 - FRAME.width * 0.45) + 1, y: p.y })) as [Pt, Pt, Pt, Pt];
  assert.equal(liveFit(edge, FRAME, GW, GH), "big");
});

test("guided: a plain card-shaped rectangle (wallet, phone case) is not a card", () => {
  const bgs: Background[] = ["wood", "harshWood", "gradient", "white", "dark", "skin", "clutter"];
  for (let s = 1; s <= 14; s++) {
    const r = rng(s * 7 + 1);
    const long = F * (0.7 + r() * 0.25);
    const sc = renderScene({
      width: GW,
      height: GH,
      seed: 2000 + s,
      bg: bgs[s % bgs.length],
      card: null,
      beside: [{ cx: GW / 2, cy: GH / 2, long, rot: (r() - 0.5) * 20, aspect: 1.5, color: [28, 28, 32] }],
    });
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "guided", frame: FRAME, refine: true });
    assert.equal(d, null, `plain rectangle detected on ${bgs[s % bgs.length]}`);
  }
});

/** A portrait phone photo of a table with the licence somewhere on it (the 2026-11-25 case). */
function tableScene(s: number) {
  const r = rng(s * 977);
  const long = 150 + r() * 230;
  const upright = r() < 0.3;
  const rot = (upright ? 90 : 0) + (r() - 0.5) * 30;
  const tilt = r() * 20;
  const bg: Background = r() < 0.5 ? "wood" : "harshWood";
  const grainDeg = r() < 0.5 ? 90 : 0;
  const style: CardStyle = r() < 0.5 ? "front" : "back";
  const m = long * 0.6 + 10;
  const cx = m + r() * (600 - 2 * m);
  const cy = m + r() * (800 - 2 * m);
  return { long, sc: renderScene({ width: 600, height: 800, seed: s, bg, grainDeg, card: { cx, cy, long, rot, tilt, style } }) };
}

test("full: licence on a wooden table, portrait photo (production case), front and back", () => {
  const errs: number[] = [];
  const times: number[] = [];
  let wrong = 0;
  let misses = 0;
  const N = 60;
  for (let s = 1; s <= N; s++) {
    const { long, sc } = tableScene(s);
    const g = grayFromRgba(sc.rgba);
    const t0 = performance.now();
    const d = detectCard(g, { mode: "full", refine: true });
    times.push(performance.now() - t0);
    if (!d) {
      misses++;
      continue;
    }
    const e = rel(quadError(d.quad, sc.quad!, true), long);
    errs.push(e);
    if (e > 0.15) wrong++;
  }
  assert.equal(misses, 0, `misses ${misses}`);
  assert.equal(wrong, 0, "the photo, the category table or a plank picked instead of the card");
  assert.ok(percentile(errs, 0.95) < 0.04, `p95 corner error ${(percentile(errs, 0.95) * 100).toFixed(2)} %`);
  assert.ok(median(errs) < 0.006, `median ${(median(errs) * 100).toFixed(2)} %`);
  // One photo, ~800 px: once per picked file, behind "Przygotowuję zdjęcie…".
  assert.ok(median(times) < 120, `full median ${median(times).toFixed(0)} ms`);
});

test("full: regression — the portrait photo inside the card must not win (review repro)", () => {
  const sc = renderScene({
    width: 600,
    height: 800,
    seed: 483,
    bg: "wood",
    grainDeg: 90,
    card: { cx: 315, cy: 370, long: 270, rot: 0, tilt: 8 },
  });
  const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
  assert.ok(d, "card not found");
  assert.ok(quadError(d.quad, sc.quad!, true) < 4, `corner error ${quadError(d.quad, sc.quad!, true).toFixed(1)} px`);
});

test("full: the back (category table) and seams along the card's sides", () => {
  for (const [i, grainDeg] of [0, 90, 3, 87].entries()) {
    for (const style of ["front", "back"] as const) {
      // Long side along the planks, so a seam runs parallel to the card's edge.
      const sc = renderScene({
        width: 600,
        height: 800,
        seed: 60 + i,
        bg: "harshWood",
        grainDeg,
        card: { cx: 300, cy: 400 + 13 * i, long: 300, rot: grainDeg % 90 === 0 ? 0 : 3, tilt: 6, style },
      });
      const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
      assert.ok(d, `${style} on grain ${grainDeg}: not found`);
      const e = quadError(d.quad, sc.quad!, true);
      assert.ok(e < 0.03 * 300, `${style} on grain ${grainDeg}: corner error ${e.toFixed(1)} px`);
    }
  }
});

test("full: a small licence on a big portrait table (card ≈ 25 % of the width)", () => {
  for (const seed of [3, 4, 5]) {
    const sc = renderScene({
      width: 600,
      height: 800,
      seed,
      bg: "wood",
      grainDeg: 90,
      card: { cx: 200 + 40 * seed, cy: 300 + 60 * seed, long: 150, rot: 6 - 3 * seed, tilt: 10 },
    });
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
    assert.ok(d, `seed ${seed}: not found`);
    const e = quadError(d.quad, sc.quad!, true);
    assert.ok(e < 0.04 * 150, `seed ${seed}: corner error ${e.toFixed(1)} px`);
  }
});

test("full: a sheet of paper under the card is not taken for it", () => {
  for (const seed of [21, 22, 23]) {
    const sc = renderScene({
      width: 800,
      height: 600,
      seed,
      bg: "dark",
      under: [{ cx: 400, cy: 300, long: 560, rot: 2, aspect: Math.SQRT2 }],
      card: { cx: 400 + 10 * (seed - 22), cy: 300, long: 220, rot: -4 + seed - 21, tilt: 8 },
    });
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
    assert.ok(d, `seed ${seed}: not found`);
    const e = quadError(d.quad, sc.quad!, true);
    assert.ok(e < 0.03 * 220, `seed ${seed}: corner error ${e.toFixed(1)} px`);
  }
});

test("full: no card on a plain table → nothing (the editor then starts from a guess)", () => {
  for (const bg of ["wood", "harshWood", "gradient", "white", "dark"] as const) {
    for (const seed of [701, 702]) {
      const sc = renderScene({ width: 600, height: 800, seed, bg, grainDeg: seed % 2 ? 0 : 90, card: null });
      assert.equal(detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true }), null, `${bg} ${seed}`);
    }
  }
});

test("full: card upright in the photo, and the prior pulls towards the expected card", () => {
  const sc = renderScene({
    width: 600,
    height: 800,
    seed: 77,
    bg: "wood",
    card: { cx: 300, cy: 420, long: 330, rot: 93, tilt: 5 },
    beside: [{ cx: 300, cy: 120, long: 200, rot: 0, card: true, style: "back" }],
  });
  const prior = sc.quad!;
  const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", prior, refine: true });
  assert.ok(d);
  assert.ok(quadError(d.quad, sc.quad!, true) < 0.02 * 330);
});

test("full: a licence on a busy desk (clutter), with no prior — the file and native-camera path", () => {
  // Centred, fully visible, ±15°, 10° tilt, 150–450 px long in a 600×800
  // photo. Before the part-of-a-card check, the photo or a block of the
  // category table won in 3 of these 60 (and the reviewer's own run had 5).
  let wrong = 0;
  let misses = 0;
  const times: number[] = [];
  for (let s = 1; s <= 60; s++) {
    const r = rng(s * 311 + 7);
    const long = 150 + r() * 300;
    const sc = renderScene({
      width: 600,
      height: 800,
      seed: 9000 + s,
      bg: "clutter",
      card: { cx: 300, cy: 400, long, rot: (r() - 0.5) * 30, tilt: 10, style: s % 2 ? "front" : "back" },
    });
    const t0 = performance.now();
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
    times.push(performance.now() - t0);
    if (!d) {
      misses++;
      continue;
    }
    if (rel(quadError(d.quad, sc.quad!, true), long) > 0.15) wrong++;
  }
  // Nothing found is the safe failure: the editor asks for the corners.
  assert.ok(wrong <= 1, `wrong object ${wrong}/60`);
  assert.ok(misses <= 4, `misses ${misses}/60`);
  assert.ok(median(times) < 120, `full median ${median(times).toFixed(0)} ms`);
});

/** A licence running 30–45 % off one edge of a portrait photo. */
function cutScene(s: number) {
  const bgs: Background[] = ["wood", "harshWood", "dark", "white", "gradient", "skin", "clutter"];
  const r = rng(s * 71 + 5);
  const long = 200 + r() * 300;
  const outFrac = 0.3 + r() * 0.15;
  const side = Math.floor(r() * 4);
  const W = 600;
  const H = 800;
  const h = long / CARD_ASPECT;
  let cx = 150 + r() * 300;
  let cy = 200 + r() * 400;
  if (side === 0) cx = W - long * (0.5 - outFrac);
  if (side === 1) cx = long * (0.5 - outFrac);
  if (side === 2) cy = H - h * (0.5 - outFrac);
  if (side === 3) cy = h * (0.5 - outFrac);
  const style: CardStyle = s % 2 ? "front" : "back";
  const bg = bgs[s % bgs.length];
  return {
    bg,
    sc: renderScene({ width: W, height: H, seed: 7000 + s, bg, card: { cx, cy, long, rot: (r() - 0.5) * 30, tilt: r() * 10, style } }),
  };
}

test("full: a card running off the photo is not found — not its photo or table block instead", () => {
  // The visible part of the card is not a card-shaped quad, but the photo
  // (with the strips of card around it) or a block of the category table
  // is: without the check it was returned in 17 of these 70, the editor
  // zoomed onto it and one tap on "Dalej" uploaded just the block.
  let blocks = 0;
  const seen: string[] = [];
  for (let s = 1; s <= 70; s++) {
    const { bg, sc } = cutScene(s);
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
    if (!d) continue;
    // Anything found is inside the card and smaller than it.
    blocks++;
    seen.push(`${s} ${bg} ${(quadArea(d.quad) / quadArea(sc.quad!)).toFixed(2)}`);
  }
  assert.ok(blocks <= 2, `a part of the card returned in ${blocks}/70: ${seen.join(", ")}`);
});

test("full: a block inside a fully visible card grows to the card when the card itself lost the vote", () => {
  // Every licence fully in the photo is still found whole: the check never
  // turns a correct detection into nothing (the production-case test above
  // covers the wooden table; this one every background).
  const bgs: Background[] = ["wood", "harshWood", "gradient", "white", "dark", "skin"];
  let lost = 0;
  for (let s = 1; s <= 48; s++) {
    const r = rng(s * 4447 + 11);
    const long = 140 + r() * 320;
    const m = long * 0.6 + 10;
    const sc = renderScene({
      width: 600,
      height: 800,
      seed: 20000 + s,
      bg: bgs[s % bgs.length],
      grainDeg: r() < 0.5 ? 0 : 90,
      card: {
        cx: m + r() * (600 - 2 * m),
        cy: m + r() * (800 - 2 * m),
        long,
        rot: (r() < 0.25 ? 90 : 0) + (r() - 0.5) * 30,
        tilt: r() * 15,
        style: r() < 0.5 ? "front" : "back",
      },
    });
    const d = detectCard(grayFromRgba(sc.rgba), { mode: "full", refine: true });
    if (!d || rel(quadError(d.quad, sc.quad!, true), long) > 0.15) lost++;
  }
  assert.equal(lost, 0, `cards not found whole: ${lost}/48`);
});
