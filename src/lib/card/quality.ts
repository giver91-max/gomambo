import type { Gray, Quad, Rgba } from "./types";
import { resizeGrayTo, rgbaToGray } from "./image-ops";
import { warpGray } from "./homography";

/**
 * Is the straightened card good enough to read? Three checks, each on the
 * card alone (after the perspective warp), so the background cannot sway
 * them:
 *
 * - blur: the Crété-Roffet "blur effect" (2007) — how much of the image's
 *   fine variation survives a further 9-tap blur. 0 = razor sharp, 1 = flat.
 *   It is measured at a fixed card size (ANALYSIS_LONG px), so a blur radius
 *   counts relative to the card — which is what decides whether field 4b can
 *   be read. It does not depend on contrast, but it does depend on what is
 *   printed: thin isolated lines (the table on the back) read sharper than
 *   the front's photo and dense text. The same Gaussian blur (σ 2 px per
 *   1000 px of card) gives ~0.56 on the front and ~0.37 on the back, so each
 *   side has its own limit. The variance of the Laplacian at the same size is
 *   reported as well (`sharpness`).
 * - glare: the share of the card covered by blobs of clipped white (a
 *   reflection on the laminate). Single bright pixels and specks don't count.
 * - size: the warped card's long side in source pixels; below MIN_LONG_SIDE
 *   the text is too small to read, however sharp.
 */

export const ANALYSIS_LONG = 800;

export const QUALITY = {
  /** Crété blur above this is too blurry to read the small print (front: photo and dense text). */
  maxBlur: 0.44,
  /** The same for the back, whose thin table lines measure sharper at the same blur (see above). */
  maxBlurBack: 0.32,
  /**
   * A full-resolution still whose card is blurrier than the video frame's by
   * more than this (both measured at the video's scale) holds no more detail
   * than the frame did: the frame is used instead.
   */
  stillBlurMargin: 0.06,
  /** Share of the card under glare blobs. */
  maxGlare: 0.006,
  /** Pixel value (all three channels, after a 3×3 mean) that counts as clipped. */
  glareLevel: 248,
  /** Smallest blob that counts, as a share of the card. */
  minGlareBlob: 0.0008,
  /** Long side (px) of the straightened card below which it is too small to read. */
  minLongSide: 1000,
  /** liveBlur above this: the preview is grossly blurred (too close to focus, or moving). */
  liveMaxBlur: 0.42,
  /** Glare share in the live preview that is worth a hint. */
  liveMaxGlare: 0.01,
} as const;

export type QualityIssue = "blur" | "glare" | "small";

export type CardQuality = {
  blur: number;
  sharpness: number;
  glare: number;
  longSide: number;
  issues: QualityIssue[];
};

