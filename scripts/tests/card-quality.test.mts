/**
 * The quality gates on the straightened card: blur (Crété-Roffet blur
 * effect at a fixed card size, after a median against sensor noise, with a
 * limit per side; the variance of the Laplacian alongside), glare
 * (clipped-white blobs) and size. Sharp photos — noisy, JPEG-compressed,
 * either side, a plain white card — must pass; clearly blurred ones and real
 * glare must not; the metrics must order degradations correctly; the live
 * (preview) variant must be cheap; and a full-resolution still that came out
 * blurrier than the video frame must be recognised as such.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addNoiseRgba,
  diskBlurRgba,
  gaussianBlurRgba,
  jpegRoundTrip,
  motionBlurRgba,
  renderScene,
} from "./synthetic.mts";
import type { CardStyle } from "./synthetic.mts";
import type { Rgba } from "../../src/lib/card/types";
import { warpGray } from "../../src/lib/card/homography";
import { cardOutputSize, longestSide } from "../../src/lib/card/geometry";
import { resizeRgbaTo, rgbaToGray } from "../../src/lib/card/image-ops";
import { cropRgba, planWarp, warpCard } from "../../src/lib/card/warp";
import {
  QUALITY,
  assessCard,
  blurEffect,
  cardBlurAt,
  glareShare,
  laplacianVariance,
  liveBlur,
  median3,
  stillClearlyBlurrier,
} from "../../src/lib/card/quality";

const LONG = 1000;
const sceneCache = new Map<string, { rgba: Rgba; quad: NonNullable<ReturnType<typeof renderScene>["quad"]> }>();

function scene(style: CardStyle, extra: Record<string, unknown> = {}, key = "") {
  const k = `${style}:${key}`;
  const hit = sceneCache.get(k);
  if (hit) return hit;
  const W = Math.round(LONG * 1.25);
  const H = Math.round(LONG * 0.95);
  const sc = renderScene({ width: W, height: H, seed: 11, bg: "wood", card: { cx: W / 2, cy: H / 2, long: LONG, rot: 4, tilt: 6, style }, ...extra });
  const v = { rgba: sc.rgba, quad: sc.quad! };
  sceneCache.set(k, v);
  return v;
}

/** The straightened card of a degraded photo. Blur radii are per 1000 px of card. */
function card(style: CardStyle, degrade: (img: Rgba) => Rgba = (x) => x): Rgba {
  const s = scene(style);
  return warpCard(degrade(s.rgba), s.quad);
}

const k = LONG / 1000;

/** The blur limit of the side the style stands for (the white card is a plain front). */
const sideOf = (style: CardStyle) => (style === "back" ? "back" : "front") as "front" | "back";

test("blur: sharp photos pass on both sides and a white card, with noise and JPEG", () => {
  for (const style of ["front", "back", "white"] as const) {
    for (const [name, f] of [
      ["sharp", (x: Rgba) => x],
      ["noise 6", (x: Rgba) => addNoiseRgba(x, 6)],
      ["jpeg 60", (x: Rgba) => jpegRoundTrip(x, 0.6)],
      ["σ 0.7", (x: Rgba) => gaussianBlurRgba(x, 0.7 * k)],
    ] as const) {
      const q = assessCard(card(style, f), { side: sideOf(style) });
      assert.ok(!q.issues.includes("blur"), `${style} ${name}: blur ${q.blur.toFixed(3)} flagged`);
    }
  }
});

