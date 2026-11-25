/**
 * Geometry around the camera and the corner editor: where the guide frame
 * goes and how far away that puts the card, mapping between the on-screen
 * view, the video and a still from the camera, corner order and convexity,
 * the editor's starting corners when nothing was found, where the editor
 * draws the photo (a corner on its edge keeps a whole handle), and turning a
 * still that came back in sensor orientation.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { addNoiseRgba, adjustRgba, gaussianBlurRgba, grayFromRgba, renderScene, rng } from "./synthetic.mts";
import type { Gray, Pt, Quad } from "../../src/lib/card/types";
import {
  CARD_ASPECT,
  cardDistanceCm,
  centredCardQuad,
  coverTransform,
  fallbackQuad,
  findInsideCardCrop,
  frameFracForDistance,
  guideFrameLayout,
  isConvex,
  landscapeTurns,
  looksLikeCardCrop,
  mapQuad,
  orderQuad,
  quadBounds,
  quadContains,
  quadLooksCardShaped,
  rectQuad,
  rotatePoint,
  rotateCorners,
  stageLayout,
  videoToView,
} from "../../src/lib/card/geometry";
import { cropGray, pickStillRotation, resizeGray, resizeGrayTo, rotateGray } from "../../src/lib/card/image-ops";

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

test("guide frame on a phone: ~55 % of the stream's short side, ID-1, centred, clear of hint and buttons", () => {
  // iPhone-ish viewport, 1080p stream delivered portrait.
  const r = guideFrameLayout({ vpW: 390, vpH: 844, videoW: 1080, videoH: 1920, frameFrac: 0.55, reservedTop: 88, reservedBottom: 150 });
  const { scale } = coverTransform(390, 844, 1080, 1920);
  assert.ok(close(r.width, 0.55 * 1080 * scale, 0.5), `width ${r.width}`);
  assert.ok(close(r.width / r.height, CARD_ASPECT, 1e-9));
  assert.ok(close(r.x + r.width / 2, 195, 0.01));
  assert.ok(r.y >= 88 && r.y + r.height <= 844 - 150);
  // The card held at the distance the hint states fills it.
  const cm = cardDistanceCm(0.55);
  assert.ok(cm > 17 && cm < 22, `${cm.toFixed(1)} cm`);
  assert.ok(close(frameFracForDistance(cm), 0.55, 1e-9));
  assert.ok(close(cardDistanceCm(0.55, 2), 2 * cm, 1e-9));
});

test("guide frame on a desktop webcam: large, limited by the window", () => {
  const r = guideFrameLayout({ vpW: 1440, vpH: 800, videoW: 1280, videoH: 720, frameFrac: 0.85, reservedTop: 88, reservedBottom: 120 });
  const { scale } = coverTransform(1440, 800, 1280, 720);
  assert.ok(close(r.width, 0.85 * 720 * scale, 0.5), `width ${r.width}`);
  // A short window: the frame shrinks to fit between hint and buttons.
  const s = guideFrameLayout({ vpW: 1440, vpH: 420, videoW: 1280, videoH: 720, frameFrac: 0.85, reservedTop: 88, reservedBottom: 120 });
  assert.ok(s.y >= 88 && s.y + s.height <= 420 - 120 + 1e-9, `${s.y} ${s.height}`);
  // Before the stream's size is known it still lays out sensibly.
  const u = guideFrameLayout({ vpW: 360, vpH: 640, videoW: 0, videoH: 0, frameFrac: 0.55 });
  assert.ok(u.width > 150 && u.width < 360);
});

test("view ↔ video mapping (object-cover) round-trips, frame maps inside the video", () => {
  const t = coverTransform(390, 844, 1080, 1920);
  for (const p of [
    { x: 0, y: 0 },
    { x: 540, y: 960 },
    { x: 1079, y: 1919 },
  ]) {
    const v = videoToView(p, t);
    const back = { x: (v.x + t.offsetX) / t.scale, y: (v.y + t.offsetY) / t.scale };
    assert.ok(close(back.x, p.x, 1e-9) && close(back.y, p.y, 1e-9));
  }
  const r = guideFrameLayout({ vpW: 390, vpH: 844, videoW: 1080, videoH: 1920, frameFrac: 0.55 });
  const fv = { x: (r.x + t.offsetX) / t.scale, y: (r.y + t.offsetY) / t.scale, w: r.width / t.scale };
  assert.ok(fv.x > 0 && fv.y > 0 && fv.x + fv.w < 1080);
  assert.ok(close(fv.w, 0.55 * 1080, 1));
});

test("video quad → still: 16:9 video as a centred crop of a 4:3 still, with and without a sensor turn", () => {
  const video = { width: 1920, height: 1080 };
  const still = { width: 4000, height: 3000 };
  const q: Quad = rectQuad({ x: 660, y: 340, width: 600, height: 378 });
  const m = mapQuad(q, video, still, 0);
  // Scale 4000/1920, vertical offset (3000 − 1080·s)/2.
  const s = 4000 / 1920;
  assert.ok(close(m[0].x, 660 * s, 1e-6));
  assert.ok(close(m[0].y, 340 * s + (3000 - 1080 * s) / 2, 1e-6));
  // The same still delivered in sensor orientation (needs a 90° turn to match).
  const sensor = { width: 3000, height: 4000 };
  const r = mapQuad(q, video, sensor, 90);
  // Turning those points by 90° clockwise gives the upright mapping.
  const turned = r.map((p) => rotatePoint(p, sensor.width, sensor.height, 90));
  for (let i = 0; i < 4; i++) assert.ok(close(turned[i].x, m[i].x, 1e-6) && close(turned[i].y, m[i].y, 1e-6));
});

test("rotatePoint and rotateGray agree, and pickStillRotation finds the turn of a still", () => {
  for (const rot of [90, 180, 270] as const) {
    const p = rotatePoint({ x: 10, y: 20 }, 100, 50, rot);
    const back = rotatePoint(p, rot === 180 ? 100 : 50, rot === 180 ? 50 : 100, ((360 - rot) % 360) as 90 | 180 | 270);
    assert.ok(close(back.x, 10, 1e-9) && close(back.y, 20, 1e-9));
  }
  // A scene; the "video" is a 16:9 centre of it, the "still" the whole 4:3
  // scene turned by the sensor. pickStillRotation must say how to turn it back.
  const sc = renderScene({ width: 640, height: 480, seed: 5, bg: "wood", card: { cx: 330, cy: 250, long: 300, rot: 8, tilt: 6 } });
  const full = grayFromRgba(sc.rgba);
  const vh = Math.round((640 * 9) / 16);
  const vy = Math.round((480 - vh) / 2);
  const video = { width: 640, height: vh, data: full.data.slice(vy * 640, (vy + vh) * 640) };
  for (const sensorTurn of [0, 90, 180, 270] as const) {
    const still = resizeGray(rotateGray(full, sensorTurn), 200);
    const fix = pickStillRotation(resizeGray(video, 120), still);
    assert.ok(fix !== null, `sensor ${sensorTurn}: undecided`);
    assert.equal((sensorTurn + fix) % 360, 0, `sensor ${sensorTurn}: got ${fix}`);
  }
});

test("pickStillRotation: a centred card on a plain table (what the camera screen asks for), portrait video", () => {
  // A 3:4 portrait sensor field, a 9:16 portrait video cropped from it, 96-px
  // thumbnails as in licence-photo.ts (thumbGray). Turned a half turn the
  // scene looks almost the same, so 90° and 270° score within a hair: the old
  // single margin gave up on them and returned 0 ("trust EXIF") for a still
  // lying sideways — then the live corners were mapped across a
  // portrait/landscape mismatch. Still and video differ the way a camera's
  // two pipelines do: exposure, noise, a little softness.
  const thumb = (g: Gray) => {
    const s = 96 / Math.max(g.width, g.height);
    return resizeGrayTo(g, Math.max(4, Math.round(g.width * s)), Math.max(4, Math.round(g.height * s)));
  };
  const bgs = ["dark", "white", "wood", "gradient", "skin", "harshWood", "clutter"] as const;
  let wrong = 0;
  let undecided = 0;
  const fails: string[] = [];
  for (let s = 0; s < 42; s++) {
    const r = rng(s * 17 + 3);
    const bg = bgs[s % bgs.length];
    // Rendered small: only 96-px thumbnails are compared.
    const W = 300;
    const H = 400;
    const sc = renderScene({
      width: W,
      height: H,
      seed: 500 + s,
      bg,
      card: {
        cx: W / 2 + (r() - 0.5) * 10,
        cy: H / 2 + (r() - 0.5) * 10,
        long: 125 + r() * 70,
        rot: (r() - 0.5) * 10,
        tilt: r() * 8,
        style: r() < 0.5 ? "front" : "back",
      },
    });
    const vw = Math.round((H * 9) / 16);
    const video = cropGray(grayFromRgba(addNoiseRgba(sc.rgba, 5, s + 99)), { x: (W - vw) / 2, y: 0, width: vw, height: H });
    const stillField = grayFromRgba(addNoiseRgba(adjustRgba(gaussianBlurRgba(sc.rgba, 0.6), 1.1, -8), 6, s + 1));
    for (const turn of [0, 90, 180, 270] as const) {
      const fix = pickStillRotation(thumb(video), thumb(rotateGray(stillField, turn)));
      if (fix === null) {
        undecided++;
        fails.push(`${bg}/${turn}: undecided`);
      } else if ((turn + fix) % 360 !== 0) {
        wrong++;
        fails.push(`${bg}/${turn}: ${fix}`);
      }
      // Sideways stills never come back as "no turn".
      if (turn === 90 || turn === 270) assert.notEqual(fix, 0, `${bg} ${s}: a sideways still reported upright`);
    }
  }
  assert.equal(wrong, 0, fails.join(", "));
  assert.ok(undecided <= 2, fails.join(", "));
});

test("pickStillRotation: a still standing the other way round with nothing to go by is undecided, never 0", () => {
  // Flat grey video and still: nothing correlates. Same shape → trust EXIF
  // (0); portrait against landscape → null, the caller keeps the video frame.
  const flat = (w: number, h: number): Gray => ({ width: w, height: h, data: new Uint8Array(w * h).fill(120) });
  assert.equal(pickStillRotation(flat(54, 96), flat(72, 96)), 0);
  assert.equal(pickStillRotation(flat(54, 96), flat(96, 72)), null);
});

test("corner order, convexity, containment", () => {
  const pts: Pt[] = [
    { x: 300, y: 50 },
    { x: 20, y: 210 },
    { x: 310, y: 230 },
    { x: 10, y: 40 },
  ];
  const q = orderQuad(pts);
  assert.deepEqual(q[0], { x: 10, y: 40 });
  assert.deepEqual(q[1], { x: 300, y: 50 });
  assert.deepEqual(q[2], { x: 310, y: 230 });
  assert.deepEqual(q[3], { x: 20, y: 210 });
  assert.ok(isConvex(q));
  // A bow tie (two corners swapped while dragging) is not.
  assert.ok(!isConvex([q[0], q[2], q[1], q[3]]));
  assert.ok(quadContains(q, [{ x: 150, y: 120 }]));
  assert.ok(!quadContains(q, [{ x: 400, y: 120 }]));
  // Upright card: landscape orientation is a quarter turn of the corner order.
  const upright = orderQuad(rectQuad({ x: 100, y: 50, width: 300, height: 476 }));
  const k = landscapeTurns(upright);
  const o = rotateCorners(upright, k);
  assert.ok(Math.hypot(o[1].x - o[0].x, o[1].y - o[0].y) > Math.hypot(o[3].x - o[0].x, o[3].y - o[0].y));
});

test("editor start without a detection: a guess in the middle, unless the image is the card", () => {
  // Whole-scene photos: never start from the image edges (that stored the
  // whole table again, one tap on "Dalej" away).
  for (const [w, h] of [
    [4032, 3024], // 4:3 phone photo
    [3024, 4032],
    [6000, 4000], // 3:2
    [1920, 1080], // 16:9
    [3508, 2480], // A4 scan
    [3000, 1892], // card-shaped but a full-size photo
  ]) {
    const f = fallbackQuad(w, h);
    const b = quadBounds(f);
    assert.ok(b.width < 0.75 * w && b.height < 0.75 * h, `${w}×${h} started from the edges`);
    assert.ok(close(b.width / b.height, CARD_ASPECT, 1e-6));
  }
  // A scan or crop of just the card starts from (almost) the whole image.
  const f = fallbackQuad(1000, 631);
  assert.ok(quadBounds(f).width > 0.98 * 1000);
  assert.ok(looksLikeCardCrop(631, 1000));
  assert.ok(!looksLikeCardCrop(1500, 1000));
  const c = centredCardQuad(600, 800, 0.7);
  assert.ok(close(quadBounds(c).width, 420, 1e-9));
});

test("a small find inside a scan or crop of just the card is not trusted; a find in a scene photo is", () => {
  // The portrait box of an 800-px card-only image: not the card.
  const inner = rectQuad({ x: 40, y: 120, width: 313, height: 197 });
  assert.ok(findInsideCardCrop(inner, 800, 504));
  // A scan with margins: the card covers most of it — a real find.
  assert.ok(!findInsideCardCrop(rectQuad({ x: 60, y: 40, width: 680, height: 429 }), 800, 504));
  // A 4:3 or 3:4 photo of a table with a small card: a real find.
  assert.ok(!findInsideCardCrop(inner, 4032, 3024));
  assert.ok(!findInsideCardCrop(inner, 3024, 4032));
});

test("editor shape warning: a corner dragged far off makes the quad not card-shaped", () => {
  const good = rectQuad({ x: 0, y: 0, width: 500, height: 320 });
  assert.ok(quadLooksCardShaped(good));
  const off: Quad = [good[0], good[1], { x: 500, y: 900 }, good[3]];
  assert.ok(!quadLooksCardShaped(off));
});

test("corner editor layout: the photo fits with the pad free on every side, centred, aspect kept", () => {
  const pad = 28;
  const half = 24; // half of the 48-px corner handle
  for (const [vw, vh] of [
    [1600, 1200],
    [1200, 1600],
    [1600, 1009],
    [800, 2000],
  ]) {
    for (const [sw, sh] of [
      [359, 560],
      [700, 480],
      [390, 300],
    ]) {
      const view = { x: 0, y: 0, width: vw, height: vh };
      const l = stageLayout(view, sw, sh, pad);
      assert.ok(close(l.dw / l.dh, vw / vh, 1e-9), "aspect");
      // Every corner of the photo is at least `pad` from the stage edge…
      assert.ok(l.dx >= pad - 1e-9 && l.dy >= pad - 1e-9, `${vw}×${vh} in ${sw}×${sh}: ${l.dx}, ${l.dy}`);
      assert.ok(l.dx + l.dw <= sw - pad + 1e-9 && l.dy + l.dh <= sh - pad + 1e-9);
      // …so a handle centred on it fits inside the stage.
      assert.ok(l.dx - half >= 0 && l.dy - half >= 0 && l.dx + l.dw + half <= sw && l.dy + l.dh + half <= sh);
      // Fills one dimension (minus the pad), centred in the other.
      assert.ok(close(l.dw, sw - 2 * pad, 1e-6) || close(l.dh, sh - 2 * pad, 1e-6));
      assert.ok(close(l.dx, (sw - l.dw) / 2, 1e-9) && close(l.dy, (sh - l.dh) / 2, 1e-9));
    }
  }
  // A zoomed view maps its own top-left to the layout's offset.
  const l = stageLayout({ x: 400, y: 300, width: 600, height: 400 }, 600, 500, pad);
  assert.ok(close(l.scale, (600 - 2 * pad) / 600, 1e-9));
  // A tiny stage never gets a negative size.
  const t = stageLayout({ x: 0, y: 0, width: 100, height: 100 }, 40, 40, pad);
  assert.ok(t.dw > 0 && t.dh > 0);
});