/** The card at the analysis size (long side ANALYSIS_LONG; never upscaled). */
export function analysisSize(width: number, height: number, long = ANALYSIS_LONG): { width: number; height: number } {
  const s = Math.min(1, long / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
}

/** 3×3 median (edges clamped): takes sensor noise out before measuring blur, keeps edges. */
export function median3(g: Gray): Gray {
  const { width: w, height: h, data } = g;
  const out = new Uint8Array(w * h);
  const v = new Uint8Array(9);
  for (let y = 0; y < h; y++) {
    const ym = (y > 0 ? y - 1 : 0) * w;
    const y0 = y * w;
    const yp = (y < h - 1 ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;
      v[0] = data[ym + xm];
      v[1] = data[ym + x];
      v[2] = data[ym + xp];
      v[3] = data[y0 + xm];
      v[4] = data[y0 + x];
      v[5] = data[y0 + xp];
      v[6] = data[yp + xm];
      v[7] = data[yp + x];
      v[8] = data[yp + xp];
      // Insertion sort of 9.
      for (let i = 1; i < 9; i++) {
        const t = v[i];
        let j = i - 1;
        while (j >= 0 && v[j] > t) {
          v[j + 1] = v[j];
          j--;
        }
        v[j + 1] = t;
      }
      out[y0 + x] = v[4];
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Crété-Roffet blur effect of the inner 92 % of the image, 0 (sharp) – 1
 * (blurred). Measure it on a median3'd image: sensor noise is fine detail
 * too, and without the median a noisy blurred photo passes for sharp.
 */
export function blurEffect(g: Gray): number {
  const { width: w, height: h, data } = g;
  const mx = Math.round(w * 0.04);
  const my = Math.round(h * 0.04);
  const x0 = mx + 5;
  const x1 = w - mx - 5;
  const y0 = my + 5;
  const y1 = h - my - 5;
  if (x1 - x0 < 8 || y1 - y0 < 8) return 1;
  // Horizontal: blurred row by a 9-tap box (running sum), then differences.
  let sFh = 0;
  let sVh = 0;
  let sFv = 0;
  let sVv = 0;
  for (let y = y0; y < y1; y++) {
    const r = y * w;
    let box = 0;
    for (let k = -4; k <= 4; k++) box += data[r + x0 - 1 + k];
    let prevB = box / 9;
    for (let x = x0; x < x1; x++) {
      box += data[r + x + 4] - data[r + x - 5];
      const b = box / 9;
      const dF = Math.abs(data[r + x] - data[r + x - 1]);
      const dB = Math.abs(b - prevB);
      prevB = b;
      sFh += dF;
      if (dF > dB) sVh += dF - dB;
    }
  }
  for (let x = x0; x < x1; x++) {
    let box = 0;
    for (let k = -4; k <= 4; k++) box += data[(y0 - 1 + k) * w + x];
    let prevB = box / 9;
    for (let y = y0; y < y1; y++) {
      box += data[(y + 4) * w + x] - data[(y - 5) * w + x];
      const b = box / 9;
      const dF = Math.abs(data[y * w + x] - data[(y - 1) * w + x]);
      const dB = Math.abs(b - prevB);
      prevB = b;
      sFv += dF;
      if (dF > dB) sVv += dF - dB;
    }
  }
  const bh = sFh > 0 ? (sFh - sVh) / sFh : 1;
  const bv = sFv > 0 ? (sFv - sVv) / sFv : 1;
  return Math.max(bh, bv);
}

/** Variance of the 4-neighbour Laplacian over the inner 92 % (larger = sharper). */
export function laplacianVariance(g: Gray): number {
  const { width: w, height: h, data } = g;
  const x0 = Math.max(1, Math.round(w * 0.04));
  const y0 = Math.max(1, Math.round(h * 0.04));
  const x1 = Math.min(w - 1, w - x0);
  const y1 = Math.min(h - 1, h - y0);
  let n = 0;
  let s = 0;
  let s2 = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * w + x;
      const l = data[i - 1] + data[i + 1] + data[i - w] + data[i + w] - 4 * data[i];
      s += l;
      s2 += l * l;
      n++;
    }
  }
  if (!n) return 0;
  const m = s / n;
  return s2 / n - m * m;
}

/**
 * Share of the image covered by blobs (4-connected, at least `minBlob` of the
 * image) of pixels whose three channels all reach `level` after a 3×3 mean.
 */
export function glareShare(
  img: Rgba,
  opts: { level?: number; minBlob?: number } = {}
): number {
  const { width: w, height: h, data } = img;
  const n = w * h;
  // Darkest channel per pixel: clipped white is high in all three.
  const lo = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = data[j];
    const g = data[j + 1];
    const b = data[j + 2];
    lo[i] = r < g ? (r < b ? r : b) : g < b ? g : b;
  }
  return glareShareGray({ width: w, height: h, data: lo }, opts);
}

/** glareShare on one channel (the live preview only has luma). */
export function glareShareGray(
  g: Gray,
  { level = QUALITY.glareLevel, minBlob = QUALITY.minGlareBlob }: { level?: number; minBlob?: number } = {}
): number {
  const { width: w, height: h, data: lo } = g;
  const n = w * h;
  if (n === 0) return 0;
  // 3×3 mean so sensor noise on a light card does not count as specks of glare.
  const mask = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const s =
        lo[i - w - 1] + lo[i - w] + lo[i - w + 1] + lo[i - 1] + lo[i] + lo[i + 1] + lo[i + w - 1] + lo[i + w] + lo[i + w + 1];
      if (s >= 9 * level) mask[i] = 1;
    }
  }
  const minArea = Math.max(4, minBlob * n);
  const stack = new Int32Array(n);
  let covered = 0;
  for (let start = 0; start < n; start++) {
    if (mask[start] !== 1) continue;
    let sp = 0;
    stack[sp++] = start;
    mask[start] = 2;
    let area = 0;
    while (sp > 0) {
      const i = stack[--sp];
      area++;
      const x = i % w;
      if (x > 0 && mask[i - 1] === 1) {
        mask[i - 1] = 2;
        stack[sp++] = i - 1;
      }
      if (x < w - 1 && mask[i + 1] === 1) {
        mask[i + 1] = 2;
        stack[sp++] = i + 1;
      }
      if (i >= w && mask[i - w] === 1) {
        mask[i - w] = 2;
        stack[sp++] = i - w;
      }
      if (i < n - w && mask[i + w] === 1) {
        mask[i + w] = 2;
        stack[sp++] = i + w;
      }
    }
    if (area >= minArea) covered += area;
  }
  return covered / n;
}

