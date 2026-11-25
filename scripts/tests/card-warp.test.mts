/**
 * Homography, the perspective warp and the plan that keeps big photos out
 * of memory: the straightened card must match the flat card, come out
 * upright and ID-1 whatever the tilt, not alias fine print when the source
 * is much larger than the output, never read more than the card's bounding
 * box, and never make an intermediate canvas over 8 MP on the way down.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardTexture, grayFromRgba, renderScene } from "./synthetic.mts";
import type { Quad, Rgba } from "../../src/lib/card/types";
import { applyH, invertH, solveHomography, warpRgba } from "../../src/lib/card/homography";
import {
  CARD_ASPECT,
  cardOutputSize,
  landscapeTurns,
  longestSide,
  orderQuad,
  rectQuad,
  rotateCorners,
} from "../../src/lib/card/geometry";
import { MAX_STEP_PIXELS, downscaleSteps, planWarp, warpCard } from "../../src/lib/card/warp";
import { resizeRgbaTo, rgbaToGray } from "../../src/lib/card/image-ops";

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

function lumaMae(a: Rgba, b: Rgba, inset = 0.06): number {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  const ga = grayFromRgba(a).data;
  const gb = grayFromRgba(b).data;
  const x0 = Math.round(a.width * inset);
  const y0 = Math.round(a.height * inset);
  let s = 0;
  let n = 0;
  for (let y = y0; y < a.height - y0; y++) {
    for (let x = x0; x < a.width - x0; x++) {
      s += Math.abs(ga[y * a.width + x] - gb[y * a.width + x]);
      n++;
    }
  }
  return s / n;
}

/** The flat card (as printed) at w × h, on white. */
function flatCard(L: number, seed: number, style: "front" | "back", w: number, h: number): Rgba {
  const t = cardTexture(L, seed, style);
  const d = new Uint8ClampedArray(t.tex.data.length);
  for (let i = 0; i < d.length; i += 4) {
    const a = t.tex.data[i + 3] / 255;
    for (let k = 0; k < 3; k++) d[i + k] = t.tex.data[i + k] * a + 255 * (1 - a);
    d[i + 3] = 255;
  }
  return resizeRgbaTo({ width: t.tex.width, height: t.tex.height, data: d }, w, h);
}

function variance(img: Rgba): number {
  const g = rgbaToGray(img).data;
  let s = 0;
  let s2 = 0;
  for (const v of g) {
    s += v;
    s2 += v * v;
  }
  const m = s / g.length;
  return s2 / g.length - m * m;
}

test("homography: maps the four corners exactly and inverts", () => {
  const from: Quad = rectQuad({ x: 0, y: 0, width: 1000, height: 630 });
  const to: Quad = [
    { x: 103.2, y: 251.7 },
    { x: 1180.4, y: 199.1 },
    { x: 1222.9, y: 905.5 },
    { x: 80.3, y: 960.2 },
  ];
  const H = solveHomography(from, to)!;
  assert.ok(H);
  for (let i = 0; i < 4; i++) {
    const p = applyH(H, from[i]);
    assert.ok(Math.hypot(p.x - to[i].x, p.y - to[i].y) < 1e-6);
  }
  const Hi = invertH(H)!;
  const back = applyH(Hi, applyH(H, { x: 321, y: 123 }));
  assert.ok(Math.hypot(back.x - 321, back.y - 123) < 1e-6);
  // Degenerate: all four corners on one line.
  assert.equal(
    solveHomography(from, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 200, y: 0 },
      { x: 300, y: 0 },
    ]),
    null
  );
});