test("blur: clearly blurred photos are flagged (defocus, Gaussian), on either side", () => {
  for (const style of ["front", "back", "white"] as const) {
    for (const [name, f] of [
      ["σ 2", (x: Rgba) => gaussianBlurRgba(x, 2 * k)],
      ["σ 3", (x: Rgba) => gaussianBlurRgba(x, 3 * k)],
      ["σ 4", (x: Rgba) => gaussianBlurRgba(x, 4 * k)],
      ["disk 4", (x: Rgba) => diskBlurRgba(x, 4 * k)],
      ["disk 6", (x: Rgba) => diskBlurRgba(x, 6 * k)],
    ] as const) {
      const q = assessCard(card(style, f), { side: sideOf(style) });
      assert.ok(q.issues.includes("blur"), `${style} ${name}: blur ${q.blur.toFixed(3)} not flagged`);
    }
  }
  // Noise must not hide blur.
  for (const style of ["front", "back"] as const) {
    const noisy = assessCard(card(style, (x) => addNoiseRgba(gaussianBlurRgba(x, 3 * k), 6)), { side: style });
    assert.ok(noisy.issues.includes("blur"), `noisy blurred ${style}: ${noisy.blur.toFixed(3)}`);
  }
});

test("blur: the back's thin table lines measure sharper, so the back has its own limit", () => {
  // The same σ 2 blur: far above the front's limit on the front, below it on the back.
  const front = assessCard(card("front", (x) => gaussianBlurRgba(x, 2 * k)));
  const back = assessCard(card("back", (x) => gaussianBlurRgba(x, 2 * k)));
  assert.ok(front.blur > QUALITY.maxBlur, `front σ 2 ${front.blur.toFixed(3)}`);
  assert.ok(back.blur < QUALITY.maxBlur, `back σ 2 ${back.blur.toFixed(3)} — the content effect this limit is for`);
  assert.ok(back.blur > QUALITY.maxBlurBack, `back σ 2 ${back.blur.toFixed(3)}`);
  assert.ok(assessCard(card("back", (x) => gaussianBlurRgba(x, 2 * k)), { side: "back" }).issues.includes("blur"));
});

test("blur: both metrics order the degradations", () => {
  for (const style of ["front", "back"] as const) {
    const sig = [0, 1, 2, 3, 4];
    const b: number[] = [];
    const l: number[] = [];
    for (const s of sig) {
      // Both at the fixed analysis size assessCard uses.
      const q = assessCard(card(style, (x) => (s ? gaussianBlurRgba(x, s * k) : x)));
      b.push(q.blur);
      l.push(q.sharpness);
    }
    for (let i = 1; i < sig.length; i++) {
      assert.ok(b[i] > b[i - 1], `${style}: blur effect not increasing at σ ${sig[i]}: ${b.map((x) => x.toFixed(3))}`);
      assert.ok(l[i] < l[i - 1], `${style}: Laplacian variance not decreasing at σ ${sig[i]}`);
    }
    const motion = assessCard(card(style, (x) => motionBlurRgba(x, 10 * k, 20)));
    assert.ok(motion.blur > b[0] + 0.05, `${style}: motion blur ${motion.blur.toFixed(3)}`);
  }
});

test("blur metrics on raw gray: a flat image is maximally blurred, a checkerboard minimally", () => {
  const w = 200;
  const h = 120;
  const flat = { width: w, height: h, data: new Uint8Array(w * h).fill(128) };
  const checker = { width: w, height: h, data: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) checker.data[y * w + x] = (x >> 2) % 2 ^ (y >> 2) % 2 ? 230 : 30;
  assert.equal(blurEffect(flat), 1);
  assert.ok(blurEffect(median3(checker)) < 0.2);
  assert.equal(laplacianVariance(flat), 0);
  assert.ok(laplacianVariance(checker) > 1000);
});

