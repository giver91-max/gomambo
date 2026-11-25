import type { Quad, Rect, Rgba } from "./types";
import { cardOutputSize, expandQuad, longestSide, quadBounds } from "./geometry";
import { warpRgba } from "./homography";
import { resizeRgbaTo } from "./image-ops";

/**
 * How to cut the card out of a big photo without ever holding the whole
 * photo as pixels: a 48 MP image is ~190 MB of RGBA, and iOS Safari draws a
 * canvas above ~16.7 MP blank. Only the quad's bounding box is read, scaled
 * so the card in it is about `oversample` × the output size — that scaling is
 * also the anti-alias prefilter: bilinear sampling straight from a card 3–5×
 * the output would alias fine print (and flatter any sharpness measure).
 */
export type WarpPlan = {
  /** Size of the straightened card (landscape, ID-1). */
  out: { width: number; height: number };
  /** Source pixels to read (integer, inside the image). */
  crop: Rect;
  /** Size to draw that region at. */
  cropW: number;
  cropH: number;
  /** The quad in the drawn crop's coordinates. */
  quad: Quad;
};

export function planWarp(
  q: Quad,
  srcW: number,
  srcH: number,
  {
    maxLong = 2000,
    oversample = 1.25,
    maxCropPixels = 8_000_000,
  }: { maxLong?: number; oversample?: number; maxCropPixels?: number } = {}
): WarpPlan {
  const out = cardOutputSize(q, { maxLong });
  const b = quadBounds(expandQuad(q, 0.02));
  const x0 = Math.max(0, Math.floor(b.x));
  const y0 = Math.max(0, Math.floor(b.y));
  const x1 = Math.min(srcW, Math.ceil(b.x + b.width));
  const y1 = Math.min(srcH, Math.ceil(b.y + b.height));
  const crop = { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
  const L = Math.max(1, longestSide(q));
  let s = Math.min(1, (oversample * out.width) / L);
  const px = crop.width * s * crop.height * s;
  if (px > maxCropPixels) s *= Math.sqrt(maxCropPixels / px);
  const cropW = Math.max(1, Math.round(crop.width * s));
  const cropH = Math.max(1, Math.round(crop.height * s));
  const sx = cropW / crop.width;
  const sy = cropH / crop.height;
  return {
    out,
    crop,
    cropW,
    cropH,
    quad: q.map((p) => ({ x: (p.x - crop.x) * sx, y: (p.y - crop.y) * sy })) as Quad,
  };
}

/** Largest intermediate canvas on the way down: a 108 MP photo halved once would still be 27 MP (~108 MB). */
export const MAX_STEP_PIXELS = 8_000_000;

/**
 * The intermediate sizes for drawing an rw × rh region at w × h. Large
 * reductions go in halving steps — Safari's drawImage is plain bilinear and
 * aliases fine print when the factor is big — except that no step is larger
 * than `maxStep` pixels: from a very large photo the first step goes straight
 * down to that size. Never below the target.
 */
export function downscaleSteps(
  rw: number,
  rh: number,
  w: number,
  h: number,
  maxStep = MAX_STEP_PIXELS
): { width: number; height: number }[] {
  const steps: { width: number; height: number }[] = [];
  let cw = rw;
  let ch = rh;
  while (cw > 2 * w && ch > 2 * h) {
    let s = 0.5;
    if (cw * ch * s * s > maxStep) s = Math.sqrt(maxStep / (cw * ch));
    s = Math.max(s, w / cw, h / ch);
    const nw = Math.max(1, Math.ceil(cw * s));
    const nh = Math.max(1, Math.ceil(ch * s));
    if (nw >= cw || nh >= ch) break;
    steps.push({ width: nw, height: nh });
    cw = nw;
    ch = nh;
  }
  return steps;
}

/** Copies a rectangle out of an RGBA image (clamped to it). */
export function cropRgba(img: Rgba, r: Rect): Rgba {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(img.width, Math.ceil(r.x + r.width));
  const y1 = Math.min(img.height, Math.ceil(r.y + r.height));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/**
 * The whole cut-out on an in-memory image — the same steps the browser does
 * with a canvas (lib/licence-photo.ts): crop the bounding box, area-downscale
 * it to the plan, warp. Used by the tests, and by anything that already has
 * the pixels.
 */
export function warpCard(src: Rgba, q: Quad, opts: { maxLong?: number; oversample?: number } = {}): Rgba {
  const plan = planWarp(q, src.width, src.height, opts);
  let region = cropRgba(src, plan.crop);
  if (plan.cropW !== region.width || plan.cropH !== region.height) {
    region = resizeRgbaTo(region, plan.cropW, plan.cropH);
  }
  return warpRgba(region, plan.quad, plan.out.width, plan.out.height);
}