test("warp: the straightened card matches the flat card (rotation, tilt, both sides)", () => {
  const cases = [
    { rot: 0, tilt: 0, tiltY: 0, style: "front" as const },
    { rot: 12, tilt: 18, tiltY: 0, style: "front" as const },
    { rot: -9, tilt: 10, tiltY: 14, style: "back" as const },
    { rot: 87, tilt: 12, tiltY: 0, style: "back" as const },
  ];
  for (const [i, c] of cases.entries()) {
    const long = 600;
    const sc = renderScene({
      width: 900,
      height: 760,
      seed: 30 + i,
      bg: "dark",
      card: { cx: 450, cy: 380, long, rot: c.rot, tilt: c.tilt, tiltY: c.tiltY, style: c.style },
    });
    const out = warpCard(sc.rgba, sc.quad!);
    assert.ok(out.width > out.height, "landscape");
    assert.ok(Math.abs(out.width / out.height - CARD_ASPECT) < 0.01, "ID-1");
    const ref = flatCard(Math.min(3200, 2 * long), 30 + i, c.style, out.width, out.height);
    const mae = lumaMae(out, ref);
    assert.ok(mae < 9, `case ${i}: luma MAE ${mae.toFixed(2)}`);
  }
});

test("warp: orientation — an upright card comes out landscape, and one half turn makes it upright", () => {
  const L = 500;
  for (const rot of [90, -90, 180]) {
    const sc = renderScene({ width: 700, height: 800, seed: 41, bg: "dark", card: { cx: 350, cy: 400, long: L, rot, tilt: 0 } });
    // What detection returns: screen order, whatever way the card lies.
    const screen = orderQuad(sc.quad!);
    const oriented = rotateCorners(screen, landscapeTurns(screen));
    const size = cardOutputSize(oriented);
    assert.ok(size.width > size.height, "landscape");
    const a = warpRgba(sc.rgba, oriented, size.width, size.height);
    const b = warpRgba(sc.rgba, rotateCorners(oriented, 2), size.width, size.height);
    const ref = flatCard(2 * L, 41, "front", size.width, size.height);
    const ma = lumaMae(a, ref);
    const mb = lumaMae(b, ref);
    // Exactly one of the two ("Obróć") is the card the right way up.
    assert.ok(Math.min(ma, mb) < 9 && Math.max(ma, mb) > 25, `rot ${rot}: ${ma.toFixed(1)} / ${mb.toFixed(1)}`);
  }
});

test("output size: always ID-1 landscape, never upscaled, at most 2000 px — even at 38° tilt", () => {
  // A real ID-1 card tilted 38°: its image is ~2:1, the output must still be ID-1.
  const sc = renderScene({ width: 1200, height: 900, seed: 3, bg: "dark", card: { cx: 600, cy: 450, long: 900, rot: 0, tilt: 38 } });
  const s = cardOutputSize(sc.quad!);
  assert.ok(Math.abs(s.width / s.height - CARD_ASPECT) < 0.005, `${s.width}×${s.height}`);
  assert.ok(s.width <= Math.round(longestSide(sc.quad!)));
  const big = cardOutputSize(rectQuad({ x: 0, y: 0, width: 5000, height: 3153 }));
  assert.equal(big.width, 2000);
  assert.equal(big.height, Math.round(2000 / CARD_ASPECT));
  const portrait = cardOutputSize(rectQuad({ x: 0, y: 0, width: 600, height: 950 }));
  assert.ok(portrait.width > portrait.height);
});

test("plan: a 48 MP photo is read as the card's box only, at about the output size", () => {
  // 8000 × 6000 photo, card 5000 px long, rotated: never more than 8 MP read.
  const W = 8000;
  const H = 6000;
  const cx = 4000;
  const cy = 3000;
  const L = 5000;
  const h = L / CARD_ASPECT;
  const a = (20 * Math.PI) / 180;
  const q = [
    [-L / 2, -h / 2],
    [L / 2, -h / 2],
    [L / 2, h / 2],
    [-L / 2, h / 2],
  ].map(([x, y]) => ({ x: cx + x * Math.cos(a) - y * Math.sin(a), y: cy + x * Math.sin(a) + y * Math.cos(a) })) as Quad;
  const p = planWarp(q, W, H);
  assert.equal(p.out.width, 2000);
  assert.ok(p.cropW * p.cropH <= 8_000_000, `crop ${p.cropW}×${p.cropH}`);
  assert.ok(p.crop.x >= 0 && p.crop.y >= 0 && p.crop.x + p.crop.width <= W && p.crop.y + p.crop.height <= H);
  // The card in the crop is ~1.25× the output (the prefilter), never below it.
  const Lc = longestSide(p.quad);
  assert.ok(Lc >= 0.99 * p.out.width && Lc <= 1.3 * p.out.width, `card in crop ${Lc.toFixed(0)} px`);
  // A card smaller than the output is read 1:1.
  const small = planWarp(rectQuad({ x: 100, y: 100, width: 700, height: 441 }), 1000, 800);
  assert.equal(small.out.width, 700);
  assert.equal(small.cropW, small.crop.width);
});