test("glare: blobs of clipped white are measured and ordered; specks are ignored", () => {
  const shares: number[] = [];
  for (const r of [0, 0.02, 0.04, 0.07, 0.12]) {
    const s = r ? scene("front", { glare: [{ u: 0.6, v: 0.4, r }] }, `glare${r}`) : scene("front");
    const c = warpCard(s.rgba, s.quad);
    shares.push(glareShare(c));
  }
  assert.equal(shares[0], 0);
  for (let i = 1; i < shares.length; i++) assert.ok(shares[i] > shares[i - 1], `glare shares ${shares.map((x) => x.toFixed(4))}`);
  // A small reflection (r = 2 % of the card) is not worth a retake; 7 % is.
  assert.ok(shares[1] < QUALITY.maxGlare, `small glare ${shares[1].toFixed(4)}`);
  assert.ok(shares[3] > QUALITY.maxGlare, `big glare ${shares[3].toFixed(4)}`);
  const big = scene("back", { glare: [{ u: 0.3, v: 0.6, r: 0.07 }] }, "glareBack");
  assert.ok(assessCard(warpCard(big.rgba, big.quad), { side: "back" }).issues.includes("glare"));
  // Bright card, sensor noise: no glare.
  for (const style of ["white", "bright"] as const) {
    const s = scene(style, { noise: 5 }, "noise");
    assert.ok(!assessCard(warpCard(s.rgba, s.quad)).issues.includes("glare"), `${style} with noise`);
  }
  // Single clipped pixels sprinkled over the card are not glare.
  const c = card("front");
  for (let i = 0; i < 400; i++) {
    const p = ((i * 7919) % (c.width * c.height)) * 4;
    c.data[p] = c.data[p + 1] = c.data[p + 2] = 255;
  }
  assert.equal(glareShare(c), 0);
});

test("glare: corners a little outside the card on clipped-white background are not a reflection", () => {
  // The straightened card with a 1.5 % strip of pure white around it — what
  // corners dragged ~1 mm too far out give on a scan or a white desk.
  const c = card("front");
  const px = Math.round(c.width * 0.015);
  const py = Math.round(c.height * 0.015);
  const W = c.width + 2 * px;
  const H = c.height + 2 * py;
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < c.height; y++) data.set(c.data.subarray(y * c.width * 4, (y + 1) * c.width * 4), ((y + py) * W + px) * 4);
  const padded = { width: W, height: H, data };
  assert.ok(glareShare(padded) > QUALITY.maxGlare, "the strip itself is a big blob of clipped white");
  assert.ok(!assessCard(padded).issues.includes("glare"), "but it lies outside the card and is not glare");
});

test("size: a card under 1000 px is too small to read; the limit can be lowered for a video frame", () => {
  const s = renderScene({ width: 900, height: 700, seed: 12, bg: "dark", card: { cx: 450, cy: 350, long: 700, rot: 2, tilt: 4 } });
  const c = warpCard(s.rgba, s.quad!);
  assert.equal(c.width, cardOutputSize(s.quad!).width);
  assert.ok(assessCard(c).issues.includes("small"));
  assert.ok(!assessCard(c, { minLongSide: 600 }).issues.includes("small"));
  assert.ok(!assessCard(card("front")).issues.includes("small"));
});

test("live blur: gross blur in a 480-px preview is caught, a sharp preview passes", () => {
  for (const style of ["front", "back"] as const) {
    const sc = renderScene({ width: 480, height: 303, seed: 9, bg: "wood", card: { cx: 240, cy: 151, long: 290, rot: 3, tilt: 5, style } });
    const at = (sigma: number, noise = 0) => {
      let img = sigma ? gaussianBlurRgba(sc.rgba, sigma) : sc.rgba;
      if (noise) img = addNoiseRgba(img, noise);
      return liveBlur(warpGray(rgbaToGray(img), sc.quad!, 320, 202));
    };
    assert.ok(at(0) < QUALITY.liveMaxBlur, `${style} sharp ${at(0).toFixed(3)}`);
    assert.ok(at(0, 4) < QUALITY.liveMaxBlur, `${style} sharp + noise`);
    assert.ok(at(3) > QUALITY.liveMaxBlur, `${style} σ 3 ${at(3).toFixed(3)}`);
    assert.ok(at(0) < at(1) && at(1) < at(2) && at(2) < at(3), `${style} ordering`);
  }
});

