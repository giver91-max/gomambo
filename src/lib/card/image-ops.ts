import type { Gray, GrayF, Rect, Rgba, Rotation } from "./types";

/** Rec. 601 luma, integer maths. */
export function rgbaToGray(rgba: Rgba): Gray {
  const n = rgba.width * rgba.height;
  const out = new Uint8Array(n);
  const d = rgba.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = (77 * d[j] + 150 * d[j + 1] + 29 * d[j + 2] + 128) >> 8;
  }
  return { width: rgba.width, height: rgba.height, data: out };
}

// Area-average (box) resampling weights for one axis: every output pixel
// takes the exact share of each input pixel it covers. Exact for any factor
// ≤ 1, so continuous coordinates scale by outLen / inLen with no offset.
function areaWeights(inLen: number, outLen: number): { start: Int32Array; count: Int32Array; w: Float32Array; maxTaps: number } {
  const f = inLen / outLen;
  const maxTaps = Math.ceil(f) + 2;
  const start = new Int32Array(outLen);
  const count = new Int32Array(outLen);
  const w = new Float32Array(outLen * maxTaps);
  for (let o = 0; o < outLen; o++) {
    const a = o * f;
    const b = Math.min(inLen, (o + 1) * f);
    const i0 = Math.floor(a);
    const i1 = Math.min(inLen - 1, Math.ceil(b) - 1);
    start[o] = i0;
    count[o] = i1 - i0 + 1;
    let sum = 0;
    for (let i = i0; i <= i1; i++) {
      const cov = Math.min(b, i + 1) - Math.max(a, i);
      w[o * maxTaps + (i - i0)] = cov;
      sum += cov;
    }
    for (let k = 0; k < count[o]; k++) w[o * maxTaps + k] /= sum || 1;
  }
  return { start, count, w, maxTaps };
}

/** Area-average resize of one interleaved channel set. `ch` channels per pixel. */
function resizeArea(
  src: ArrayLike<number>,
  sw: number,
  sh: number,
  ch: number,
  dw: number,
  dh: number,
  out: Uint8Array | Uint8ClampedArray
): void {
  const wx = areaWeights(sw, dw);
  const wy = areaWeights(sh, dh);
  const tmp = new Float32Array(dw * sh * ch);
  for (let y = 0; y < sh; y++) {
    const row = y * sw * ch;
    for (let x = 0; x < dw; x++) {
      const s0 = wx.start[x];
      const n = wx.count[x];
      const wo = x * wx.maxTaps;
      for (let c = 0; c < ch; c++) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += src[row + (s0 + k) * ch + c] * wx.w[wo + k];
        tmp[(y * dw + x) * ch + c] = acc;
      }
    }
  }
  const round = out instanceof Uint8ClampedArray ? 0 : 0.5;
  for (let y = 0; y < dh; y++) {
    const s0 = wy.start[y];
    const n = wy.count[y];
    const wo = y * wy.maxTaps;
    for (let x = 0; x < dw; x++) {
      for (let c = 0; c < ch; c++) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += tmp[((s0 + k) * dw + x) * ch + c] * wy.w[wo + k];
        out[(y * dw + x) * ch + c] = acc + round;
      }
    }
  }
}

/** Area-average downscale so the long side is at most `maxSide` (never upscales; returns the input then). */
export function resizeGray(g: Gray, maxSide: number): Gray {
  const s = maxSide / Math.max(g.width, g.height);
  if (s >= 1) return g;
  return resizeGrayTo(g, Math.max(1, Math.round(g.width * s)), Math.max(1, Math.round(g.height * s)));
}

/** Area-average resize to an exact size (for downscaling). */
export function resizeGrayTo(g: Gray, dw: number, dh: number): Gray {
  const out = new Uint8Array(dw * dh);
  resizeArea(g.data, g.width, g.height, 1, dw, dh, out);
  return { width: dw, height: dh, data: out };
}

/** Area-average resize of RGBA to an exact size (for downscaling). */
export function resizeRgbaTo(img: Rgba, dw: number, dh: number): Rgba {
  const out = new Uint8ClampedArray(dw * dh * 4);
  resizeArea(img.data, img.width, img.height, 4, dw, dh, out);
  return { width: dw, height: dh, data: out };
}

