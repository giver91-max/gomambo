import type { Gray, Pt, Quad, Rgba } from "./types";

/** A 3×3 projective transform, row-major. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

function normaliser(pts: readonly Pt[]): { T: Mat3; out: Pt[] } {
  // Hartley: centroid to the origin, mean distance √2. Keeps the 8×8 system
  // well conditioned whether the points are 0–1 or 0–4000.
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p.x - cx, p.y - cy);
  d /= pts.length;
  const s = d > 1e-12 ? Math.SQRT2 / d : 1;
  return {
    T: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1],
    out: pts.map((p) => ({ x: s * (p.x - cx), y: s * (p.y - cy) })),
  };
}

export function mulH(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return r;
}

export function invertH(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return null;
  const inv = 1 / det;
  return [
    A * inv,
    -(b * i - c * h) * inv,
    (b * f - c * e) * inv,
    B * inv,
    (a * i - c * g) * inv,
    -(a * f - c * d) * inv,
    C * inv,
    -(a * h - b * g) * inv,
    (a * e - b * d) * inv,
  ];
}

/** Solves A·x = b in place (Gaussian elimination, partial pivoting). Null when singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    if (piv !== col) {
      [A[piv], A[col]] = [A[col], A[piv]];
      [b[piv], b[col]] = [b[col], b[piv]];
    }
    const p = A[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / p;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[r][k] -= f * A[col][k];
      b[r] -= f * b[col];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

/**
 * The homography H with H·from[i] ≅ to[i] for four point pairs. Solved on
 * Hartley-normalised points by 8×8 elimination with h33 = 1. Null for a
 * degenerate configuration (three collinear points).
 */
export function solveHomography(from: readonly Pt[], to: readonly Pt[]): Mat3 | null {
  if (from.length !== 4 || to.length !== 4) return null;
  const nf = normaliser(from);
  const nt = normaliser(to);
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = nf.out[i];
    const { x: u, y: v } = nt.out[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  const Hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const Tinv = invertH(nt.T);
  if (!Tinv) return null;
  const H = mulH(mulH(Tinv, Hn), nf.T);
  const s = H[8];
  if (Math.abs(s) < 1e-300) return null;
  return H.map((v) => v / s) as Mat3;
}

export function applyH(H: Mat3, p: Pt): Pt {
  const z = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / z, y: (H[3] * p.x + H[4] * p.y + H[5]) / z };
}

function outputToQuad(q: Quad, outW: number, outH: number): Mat3 | null {
  return solveHomography(
    [
      { x: 0, y: 0 },
      { x: outW, y: 0 },
      { x: outW, y: outH },
      { x: 0, y: outH },
    ],
    q
  );
}

/**
 * Perspective-warps the quadrilateral `q` of `src` (corners in output order
 * TL, TR, BR, BL) onto an upright outW × outH image. Bilinear sampling,
 * stepped along each row so there is one division per pixel; pixels that
 * fall outside the source come out white (JPEG has no transparency and white
 * is what a scanner would show).
 */