/** Area-average downscale of RGBA to at most `long` px (returns the input when already small enough). */
function shrinkRgba(img: Rgba, long: number): Rgba {
  const { width, height } = analysisSize(img.width, img.height, long);
  if (width === img.width && height === img.height) return img;
  // Through gray-sized channel planes would lose colour; do RGBA directly.
  const out = new Uint8ClampedArray(width * height * 4);
  const fx = img.width / width;
  const fy = img.height / height;
  const d = img.data;
  for (let y = 0; y < height; y++) {
    const sy0 = y * fy;
    const sy1 = sy0 + fy;
    for (let x = 0; x < width; x++) {
      const sx0 = x * fx;
      const sx1 = sx0 + fx;
      let r = 0;
      let g = 0;
      let b = 0;
      let wsum = 0;
      for (let yy = Math.floor(sy0); yy < Math.min(img.height, Math.ceil(sy1)); yy++) {
        const wy = Math.min(sy1, yy + 1) - Math.max(sy0, yy);
        for (let xx = Math.floor(sx0); xx < Math.min(img.width, Math.ceil(sx1)); xx++) {
          const wgt = wy * (Math.min(sx1, xx + 1) - Math.max(sx0, xx));
          const i = (yy * img.width + xx) * 4;
          r += d[i] * wgt;
          g += d[i + 1] * wgt;
          b += d[i + 2] * wgt;
          wsum += wgt;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = r / wsum;
      out[o + 1] = g / wsum;
      out[o + 2] = b / wsum;
      out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/**
 * The checks on a straightened card. `longSide` is the card's long side in
 * the photo it came from (the warp output size); `minLongSide` can be lowered
 * where the source cannot do better (a live camera stream). `side` picks the
 * blur limit (see the module comment).
 */
/** `img` without a `margin` (share of each dimension) along every edge. */
function innerRgba(img: Rgba, margin: number): Rgba {
  const mx = Math.round(img.width * margin);
  const my = Math.round(img.height * margin);
  const w = img.width - 2 * mx;
  const h = img.height - 2 * my;
  if (w < 8 || h < 8) return img;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y + my) * img.width + mx) * 4;
    out.set(img.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

export function assessCard(
  card: Rgba,
  { minLongSide = QUALITY.minLongSide, side = "front" }: { minLongSide?: number; side?: "front" | "back" } = {}
): CardQuality {
  const small = shrinkRgba(card, ANALYSIS_LONG);
  const g = rgbaToGray(small);
  const blur = blurEffect(median3(g));
  const sharpness = laplacianVariance(g);
  // Inside the card only, as for blur: corners placed a few px outside the
  // card on a white desk or a scan add a strip of clipped background along
  // the edges, which joins the rounded-corner gaps into one blob and would be
  // reported as a reflection on the card.
  const glare = glareShare(innerRgba(small, 0.04));
  const longSide = Math.max(card.width, card.height);
  const issues: QualityIssue[] = [];
  if (longSide < minLongSide) issues.push("small");
  if (blur > (side === "back" ? QUALITY.maxBlurBack : QUALITY.maxBlur)) issues.push("blur");
  if (glare > QUALITY.maxGlare) issues.push("glare");
  return { blur, sharpness, glare, longSide, issues };
}

/**
 * Blur of a small gray card from the live preview (the warp of a ~480-px
 * video thumbnail), at a fixed `long` px. Only gross blur shows at this size
 * — a card held too close to focus, or moving — which is what the live hint
 * is for; the full check runs on the photo itself.
 */
export function liveBlur(cardGray: Gray, long = 320): number {
  const s = analysisSize(cardGray.width, cardGray.height, long);
  const g = s.width === cardGray.width ? cardGray : resizeGrayTo(cardGray, s.width, s.height);
  return blurEffect(median3(g));
}

/**
 * Blur effect of the card `quad` of `g`, straightened to `width` × `height`.
 * For comparing two captures of the same card (the video frame and the
 * camera's still) at the same scale, so content and size cancel out.
 */
export function cardBlurAt(g: Gray, quad: Quad, width: number, height: number): number {
  return blurEffect(median3(warpGray(g, quad, width, height)));
}

/** The still is clearly blurrier than the video frame (both from cardBlurAt at the same size). */
export function stillClearlyBlurrier(still: number, frame: number): boolean {
  return still > frame + QUALITY.stillBlurMargin;
}