export function cropGray(g: Gray, r: Rect): Gray {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(g.width, Math.ceil(r.x + r.width));
  const y1 = Math.min(g.height, Math.ceil(r.y + r.height));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) out.set(g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x0 + w), y * w);
  return { width: w, height: h, data: out };
}

/** 5-tap binomial blur [1 4 6 4 1]/16, separable, edges clamped. */
export function blur5(g: { width: number; height: number; data: ArrayLike<number> }): GrayF {
  const { width: w, height: h, data } = g;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = x < 2 ? 0 : x - 2;
      const xm1 = x < 1 ? 0 : x - 1;
      const xp1 = x + 1 >= w ? w - 1 : x + 1;
      const xp2 = x + 2 >= w ? w - 1 : x + 2;
      tmp[r + x] =
        (data[r + xm2] + 4 * data[r + xm1] + 6 * data[r + x] + 4 * data[r + xp1] + data[r + xp2]) / 16;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = (y < 2 ? 0 : y - 2) * w;
    const ym1 = (y < 1 ? 0 : y - 1) * w;
    const y0 = y * w;
    const yp1 = (y + 1 >= h ? h - 1 : y + 1) * w;
    const yp2 = (y + 2 >= h ? h - 1 : y + 2) * w;
    for (let x = 0; x < w; x++) {
      out[y0 + x] = (tmp[ym2 + x] + 4 * tmp[ym1 + x] + 6 * tmp[y0 + x] + 4 * tmp[yp1 + x] + tmp[yp2 + x]) / 16;
    }
  }
  return { width: w, height: h, data: out };
}

export type Gradients = {
  width: number;
  height: number;
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
};

/** 3×3 Sobel; borders are zero. gx > 0 where the image gets brighter to the right. */
export function sobel(g: { width: number; height: number; data: ArrayLike<number> }): Gradients {
  const { width: w, height: h, data: d } = g;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = d[i - w - 1];
      const b = d[i - w];
      const c = d[i - w + 1];
      const l = d[i - 1];
      const r = d[i + 1];
      const e = d[i + w - 1];
      const f = d[i + w];
      const k = d[i + w + 1];
      const sx = c + 2 * r + k - (a + 2 * l + e);
      const sy = e + 2 * f + k - (a + 2 * b + c);
      gx[i] = sx;
      gy[i] = sy;
      mag[i] = Math.sqrt(sx * sx + sy * sy);
    }
  }
  return { width: w, height: h, gx, gy, mag };
}

/** The value at quantile q (0–1) of a non-negative array, by histogram. */
export function quantile(values: Float32Array, q: number, cap = 2048): number {
  const hist = new Uint32Array(cap + 1);
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    hist[v >= cap ? cap : v | 0]++;
    n++;
  }
  const target = q * n;
  let acc = 0;
  for (let b = 0; b <= cap; b++) {
    acc += hist[b];
    if (acc >= target) return b;
  }
  return cap;
}

/** Bilinear sample of a gray image at continuous coordinates (pixel centres at i + 0.5); edges clamped. */
export function sampleGray(g: { width: number; height: number; data: ArrayLike<number> }, x: number, y: number): number {
  const u = Math.min(g.width - 1, Math.max(0, x - 0.5));
  const v = Math.min(g.height - 1, Math.max(0, y - 0.5));
  let x0 = u | 0;
  let y0 = v | 0;
  if (x0 >= g.width - 1) x0 = Math.max(0, g.width - 2);
  if (y0 >= g.height - 1) y0 = Math.max(0, g.height - 2);
  const ax = g.width > 1 ? u - x0 : 0;
  const ay = g.height > 1 ? v - y0 : 0;
  const i = y0 * g.width + x0;
  const d = g.data;
  const x1 = g.width > 1 ? 1 : 0;
  const y1 = g.height > 1 ? g.width : 0;
  return (
    (d[i] * (1 - ax) + d[i + x1] * ax) * (1 - ay) + (d[i + y1] * (1 - ax) + d[i + y1 + x1] * ax) * ay
  );
}