export function warpRgba(src: Rgba, q: Quad, outW: number, outH: number): Rgba {
  const W = Math.max(1, Math.round(outW));
  const Hh = Math.max(1, Math.round(outH));
  const out = new Uint8ClampedArray(W * Hh * 4);
  const H = outputToQuad(q, W, Hh);
  if (!H) {
    out.fill(255);
    return { width: W, height: Hh, data: out };
  }
  const sw = src.width;
  const sh = src.height;
  const sd = src.data;
  const maxX = sw - 1;
  const maxY = sh - 1;
  let o = 0;
  for (let y = 0; y < Hh; y++) {
    const yc = y + 0.5;
    let X = H[0] * 0.5 + H[1] * yc + H[2];
    let Y = H[3] * 0.5 + H[4] * yc + H[5];
    let Z = H[6] * 0.5 + H[7] * yc + H[8];
    for (let x = 0; x < W; x++, o += 4) {
      const iz = 1 / Z;
      const u = X * iz - 0.5;
      const v = Y * iz - 0.5;
      X += H[0];
      Y += H[3];
      Z += H[6];
      if (!(u >= -0.5 && v >= -0.5 && u <= maxX + 0.5 && v <= maxY + 0.5)) {
        out[o] = 255;
        out[o + 1] = 255;
        out[o + 2] = 255;
        out[o + 3] = 255;
        continue;
      }
      const uc = u < 0 ? 0 : u > maxX ? maxX : u;
      const vc = v < 0 ? 0 : v > maxY ? maxY : v;
      let x0 = uc | 0;
      let y0 = vc | 0;
      if (x0 >= maxX) x0 = Math.max(0, maxX - 1);
      if (y0 >= maxY) y0 = Math.max(0, maxY - 1);
      const ax = sw > 1 ? uc - x0 : 0;
      const ay = sh > 1 ? vc - y0 : 0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = sw > 1 ? i00 + 4 : i00;
      const i01 = sh > 1 ? i00 + sw * 4 : i00;
      const i11 = sw > 1 ? i01 + 4 : i01;
      const w00 = (1 - ax) * (1 - ay);
      const w10 = ax * (1 - ay);
      const w01 = (1 - ax) * ay;
      const w11 = ax * ay;
      // Uint8ClampedArray rounds on its own.
      out[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      out[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      out[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      out[o + 3] = 255;
    }
  }
  return { width: W, height: Hh, data: out };
}

/** warpRgba for 8-bit luma. */
export function warpGray(src: Gray, q: Quad, outW: number, outH: number): Gray {
  const W = Math.max(1, Math.round(outW));
  const Hh = Math.max(1, Math.round(outH));
  const out = new Uint8Array(W * Hh);
  const H = outputToQuad(q, W, Hh);
  if (!H) {
    out.fill(255);
    return { width: W, height: Hh, data: out };
  }
  const sw = src.width;
  const sh = src.height;
  const sd = src.data;
  const maxX = sw - 1;
  const maxY = sh - 1;
  let o = 0;
  for (let y = 0; y < Hh; y++) {
    const yc = y + 0.5;
    let X = H[0] * 0.5 + H[1] * yc + H[2];
    let Y = H[3] * 0.5 + H[4] * yc + H[5];
    let Z = H[6] * 0.5 + H[7] * yc + H[8];
    for (let x = 0; x < W; x++, o++) {
      const iz = 1 / Z;
      const u = X * iz - 0.5;
      const v = Y * iz - 0.5;
      X += H[0];
      Y += H[3];
      Z += H[6];
      if (!(u >= -0.5 && v >= -0.5 && u <= maxX + 0.5 && v <= maxY + 0.5)) {
        out[o] = 255;
        continue;
      }
      const uc = u < 0 ? 0 : u > maxX ? maxX : u;
      const vc = v < 0 ? 0 : v > maxY ? maxY : v;
      let x0 = uc | 0;
      let y0 = vc | 0;
      if (x0 >= maxX) x0 = Math.max(0, maxX - 1);
      if (y0 >= maxY) y0 = Math.max(0, maxY - 1);
      const ax = sw > 1 ? uc - x0 : 0;
      const ay = sh > 1 ? vc - y0 : 0;
      const i00 = y0 * sw + x0;
      const i10 = sw > 1 ? i00 + 1 : i00;
      const i01 = sh > 1 ? i00 + sw : i00;
      const i11 = sw > 1 ? i01 + 1 : i01;
      out[o] =
        sd[i00] * (1 - ax) * (1 - ay) +
        sd[i10] * ax * (1 - ay) +
        sd[i01] * (1 - ax) * ay +
        sd[i11] * ax * ay +
        0.5;
    }
  }
  return { width: W, height: Hh, data: out };
}