test("warp: a source far bigger than the output does not alias (prefilter)", () => {
  // Stripes with a 3-px period over a card-shaped image 4× the output.
  const w = 2400;
  const h = Math.round(w / CARD_ASPECT);
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = x % 3 === 0 ? 0 : 255;
      const i = (y * w + x) * 4;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  }
  const src = { width: w, height: h, data: d };
  const q: Quad = rectQuad({ x: 0, y: 0, width: w, height: h });
  const direct = warpRgba(src, q, 600, Math.round(600 / CARD_ASPECT));
  const filtered = warpCard(src, q, { maxLong: 600 });
  assert.equal(filtered.width, 600);
  const vd = variance(direct);
  const vf = variance(filtered);
  assert.ok(vf < 0.1 * vd, `aliasing: filtered var ${vf.toFixed(0)} vs direct ${vd.toFixed(0)}`);
});

test("warp: timing — a 2000-px card from a 12 MP-sized crop", () => {
  const W = 2600;
  const H = 1700;
  const d = new Uint8ClampedArray(W * H * 4).fill(180);
  const src = { width: W, height: H, data: d };
  const q: Quad = [
    { x: 120, y: 160 },
    { x: 2480, y: 90 },
    { x: 2520, y: 1580 },
    { x: 80, y: 1620 },
  ];
  const t0 = performance.now();
  const out = warpCard(src, q);
  const ms = performance.now() - t0;
  assert.equal(out.width, 2000);
  assert.ok(ms < 1500, `warp ${ms.toFixed(0)} ms`);
});

test("downscale steps: halving, never over 8 MP — not even the first step from a 108 MP photo", () => {
  for (const [rw, rh, w, h] of [
    [12000, 9000, 1600, 1200], // 108 MP → editor preview
    [8064, 6048, 1600, 1200], // 48 MP → preview
    [8000, 5600, 2500, 1750], // a card filling a 48 MP photo → warp crop
    [4032, 3024, 1600, 1200], // 12 MP → preview
    [4000, 3000, 96, 72], // thumbnail
    [1920, 1080, 800, 450], // no step needed
  ]) {
    const steps = downscaleSteps(rw, rh, w, h);
    let pw = rw;
    let ph = rh;
    for (const s of steps) {
      assert.ok(s.width * s.height <= MAX_STEP_PIXELS * 1.001, `${rw}×${rh}: step ${s.width}×${s.height}`);
      assert.ok(s.width < pw && s.height < ph, "every step is smaller");
      assert.ok(s.width >= w && s.height >= h, "never below the target");
      // Halving where the size allows (the first step from a huge photo goes further).
      if (pw * ph <= 4 * MAX_STEP_PIXELS) assert.ok(close(s.width, pw / 2, 1) && close(s.height, ph / 2, 1));
      pw = s.width;
      ph = s.height;
    }
    // What is left for the last draw is at most a 2× reduction.
    assert.ok(pw <= 2 * w || ph <= 2 * h, `${rw}×${rh} → ${w}×${h}: last ${pw}×${ph}`);
  }
  assert.equal(downscaleSteps(1920, 1080, 800, 450).length, 1);
  assert.equal(downscaleSteps(1200, 800, 800, 450).length, 0);
  // 108 MP: the old halving began with a 27 MP canvas.
  const first = downscaleSteps(12000, 9000, 1600, 1200)[0];
  assert.ok(first.width * first.height <= MAX_STEP_PIXELS * 1.001);
});