test("timing: the full check of a 2000-px card, and one live check", () => {
  const s = renderScene({ width: 2300, height: 1700, seed: 13, bg: "dark", card: { cx: 1150, cy: 850, long: 2000, rot: 1, tilt: 3 } });
  const c = warpCard(s.rgba, s.quad!);
  assert.equal(c.width, 2000);
  let t0 = performance.now();
  assessCard(c);
  const full = performance.now() - t0;
  assert.ok(full < 600, `assessCard ${full.toFixed(0)} ms`);
  const g = rgbaToGray(c);
  const small = warpGray(g, [
    { x: 0, y: 0 },
    { x: g.width, y: 0 },
    { x: g.width, y: g.height },
    { x: 0, y: g.height },
  ], 320, 202);
  t0 = performance.now();
  for (let i = 0; i < 10; i++) liveBlur(small);
  const live = (performance.now() - t0) / 10;
  assert.ok(live < 8, `liveBlur ${live.toFixed(2)} ms`);
});

/**
 * What captureStill does with a canvas: the card's box of the photo, drawn at
 * about the comparison size, then the card straightened to `long` px.
 */
function blurAtScale(img: Rgba, quad: NonNullable<ReturnType<typeof renderScene>["quad"]>, long: number): number {
  const plan = planWarp(quad, img.width, img.height, { maxLong: long });
  let region = cropRgba(img, plan.crop);
  if (plan.cropW !== region.width || plan.cropH !== region.height) region = resizeRgbaTo(region, plan.cropW, plan.cropH);
  return cardBlurAt(rgbaToGray(region), plan.quad, plan.out.width, plan.out.height);
}

test("still vs video frame: a still blurrier than the frame is recognised at the frame's scale; a sharp one is kept", () => {
  const t0 = performance.now();
  for (const style of ["front", "back"] as const) {
    // The stream's frame: the card ~400 px, a little soft and compressed as video is.
    const vid = renderScene({ width: 640, height: 420, seed: 21, bg: "wood", card: { cx: 320, cy: 210, long: 400, rot: 3, tilt: 5, style } });
    // The camera's still: the same card 2.5× larger.
    const st = renderScene({ width: 1600, height: 1050, seed: 21, bg: "wood", card: { cx: 800, cy: 525, long: 1000, rot: 3, tilt: 5, style } });
    const long = Math.round(longestSide(vid.quad!));
    const frames = [
      blurAtScale(vid.rgba, vid.quad!, long),
      blurAtScale(jpegRoundTrip(gaussianBlurRgba(vid.rgba, 0.6), 0.7), vid.quad!, long),
    ];
    const keep = { sharp: st.rgba, noisy: jpegRoundTrip(addNoiseRgba(gaussianBlurRgba(st.rgba, 1), 5), 0.8) };
    // Refocused or moved during the capture: σ 4 px on the 1000-px card, or 14 px of motion.
    const drop = { "σ 4": gaussianBlurRgba(st.rgba, 4), moving: motionBlurRgba(st.rgba, 14, 20) };
    // The live corners mapped onto the still are only approximate: also shifted by ~3 % of the card.
    const shifted = st.quad!.map((p) => ({ x: p.x + 30, y: p.y + 17 })) as NonNullable<typeof st.quad>;
    for (const q of [st.quad!, shifted]) {
      for (const [name, img] of Object.entries(keep)) {
        const b = blurAtScale(img, q, long);
        for (const f of frames) assert.ok(!stillClearlyBlurrier(b, f), `${style}: ${name} still ${b.toFixed(3)} vs frame ${f.toFixed(3)}`);
      }
      for (const [name, img] of Object.entries(drop)) {
        const b = blurAtScale(img, q, long);
        for (const f of frames) assert.ok(stillClearlyBlurrier(b, f), `${style}: ${name} still ${b.toFixed(3)} vs frame ${f.toFixed(3)}`);
      }
    }
  }
  // The comparison itself (two ~400-px warps and blur measures) is cheap; most of this is rendering.
  const st = renderScene({ width: 1600, height: 1050, seed: 22, bg: "dark", card: { cx: 800, cy: 525, long: 1000, rot: 2, tilt: 3 } });
  const t1 = performance.now();
  for (let i = 0; i < 5; i++) blurAtScale(st.rgba, st.quad!, 640);
  const one = (performance.now() - t1) / 5;
  assert.ok(one < 60, `comparison ${one.toFixed(1)} ms`);
  assert.ok(performance.now() - t0 < 15000);
});