/** The image turned clockwise by `rot`. */
export function rotateGray(g: Gray, rot: Rotation): Gray {
  if (rot === 0) return g;
  const { width: w, height: h, data } = g;
  const W = rot === 180 ? w : h;
  const H = rot === 180 ? h : w;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx: number;
      let ny: number;
      if (rot === 90) {
        nx = h - 1 - y;
        ny = x;
      } else if (rot === 180) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else {
        nx = y;
        ny = w - 1 - x;
      }
      out[ny * W + nx] = data[y * w + x];
    }
  }
  return { width: W, height: H, data: out };
}

function ncc(a: Uint8Array, b: Uint8Array): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= a.length;
  mb /= b.length;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  const den = Math.sqrt(saa * sbb);
  return den > 1e-9 ? sab / den : 0;
}

/** Which way round an image stands: 1 landscape, −1 portrait, 0 (nearly) square. */
function standing(g: { width: number; height: number }): number {
  const a = Math.log(g.width / g.height);
  return Math.abs(a) < 0.05 ? 0 : a > 0 ? 1 : -1;
}

/**
 * How far a still from the camera must be turned clockwise to stand like the
 * live video (Chrome on Android can return takePhoto() in sensor
 * orientation), or null when that cannot be told — the caller then keeps the
 * video frame. Each rotation of the still is cropped to the video's field of
 * view (a centred crop with the video's aspect) and compared with the video
 * frame by normalised cross-correlation on a ~48-px thumbnail.
 *
 * The decision goes in two steps, because the scene the camera screen asks
 * for — a card in the middle of a plain table — looks almost the same turned
 * by a half turn, so 90° and 270° (or 0° and 180°) often score within a hair
 * of each other while the two classes are far apart:
 *
 * 1. The class: upright {0, 180} or sideways {90, 270}. A still standing the
 *    other way round than the video (portrait against landscape) can only be
 *    sideways; when its scores clearly say otherwise, or nothing correlates,
 *    the answer is null — never 0, which would map the live corners across a
 *    portrait/landscape mismatch. A still standing like the video is upright
 *    unless the sideways class wins by `margin`, which contradicts its shape
 *    and is null too (a square still has no shape to go by and takes the
 *    winning class). When nothing correlates at all, the still's own (EXIF)
 *    orientation is trusted: 0.
 * 2. Within the class, the higher score, without a margin: the class margin
 *    already said the turn is real, and a margin here sent every half turn
 *    of a centred card back as 0 (measured on noisy synthetic frames: 10 of
 *    56 half turns wrong with a margin, none without, and no upright still
 *    turned by mistake).
 */
export function pickStillRotation(
  videoThumb: Gray,
  stillThumb: Gray,
  { margin = 0.1, minScore = 0.3, side = 48 }: { margin?: number; minScore?: number; side?: number } = {}
): Rotation | null {
  const vAspect = videoThumb.width / videoThumb.height;
  const tw = vAspect >= 1 ? side : Math.max(4, Math.round(side * vAspect));
  const th = vAspect >= 1 ? Math.max(4, Math.round(side / vAspect)) : side;
  const v = resizeGrayTo(videoThumb, tw, th).data;
  const score: Record<Rotation, number> = { 0: -1, 90: -1, 180: -1, 270: -1 };
  for (const rot of [0, 90, 180, 270] as Rotation[]) {
    const r = rotateGray(stillThumb, rot);
    // Centred crop of the rotated still with the video's aspect ("contain").
    let cw = r.width;
    let ch = cw / vAspect;
    if (ch > r.height) {
      ch = r.height;
      cw = ch * vAspect;
    }
    const crop = cropGray(r, { x: (r.width - cw) / 2, y: (r.height - ch) / 2, width: cw, height: ch });
    if (crop.width < tw / 2 || crop.height < th / 2) continue;
    score[rot] = ncc(v, resizeGrayTo(crop, tw, th).data);
  }
  const upright = Math.max(score[0], score[180]);
  const sideways = Math.max(score[90], score[270]);
  const quarter: Rotation = score[90] >= score[270] ? 90 : 270;
  const sv = standing(videoThumb);
  const ss = standing(stillThumb);
  if (sv !== 0 && ss !== 0 && sv !== ss) {
    if (sideways < minScore || upright - sideways >= margin) return null;
    return quarter;
  }
  if (Math.max(upright, sideways) < minScore) return 0;
  if (sideways - upright >= margin) return sv === 0 || ss === 0 ? quarter : null;
  return score[180] > score[0] ? 180 : 0;
}
