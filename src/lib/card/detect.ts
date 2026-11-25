import type { Gray, Pt, Quad, Rect } from "./types";
import type { Gradients } from "./image-ops";
import { blur5, quantile, sampleGray, sobel } from "./image-ops";
import {
  CARD_ASPECT,
  centroid,
  dist,
  interiorAngles,
  isConvex,
  lineIntersect,
  orderQuad,
  quadArea,
  quadContains,
  sideAspect,
  sideLengths,
} from "./geometry";

/**
 * Finding an ID-1 card in a photo, in plain TypeScript.
 *
 * Edges (blur + Sobel) → a Hough transform that only lets each edge pixel
 * vote near its own gradient direction, and only when the brightness really
 * steps across it (the flanks of thin lines — the table rules on the back,
 * glyph strokes, plank seams — stay silent) → peaks, kept per angle band so the
 * long straight lines of a table (plank seams, grain) cannot crowd out the
 * card's short sides → every pair of near-parallel lines combined with every
 * roughly perpendicular pair into a quadrilateral → cheap geometric checks
 * (convex, angles, ID-1-ish aspect, area) → edge support measured along each
 * side → score → choice. `refineQuad` then fits each side to sub-pixel edge
 * positions on a sharper copy of the image.
 *
 * `guided`: the live camera. The input is the guide frame plus 25 % padding
 * and the card is expected roughly in the frame, roughly level — from 0.35×
 * the frame's area up to the whole padded region (2.25×): a card held too
 * close must still be found, so the camera can say "Odsuń telefon" instead
 * of "no card" (liveFit in geometry.ts calls it big above 1.12×).
 * `full`: a photo with no frame (a file, the native camera, a still): the card
 * can be anywhere, any size from 1.5 % of the image, at any angle. When the
 * whole-image pass finds nothing — typically a small card on a busy table,
 * whose edges lose the Hough vote to the table's long lines — overlapping
 * windows are searched one by one. The winner is then checked for being only
 * a part of a card (the photo, a block of the category table): grown to the
 * card around it when that is found, reported as nothing found when the card
 * runs off the photo (see enclosure).
 */

export type DetectOptions =
  | { mode: "guided"; frame: Rect; refine?: boolean }
  | { mode: "full"; prior?: Quad | null; refine?: boolean };

export type Detection = {
  /** [TL, TR, BR, BL] in the input image's coordinates. */
  quad: Quad;
  score: number;
  /** Share of edge samples found along each side (0–1). */
  support: number[];
  minSupport: number;
  /** Mean share of samples whose edge step has the side's majority sign. */
  polarity: number;
  refined: boolean;
};

type EdgeMap = Gradients & { T: number; Ts: number; Tv: number; blur: Float32Array };

type Line = { theta: number; rho: number; votes: number; nx: number; ny: number; c: number };

type Pair = { a: number; b: number; theta: number; votes: number };

type Candidate = {
  pts: Pt[];
  score: number;
  support: number[];
  minSupport: number;
  polarity: number;
  area: number;
};

const COS = new Float64Array(180);
const SIN = new Float64Array(180);
for (let t = 0; t < 180; t++) {
  COS[t] = Math.cos((t * Math.PI) / 180);
  SIN[t] = Math.sin((t * Math.PI) / 180);
}
const VOTE_W = [0.5, 0.75, 1, 0.75, 0.5];
const COS15 = Math.cos((15 * Math.PI) / 180);

/** Tunables, exported for the tests and the dev page. */
export const DETECT = {
  guidedMaxSide: 480,
  fullMaxSide: 800,
  edgeQuantile: 0.88,
  voteQuantile: 0.8,
  minEdge: 12,
  peakFrac: 0.06,
  peakFloor: 0.015,
  nmsTheta: 4,
  nmsRho: 6,
  guidedPeaks: 28,
  guidedPerAxis: 14,
  guidedAxisTol: 20,
  fullPeaks: 80,
  fullPerBand: 10,
  pairMaxDTheta: 12,
  maxPairs: 260,
  maxQuads: 3000,
  minAngle: 60,
  maxAngle: 120,
  minAspect: 1.3,
  maxAspect: 1.95,
  // Card area as a share of the guide frame's: up to the whole padded region
  // (1.5² = 2.25), so a card held too close is still found and called big;
  // down to a card under half the frame's width, so one held too far is
  // found and called small ("Przybliż telefon") instead of not seen at all.
  guidedAreaMin: 0.2,
  guidedAreaMax: 2.25,
  guidedMaxSpacing: 1.6,
  fullAreaMin: 0.015,
  fullAreaMax: 0.98,
  samplesPerSide: 40,
  sampleSpan: 0.84,
  minSupport: 0.45,
  minScore: 0.3,
  nestedRatio: 0.85,
  nestedRatioFar: 0.7,
  nestedMinGrowth: 1.3,
  nestedMaxGrowth: 9,
  nestedStrongSupport: 0.6,
  nestedRatioStrong: 0.45,
  windowBelow: 0.7,
  voteStep: 0.15,
  minTexture: 0.05,
  // Part-of-a-card check (enclosure): samples and share with a step along a
  // line; nearest outer edge looked for (px, and × the quad's size across the
  // side) and how far the card's far edge may be; how alike two steps must
  // be to be the same boundary; the smallest step that counts as an edge.
  enclosureSamples: 24,
  enclosureSupport: 0.6,
  enclosureMinGap: 7,
  enclosureNear: 0.6,
  enclosureFar: 3,
  enclosureStepRatio: 1.5,
  enclosureMinStep: 16,
} as const;

function edgeMap(g: Gray): EdgeMap {
  const b = blur5(g);
  const s = sobel(b);
  const T = Math.max(DETECT.minEdge, quantile(s.mag, DETECT.edgeQuantile));
  // Voting can afford a lower bar than T because only real steps vote: on a
  // light table the card's own edge is far weaker than the ink printed on it.
  const Tv = Math.min(T, Math.max(DETECT.minEdge, quantile(s.mag, DETECT.voteQuantile)));
  return { ...s, T, Ts: Math.max(6, 0.5 * T), Tv, blur: b.data };
}

function nearAxis(theta: number, tol: number): boolean {
  return theta <= tol || theta >= 180 - tol || Math.abs(theta - 90) <= tol;
}

type HoughOpts = { guided: boolean; maxPeaks: number; perGroup: number };

/** Hough lines from the edge pixels inside `win`, with ρ measured from the window's centre. */
function houghLines(e: EdgeMap, win: Rect, o: HoughOpts): Line[] {
  const { width: w, gx, gy, mag, T, Tv } = e;
  const x0 = Math.max(1, Math.floor(win.x));
  const y0 = Math.max(1, Math.floor(win.y));
  const x1 = Math.min(e.width - 1, Math.ceil(win.x + win.width));
  const y1 = Math.min(e.height - 1, Math.ceil(win.y + win.height));
  const cx = win.x + win.width / 2;
  const cy = win.y + win.height / 2;
  const D = Math.ceil(Math.hypot(win.width, win.height) / 2) + 3;
  const nR = 2 * D + 1;
  const acc = new Float32Array(180 * nR);
  const cap = 4 * T;
  const axisTol = DETECT.guidedAxisTol + 2;
  const { blur } = e;
  const h = e.height;
  const stepMin = Math.max(5, DETECT.voteStep * T);
  for (let y = y0; y < y1; y++) {
    const py = y + 0.5 - cy;
    for (let x = x0; x < x1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < Tv) continue;
      // Only a real brightness step votes: along the gradient the image must
      // get brighter ahead of the pixel and darker behind it, and stay so 3
      // and 5 px away. The flanks of a thin dark line (a table rule on the
      // back of the licence, a glyph stroke, a plank seam) turn bright again
      // within a few pixels and stay silent, so they cannot crowd the card's
      // own sides out of the peaks.
      const ux = gx[i] / m;
      const uy = gy[i] / m;
      const ax = Math.round(x + 3 * ux);
      const ay = Math.round(y + 3 * uy);
      const bx = Math.round(x - 3 * ux);
      const by = Math.round(y - 3 * uy);
      const ax5 = Math.round(x + 5 * ux);
      const ay5 = Math.round(y + 5 * uy);
      const bx5 = Math.round(x - 5 * ux);
      const by5 = Math.round(y - 5 * uy);
      if (ax5 < 0 || ay5 < 0 || bx5 < 0 || by5 < 0 || ax5 >= w || bx5 >= w || ay5 >= h || by5 >= h) continue;
      const here = blur[i];
      const ahead = blur[ay * w + ax] - here;
      const behind = here - blur[by * w + bx];
      const step = ahead + behind;
      if (step < stepMin || ahead < 0.1 * step || behind < 0.1 * step) continue;
      if (blur[ay5 * w + ax5] - here < 0.1 * step || here - blur[by5 * w + bx5] < 0.1 * step) continue;
      let ang = (Math.atan2(gy[i], gx[i]) * 180) / Math.PI;
      if (ang < 0) ang += 180;
      let t0 = Math.round(ang);
      if (t0 >= 180) t0 -= 180;
      if (o.guided && !nearAxis(t0, axisTol)) continue;
      const wgt = m > cap ? cap : m;
      const px = x + 0.5 - cx;
      for (let k = -2; k <= 2; k++) {
        let t = t0 + k;
        if (t < 0) t += 180;
        else if (t >= 180) t -= 180;
        const r = Math.round(px * COS[t] + py * SIN[t]) + D;
        acc[t * nR + r] += wgt * VOTE_W[k + 2];
      }
    }
  }

  // 3×3 [1 2 1] smoothing. θ wraps: (−1, ρ) is (179, −ρ).
  const tmp = new Float32Array(180 * nR);
  for (let t = 0; t < 180; t++) {
    const row = t * nR;
    for (let r = 1; r < nR - 1; r++) tmp[row + r] = acc[row + r - 1] + 2 * acc[row + r] + acc[row + r + 1];
  }
  const S = new Float32Array(180 * nR);
  let maxS = 0;
  for (let t = 0; t < 180; t++) {
    const tp = t === 0 ? 179 : t - 1;
    const tn = t === 179 ? 0 : t + 1;
    const flipP = t === 0;
    const flipN = t === 179;
    for (let r = 1; r < nR - 1; r++) {
      const rp = flipP ? nR - 1 - r : r;
      const rn = flipN ? nR - 1 - r : r;
      const v = tmp[tp * nR + rp] + 2 * tmp[t * nR + r] + tmp[tn * nR + rn];
      S[t * nR + r] = v;
      if (v > maxS) maxS = v;
    }
  }
  if (maxS <= 0) return [];
  // The peak threshold is relative to the strongest line in the same angle
  // band (or, guided, the same axis), with a low global floor. A global
  // threshold let a table's long grain lines (8–10× the votes of a small
  // card's short side) hide every line at any other angle.
  const groupOf = (t: number) => (o.guided ? (Math.abs(t - 90) <= DETECT.guidedAxisTol + 2 ? 1 : 0) : Math.floor(t / 15));
  const groupMax = new Float32Array(12);
  for (let t = 0; t < 180; t++) {
    let m = 0;
    for (let r = 0; r < nR; r++) if (S[t * nR + r] > m) m = S[t * nR + r];
    const gI = groupOf(t);
    if (m > groupMax[gI]) groupMax[gI] = m;
  }
  const floor = DETECT.peakFloor * maxS;

  // Local maxima.
  const cand: number[] = [];
  for (let t = 0; t < 180; t++) {
    if (o.guided && !nearAxis(t, DETECT.guidedAxisTol)) continue;
    const minV = Math.max(floor, DETECT.peakFrac * groupMax[groupOf(t)]);
    const tp = t === 0 ? 179 : t - 1;
    const tn = t === 179 ? 0 : t + 1;
    for (let r = 2; r < nR - 2; r++) {
      const v = S[t * nR + r];
      if (v < minV) continue;
      if (v < S[t * nR + r - 1] || v <= S[t * nR + r + 1]) continue;
      const rp = t === 0 ? nR - 1 - r : r;
      const rn = t === 179 ? nR - 1 - r : r;
      let ok = true;
      for (let d = -1; d <= 1 && ok; d++) {
        if (v < S[tp * nR + rp + (t === 0 ? -d : d)] || v <= S[tn * nR + rn + (t === 179 ? -d : d)]) ok = false;
      }
      if (ok) cand.push(t * nR + r);
    }
  }
  cand.sort((a, b) => S[b] - S[a]);

  const accepted: { t: number; r: number }[] = [];
  const groupCount = new Map<number, number>();
  const lines: Line[] = [];
  // Two peaks are the same line only if they stay close across the whole
  // window: a plank seam 5 px and 3° off the card's edge parts from it by
  // 25 px at the ends of an 800-px photo, and must not suppress it.
  const sameLine = (dt: number, dr: number) =>
    dt <= DETECT.nmsTheta &&
    dr <= DETECT.nmsRho &&
    dr + D * Math.sin((dt * Math.PI) / 180) <= 2.5 * DETECT.nmsRho;
  for (const idx of cand) {
    if (accepted.length >= o.maxPeaks) break;
    const t = Math.floor(idx / nR);
    const r = idx - t * nR;
    let sup = false;
    for (const p of accepted) {
      const dt = Math.abs(t - p.t);
      if (sameLine(dt, Math.abs(r - p.r)) || sameLine(180 - dt, Math.abs(r - (nR - 1 - p.r)))) {
        sup = true;
        break;
      }
    }
    if (sup) continue;
    const group = groupOf(t);
    const gc = groupCount.get(group) ?? 0;
    if (gc >= o.perGroup) continue;
    groupCount.set(group, gc + 1);
    accepted.push({ t, r });

    // Sub-bin position by parabola through the smoothed neighbours.
    const v = S[idx];
    const vr0 = S[idx - 1];
    const vr1 = S[idx + 1];
    const denR = vr0 - 2 * v + vr1;
    const dr = denR < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (vr0 - vr1)) / denR)) : 0;
    const tp = t === 0 ? 179 : t - 1;
    const tn = t === 179 ? 0 : t + 1;
    const vt0 = S[tp * nR + (t === 0 ? nR - 1 - r : r)];
    const vt1 = S[tn * nR + (t === 179 ? nR - 1 - r : r)];
    const denT = vt0 - 2 * v + vt1;
    const dt = denT < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (vt0 - vt1)) / denT)) : 0;
    const theta = t + dt;
    const rho = r - D + dr;
    const th = (theta * Math.PI) / 180;
    const nx = Math.cos(th);
    const ny = Math.sin(th);
    lines.push({ theta, rho, votes: v, nx, ny, c: rho + nx * cx + ny * cy });
  }
  return lines;
}

function intersect(a: Line, b: Line): Pt | null {
  const det = a.nx * b.ny - a.ny * b.nx;
  if (Math.abs(det) < 1e-6) return null;
  return { x: (a.c * b.ny - a.ny * b.c) / det, y: (a.nx * b.c - a.c * b.nx) / det };
}

type SideStat = { hits: number; pos: number; neg: number; stepSum: number };

/**
 * Edge evidence along A→B (relative to the normal (nx, ny)) at `n` samples
 * between the fractions t0 and t1 of the segment. A sample counts when,
 * within ±2 px across the line, there is a strong edge pointing across it
 * (within 15°) AND the brightness really steps from one side of the line to
 * the other (±3 px): a thin dark line — a plank seam, a crack, a cable — has
 * strong edges but no step, and must not pass for the side of a card.
 */
function edgeHits(
  e: EdgeMap,
  A: Pt,
  B: Pt,
  nx: number,
  ny: number,
  t0: number,
  t1: number,
  n: number,
  minStep = 0
): SideStat {
  const { width: w, height: h, gx, gy, mag, Ts, blur } = e;
  const stepMin = Math.max(5, 0.15 * e.T, minStep);
  let hits = 0;
  let pos = 0;
  let neg = 0;
  let stepSum = 0;
  for (let k = 0; k < n; k++) {
    const s = t0 + ((t1 - t0) * (k + 0.5)) / n;
    const px = A.x + s * (B.x - A.x);
    const py = A.y + s * (B.y - A.y);
    const ox = Math.floor(px + 3 * nx);
    const oy = Math.floor(py + 3 * ny);
    const ix = Math.floor(px - 3 * nx);
    const iy = Math.floor(py - 3 * ny);
    if (ox < 0 || oy < 0 || ox >= w || oy >= h || ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
    const step = blur[oy * w + ox] - blur[iy * w + ix];
    if (Math.abs(step) < stepMin) continue;
    let best = 0;
    let sign = 0;
    for (let d = -2; d <= 2; d++) {
      const xi = Math.floor(px + d * nx);
      const yi = Math.floor(py + d * ny);
      if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
      const i = yi * w + xi;
      const m = mag[i];
      if (m < Ts || m <= best) continue;
      const dot = gx[i] * nx + gy[i] * ny;
      if (Math.abs(dot) < COS15 * m) continue;
      best = m;
      sign = dot > 0 ? 1 : -1;
    }
    if (best > 0 && sign * step > 0) {
      hits++;
      stepSum += Math.abs(step);
      if (sign > 0) pos++;
      else neg++;
    }
  }
  return { hits, pos, neg, stepSum };
}

function sideSupport(e: EdgeMap, A: Pt, B: Pt, nx: number, ny: number): SideStat {
  const span = DETECT.sampleSpan;
  return edgeHits(e, A, B, nx, ny, (1 - span) / 2, (1 + span) / 2, DETECT.samplesPerSide);
}

/**
 * How much the side's line carries on past the corners (0–1). A card's side
 * ends at its corners; a plank seam, a table edge or a long grain line that
 * merely passes along the card does not. Only steps at least half as strong
 * as the side's own count: the faint grain that runs on along every side of
 * a card lying with the grain is not the card's edge carrying on.
 */
function sideOverrun(e: EdgeMap, A: Pt, B: Pt, nx: number, ny: number, sign: number, step: number): number {
  const a = edgeHits(e, A, B, nx, ny, -0.3, -0.06, 12, 0.5 * step);
  const b = edgeHits(e, A, B, nx, ny, 1.06, 1.3, 12, 0.5 * step);
  // Only steps of the side's own polarity: wood grain steps both ways.
  return (sign > 0 ? a.pos + b.pos : a.neg + b.neg) / 24;
}

/** Share of interior sample points (inner 70 %) that sit on an edge: text, a photo, a pattern. */
function interiorTexture(e: EdgeMap, pts: Pt[]): number {
  const { width: w, height: h, mag, Ts } = e;
  let on = 0;
  let n = 0;
  for (let j = 0; j < 8; j++) {
    const v = 0.15 + (0.7 * (j + 0.5)) / 8;
    for (let i = 0; i < 12; i++) {
      const u = 0.15 + (0.7 * (i + 0.5)) / 12;
      const tx = pts[0].x + u * (pts[1].x - pts[0].x);
      const ty = pts[0].y + u * (pts[1].y - pts[0].y);
      const bx = pts[3].x + u * (pts[2].x - pts[3].x);
      const by = pts[3].y + u * (pts[2].y - pts[3].y);
      const x = Math.floor(tx + v * (bx - tx));
      const y = Math.floor(ty + v * (by - ty));
      n++;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue;
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m = Math.max(m, mag[(y + dy) * w + x + dx]);
      if (m >= Ts) on++;
    }
  }
  return n ? on / n : 0;
}

type QuadSearch = {
  bounds: Rect; // corners must lie inside this (with tolerance)
  boundsTol: number;
  areaMin: number; // px²
  areaMax: number;
  minSpacing: number;
  maxSpacing: number;
  centre: Pt | null;
  centreNorm: number;
  centreSigma2: number;
};

function searchQuads(e: EdgeMap, lines: Line[], s: QuadSearch): Candidate[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i];
      const b = lines[j];
      let dth = Math.abs(a.theta - b.theta);
      let flipped = false;
      if (dth > 90) {
        dth = 180 - dth;
        flipped = true;
      }
      if (dth > DETECT.pairMaxDTheta) continue;
      const sp = Math.abs(a.rho - (flipped ? -b.rho : b.rho));
      if (sp < s.minSpacing || sp > s.maxSpacing) continue;
      let tb = b.theta;
      if (flipped) tb += a.theta > b.theta ? 180 : -180;
      let th = (a.theta + tb) / 2;
      if (th < 0) th += 180;
      if (th >= 180) th -= 180;
      pairs.push({ a: i, b: j, theta: th, votes: a.votes + b.votes });
    }
  }
  pairs.sort((p, q) => q.votes - p.votes);
  if (pairs.length > DETECT.maxPairs) pairs.length = DETECT.maxPairs;

  type Raw = { p: number; q: number; pts: Pt[]; votes: number; area: number };
  const raws: Raw[] = [];
  const bx0 = s.bounds.x - s.boundsTol;
  const by0 = s.bounds.y - s.boundsTol;
  const bx1 = s.bounds.x + s.bounds.width + s.boundsTol;
  const by1 = s.bounds.y + s.bounds.height + s.boundsTol;
  for (let pi = 0; pi < pairs.length; pi++) {
    const P = pairs[pi];
    for (let qi = pi + 1; qi < pairs.length; qi++) {
      const Q = pairs[qi];
      let d = Math.abs(P.theta - Q.theta);
      if (d > 90) d = 180 - d;
      if (d < 90 - 30) continue;
      if (P.a === Q.a || P.a === Q.b || P.b === Q.a || P.b === Q.b) continue;
      const la = lines[P.a];
      const lb = lines[P.b];
      const lc = lines[Q.a];
      const ld = lines[Q.b];
      const c0 = intersect(la, lc);
      const c1 = intersect(la, ld);
      const c2 = intersect(lb, ld);
      const c3 = intersect(lb, lc);
      if (!c0 || !c1 || !c2 || !c3) continue;
      const pts = [c0, c1, c2, c3];
      let inside = true;
      for (const p of pts) {
        if (p.x < bx0 || p.y < by0 || p.x > bx1 || p.y > by1) {
          inside = false;
          break;
        }
      }
      if (!inside || !isConvex(pts)) continue;
      const area = quadArea(pts);
      if (area < s.areaMin || area > s.areaMax) continue;
      const angles = interiorAngles(pts);
      if (angles.some((x) => x < DETECT.minAngle || x > DETECT.maxAngle)) continue;
      const asp = sideAspect(pts as Quad);
      if (asp < DETECT.minAspect || asp > DETECT.maxAspect) continue;
      raws.push({ p: pi, q: qi, pts, votes: P.votes + Q.votes, area });
    }
  }
  raws.sort((x, y) => y.votes - x.votes);
  if (raws.length > DETECT.maxQuads) raws.length = DETECT.maxQuads;

  // Side evidence depends on the line and the two lines that cut it; cache it.
  const cache = new Map<number, SideStat>();
  const nP = pairs.length;
  const side = (lineIdx: number, pairIdx: number, A: Pt, B: Pt): SideStat => {
    const key = lineIdx * (nP + 1) + pairIdx;
    let st = cache.get(key);
    if (!st) {
      const l = lines[lineIdx];
      st = sideSupport(e, A, B, l.nx, l.ny);
      cache.set(key, st);
    }
    return st;
  };

  const out: Candidate[] = [];
  const n = DETECT.samplesPerSide;
  for (const r of raws) {
    const P = pairs[r.p];
    const Q = pairs[r.q];
    const [c0, c1, c2, c3] = r.pts;
    // side 0: line a (c0→c1), side 1: line d (c1→c2), side 2: line b (c2→c3), side 3: line c (c3→c0)
    const spec: [number, number, Pt, Pt][] = [
      [P.a, r.q, c0, c1],
      [Q.b, r.p, c1, c2],
      [P.b, r.q, c2, c3],
      [Q.a, r.p, c3, c0],
    ];
    const ctr = centroid(r.pts);
    const support: number[] = [];
    const pol: number[] = [];
    const signs: number[] = [];
    const rawSign: number[] = [];
    const meanStep: number[] = [];
    let reject = false;
    for (const [li, pj, A, B] of spec) {
      const st = side(li, pj, A, B);
      const sup = st.hits / n;
      if (sup < 0.25) {
        reject = true;
        break;
      }
      const l = lines[li];
      // Outward = away from the centre. Flip the stats when the line's normal points inward.
      const inward = l.nx * (ctr.x - A.x) + l.ny * (ctr.y - A.y) > 0;
      const outPos = inward ? st.neg : st.pos;
      const outNeg = inward ? st.pos : st.neg;
      support.push(sup);
      pol.push(st.hits ? Math.max(outPos, outNeg) / st.hits : 0);
      signs.push(outPos >= outNeg ? 1 : -1);
      rawSign.push(st.pos >= st.neg ? 1 : -1);
      meanStep.push(st.hits ? st.stepSum / st.hits : 0);
    }
    if (reject) continue;
    const asp = sideAspect(r.pts as Quad);
    const minS = Math.min(...support);
    const sorted = [...support].sort((a, b) => a - b);
    const strongOthers = sorted[1] >= 0.7;
    const aspectClose = Math.abs(Math.log(asp / CARD_ASPECT)) <= Math.log(1.08);
    if (!(minS >= DETECT.minSupport || (strongOthers && aspectClose))) continue;
    const meanS = (support[0] + support[1] + support[2] + support[3]) / 4;
    const meanPol = (pol[0] + pol[1] + pol[2] + pol[3]) / 4;
    const plus = signs.filter((x) => x > 0).length;
    const agree = Math.max(plus, 4 - plus);
    const consistency = agree === 4 ? 1 : agree === 3 ? 0.9 : 0.7;
    const la = Math.log(asp / CARD_ASPECT);
    const aspectTerm = Math.exp(-(la * la) / 0.0288);
    let centreTerm = 1;
    if (s.centre) {
      const d = dist(ctr, s.centre) / s.centreNorm;
      centreTerm = Math.exp(-(d * d) / s.centreSigma2);
    }
    let score = meanS * Math.sqrt(minS) * meanPol * aspectTerm * centreTerm * consistency;
    if (score < DETECT.minScore * 0.6) continue;
    let overrun = 0;
    for (let k = 0; k < 4; k++) {
      const [li, , A, B] = spec[k];
      const l = lines[li];
      overrun = Math.max(overrun, sideOverrun(e, A, B, l.nx, l.ny, rawSign[k], meanStep[k]));
    }
    score *= 1 - (0.5 * Math.max(0, overrun - 0.25)) / 0.75;
    // A licence is printed all over (text, the photo, the category table);
    // a plain rectangle of the right shape — a phone case, a wallet, a box,
    // a sticky note — is not, and must not turn the frame green.
    const tex = interiorTexture(e, r.pts);
    if (tex < DETECT.minTexture) continue;
    score *= 0.7 + 0.3 * Math.min(1, tex / 0.15);
    if (score < DETECT.minScore) continue;
    out.push({ pts: r.pts, score, support, minSupport: minS, polarity: meanPol, area: r.area });
  }
  return out;
}

/**
 * The best candidate, except that a larger one which contains it wins when
 * it is plausibly the card around it: the photo, a text box or the category
 * table inside a licence can outscore the card's own edge when that edge is
 * faint (a pink card on a light table, a side along a plank seam). An
 * enclosing quad that is 1.3–9× the area (the photo is about 1/6 of the
 * card, the table on the back 2/3; an A4 sheet under the card is 13×) with
 * every side well supported wins from 0.45× the best score; one with weaker
 * sides needs 0.7× (≥ 2× the area) or 0.85×. Candidates that do not contain
 * each other (a card next to a laptop, two cards) are decided by score.
 */
function choose(cands: Candidate[]): Candidate | null {
  if (!cands.length) return null;
  cands.sort((a, b) => b.score - a.score);
  const best = cands[0];
  let pick = best;
  const offCard = (c: Candidate) => Math.abs(Math.log(sideAspect(c.pts as Quad) / CARD_ASPECT));
  for (const c of cands) {
    if (c === best || c.area <= pick.area) continue;
    // Only a clearly larger quad than the current pick — not the same card
    // with one side snapped to a shadow or a seam just outside it.
    const growth = c.area / pick.area;
    if (growth < DETECT.nestedMinGrowth) continue;
    // …and only one more card-shaped than what it encloses: the card around
    // its photo (1.44, portrait) or its category table (≈1.9), not a sheet
    // of paper (1.41) around the card.
    if (offCard(c) > offCard(pick) + 0.02) continue;
    const total = c.area / best.area;
    const strong = total <= DETECT.nestedMaxGrowth && c.minSupport >= DETECT.nestedStrongSupport;
    const need = strong ? DETECT.nestedRatioStrong : total >= 2 ? DETECT.nestedRatioFar : DETECT.nestedRatio;
    if (c.score < need * best.score) continue;
    if (quadContains(c.pts as Quad, pick.pts, Math.sqrt(pick.area) * 0.02 + 1)) pick = c;
  }
  return pick;
}

function toDetection(c: Candidate): Detection {
  return {
    quad: orderQuad(c.pts),
    score: c.score,
    support: c.support,
    minSupport: c.minSupport,
    polarity: c.polarity,
    refined: false,
  };
}

function fullSearch(e: EdgeMap, win: Rect, prior: Quad | null, areaMin: number, areaMax: number, maxPeaks: number, perBand: number): Candidate[] {
  const lines = houghLines(e, win, { guided: false, maxPeaks, perGroup: perBand });
  if (lines.length < 4) return [];
  const short = Math.min(win.width, win.height);
  return searchQuads(e, lines, {
    bounds: win,
    boundsTol: 2,
    areaMin,
    areaMax,
    minSpacing: Math.max(12, Math.min(24, short * 0.08)),
    maxSpacing: Math.hypot(win.width, win.height),
    centre: prior ? centroid(prior) : null,
    centreNorm: e.width,
    centreSigma2: 0.1,
  });
}

/**
 * Overlapping windows (35/50/70 % of the image's short side, half-window
 * stride). In a window the card's edges are no longer outvoted by lines that
 * run the whole length of the table.
 */
function windowSearch(e: EdgeMap, prior: Quad | null, around: Pt | null = null): Candidate[] {
  const W = e.width;
  const H = e.height;
  const short = Math.min(W, H);
  const out: Candidate[] = [];
  for (const frac of [0.5, 0.7, 0.35]) {
    const s = Math.round(frac * short);
    const wins: Rect[] = [];
    if (around) {
      wins.push({
        x: Math.max(0, Math.min(W - s, around.x - s / 2)),
        y: Math.max(0, Math.min(H - s, around.y - s / 2)),
        width: s,
        height: s,
      });
    } else {
      const stride = Math.max(8, Math.round(s / 2));
      const xs: number[] = [];
      for (let x = 0; ; x += stride) {
        if (x + s >= W) {
          xs.push(Math.max(0, W - s));
          break;
        }
        xs.push(x);
      }
      const ys: number[] = [];
      for (let y = 0; ; y += stride) {
        if (y + s >= H) {
          ys.push(Math.max(0, H - s));
          break;
        }
        ys.push(y);
      }
      for (const y of ys) for (const x of xs) wins.push({ x, y, width: Math.min(s, W), height: Math.min(s, H) });
    }
    for (const win of wins) {
      const area = win.width * win.height;
      const found = fullSearch(e, win, prior, Math.max(0.04 * area, DETECT.fullAreaMin * W * H), 0.95 * area, 32, 4);
      for (const c of found) {
        if (around && !quadContains(c.pts as Quad, [around], 2)) continue;
        out.push(c);
      }
    }
    if (out.some((c) => c.score >= 0.55)) break;
  }
  return out;
}

const ENCLOSE_TURNS = [0, -2, 2].map((d) => ({ c: Math.cos((d * Math.PI) / 180), s: Math.sin((d * Math.PI) / 180) }));

/** A brightness step along a line, seen from inside the quad: `sign` +1 when it gets brighter going outward. */
type Step = { sign: number; mag: number };
type OuterEdge = Step & { a: Pt; b: Pt };

/** Two steps that could be the same boundary (the card against the same table): same direction, similar size. */
function sameStep(p: Step, q: Step): boolean {
  return p.sign === q.sign && p.mag <= DETECT.enclosureStepRatio * q.mag && q.mag <= DETECT.enclosureStepRatio * p.mag;
}

/**
 * The step across the segment a→b (normal (nx, ny)) as seen going `out`, when
 * its middle 80 % carries one of at least `minStep` grey levels.
 */
function stepAcross(e: EdgeMap, a: Pt, b: Pt, nx: number, ny: number, out: Pt, minStep = 0): Step | null {
  const n = DETECT.enclosureSamples;
  const st = edgeHits(e, a, b, nx, ny, 0.1, 0.9, n, minStep);
  if (st.hits < DETECT.enclosureSupport * n || Math.max(st.pos, st.neg) < 0.8 * st.hits) return null;
  const along = nx * out.x + ny * out.y > 0 ? 1 : -1;
  return { sign: (st.pos >= st.neg ? 1 : -1) * along, mag: st.stepSum / st.hits };
}

/**
 * The nearest straight step running alongside side A→B outside the quad
 * (`out`: the side's outward unit normal), between `tMin` and `tMax` px from
 * it, along the side's whole middle 80 % (within ±2°). Only a real boundary
 * counts (≥ enclosureMinStep grey levels): the card's printed guilloche
 * steps a few levels all over it. Placed where its step is strongest, a few
 * px past where it is first seen.
 */
function outerEdge(e: EdgeMap, A: Pt, B: Pt, out: Pt, tMin: number, tMax: number): OuterEdge | null {
  const L = dist(A, B);
  if (L < 8) return null;
  const tx = (B.x - A.x) / L;
  const ty = (B.y - A.y) / L;
  let best: OuterEdge | null = null;
  let until = tMax;
  for (let t = Math.ceil(tMin); t <= until; t++) {
    const cx = (A.x + B.x) / 2 + out.x * t;
    const cy = (A.y + B.y) / 2 + out.y * t;
    for (const r of ENCLOSE_TURNS) {
      const dx = tx * r.c - ty * r.s;
      const dy = tx * r.s + ty * r.c;
      const a = { x: cx - (dx * L) / 2, y: cy - (dy * L) / 2 };
      const b = { x: cx + (dx * L) / 2, y: cy + (dy * L) / 2 };
      const s = stepAcross(e, a, b, -dy, dx, out, DETECT.enclosureMinStep);
      if (!s) continue;
      if (!best) until = Math.min(tMax, t + 4);
      if (!best || s.mag > best.mag) best = { ...s, a, b };
    }
  }
  return best;
}

/**
 * Whether side k (A→B, own step `own`) runs on past its end B (`atEnd`) or A
 * as the same kind of edge — the same direction, at least 0.6× as strong —
 * over most of the next half side length that lies in the image.
 */
function runsOn(e: EdgeMap, A: Pt, B: Pt, nrm: Pt, rawSign: number, own: Step, atEnd: boolean): boolean {
  const n = 16;
  const [t0, t1] = atEnd ? [1.06, 1.5] : [-0.5, -0.06];
  let inside = 0;
  for (let k = 0; k < n; k++) {
    const s = t0 + ((t1 - t0) * (k + 0.5)) / n;
    const x = A.x + s * (B.x - A.x);
    const y = A.y + s * (B.y - A.y);
    if (x >= 4 && y >= 4 && x < e.width - 4 && y < e.height - 4) inside++;
  }
  if (inside < 6) return false;
  const st = edgeHits(e, A, B, nrm.x, nrm.y, t0, t1, n, 0.6 * own.mag);
  return (rawSign > 0 ? st.pos : st.neg) >= 0.7 * inside;
}

/**
 * Whether the chosen quad is only a part of a card, and if so the card. A
 * photo has no guide frame to keep the card whole, and the photo, a block of
 * the category table, or the photo together with the strips of card left and
 * below it can be card-shaped too and win — most of all when the card runs
 * off the photo and the card itself is no candidate.
 *
 * A card lying on a table has the table around it, and its sides end at its
 * corners. A part of a card shows one of two things:
 *
 * - Just outside one of its sides, a straight edge that steps exactly like
 *   the card's own border does (card → table): the card's edge further out.
 *   Taking that step as the card's border, every side of the quad is then
 *   inside the card (such an edge close beyond it), the card's own edge (its
 *   own step is the border's), or the one side where the card goes on
 *   further — the photo's inner side, with text beyond it — which must find
 *   the card's far edge within 3× the quad's size. Found: the card, when it
 *   is a card-shaped quad around the winner and at least as card-shaped (a
 *   licence in a snug holder stays the licence).
 * - A side that is the card's edge runs on past a corner whose other side is
 *   a different kind of edge (the photo's border inside the card): a real
 *   corner joins two sides of the same card → table step.
 *
 * Either way, without the card found: "part", which detectCard reports as
 * nothing found — the card runs off the photo, typically — so the editor
 * neither zooms onto the block nor lets one tap on "Dalej" upload it.
 * Otherwise null: the winner stands.
 */
function enclosure(e: EdgeMap, pts: Pt[]): Pt[] | "part" | null {
  const ctr = centroid(pts);
  const outs: Pt[] = [];
  const nrm: Pt[] = [];
  const depth: number[] = [];
  const border: number[] = [];
  const sl = [0, 1, 2, 3].map((k) => dist(pts[k], pts[(k + 1) % 4]) || 1);
  for (let k = 0; k < 4; k++) {
    const A = pts[k];
    const B = pts[(k + 1) % 4];
    const nx = -(B.y - A.y) / sl[k];
    const ny = (B.x - A.x) / sl[k];
    const flip = nx * (ctr.x - A.x) + ny * (ctr.y - A.y) > 0 ? -1 : 1;
    nrm.push({ x: nx, y: ny });
    outs.push({ x: flip * nx, y: flip * ny });
    // The quad's size across this side, and how far the image goes on beyond it.
    depth.push((sl[(k + 1) % 4] + sl[(k + 3) % 4]) / 2);
    const o = outs[k];
    const mx = (A.x + B.x) / 2;
    const my = (A.y + B.y) / 2;
    const bx = o.x > 1e-6 ? (e.width - mx) / o.x : o.x < -1e-6 ? -mx / o.x : Infinity;
    const by = o.y > 1e-6 ? (e.height - my) / o.y : o.y < -1e-6 ? -my / o.y : Infinity;
    border.push(Math.min(bx, by));
  }
  const tMin = (k: number) => Math.max(DETECT.enclosureMinGap, 0.04 * depth[k]);
  const reach = (k: number, f: number) => Math.min(f * depth[k], border[k] - 4);
  const side = (k: number, from: number, to: number) =>
    to >= from ? outerEdge(e, pts[k], pts[(k + 1) % 4], outs[k], from, to) : null;
  const own = [0, 1, 2, 3].map((k) => stepAcross(e, pts[k], pts[(k + 1) % 4], nrm[k].x, nrm[k].y, outs[k]));
  const near = [0, 1, 2, 3].map((k) => side(k, tMin(k), reach(k, DETECT.enclosureNear)));
  const off = (q: Pt[]) => Math.abs(Math.log(sideAspect(orderQuad(q)) / CARD_ASPECT));
  // Four sides of one kind of step: the card on its table, or a block inside
  // the card (the photo), which then has the card's edge beyond three sides.
  const uniform = own.every((x) => x && own.every((y) => y && sameStep(x, y)));
  let part = false;
  for (const ref of near) {
    if (!ref) continue;
    const edges: ({ a: Pt; b: Pt } | null)[] = [null, null, null, null];
    let open = -1;
    let inside = 0;
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) {
      const nk = near[k];
      const ok_ = own[k];
      if (nk && sameStep(nk, ref)) {
        edges[k] = nk;
        inside++;
      } else if (ok_ && sameStep(ok_, ref)) edges[k] = { a: pts[k], b: pts[(k + 1) % 4] };
      else if (open < 0) open = k;
      else ok = false;
    }
    if (!ok || (uniform && inside < 3)) continue;
    if (open >= 0) {
      const far = side(open, tMin(open), reach(open, DETECT.enclosureFar));
      if (far && sameStep(far, ref)) edges[open] = far;
      else {
        if (border[open] <= DETECT.enclosureFar * depth[open]) part = true;
        continue;
      }
    }
    const corners: Pt[] = [];
    for (let k = 0; k < 4 && corners.length === k; k++) {
      const p = edges[(k + 3) % 4]!;
      const q = edges[k]!;
      const x = lineIntersect(p.a, p.b, q.a, q.b);
      if (x) corners.push(x);
    }
    if (corners.length < 4 || !isConvex(corners)) continue;
    const q = orderQuad(corners);
    if (!quadContains(q, pts, 2) || quadArea(q) < DETECT.nestedMinGrowth * quadArea(pts)) continue;
    const asp = sideAspect(q);
    if (asp < DETECT.minAspect || asp > DETECT.maxAspect || off(corners) > off(pts) + 0.02) continue;
    if (corners.some((p) => p.x < -2 || p.y < -2 || p.x > e.width + 2 || p.y > e.height + 2)) {
      part = true;
      continue;
    }
    return corners;
  }
  if (part) return "part";
  for (let k = 0; k < 4; k++) {
    const sk = own[k];
    if (!sk) continue;
    const rawSign = sk.sign * (nrm[k].x * outs[k].x + nrm[k].y * outs[k].y > 0 ? 1 : -1);
    for (const atEnd of [true, false]) {
      const adj = own[atEnd ? (k + 1) % 4 : (k + 3) % 4];
      if (adj && sameStep(adj, sk)) continue;
      if (runsOn(e, pts[k], pts[(k + 1) % 4], nrm[k], rawSign, sk, atEnd)) return "part";
    }
  }
  return null;
}

/** Card corners in `g`, or null. See the module comment. */
export function detectCard(g: Gray, opts: DetectOptions): Detection | null {
  const e = edgeMap(g);
  const img: Rect = { x: 0, y: 0, width: g.width, height: g.height };
  let cands: Candidate[];
  if (opts.mode === "guided") {
    const f = opts.frame;
    const lines = houghLines(e, img, { guided: true, maxPeaks: DETECT.guidedPeaks, perGroup: DETECT.guidedPerAxis });
    const fa = f.width * f.height;
    cands = searchQuads(e, lines, {
      bounds: img,
      boundsTol: 1,
      areaMin: DETECT.guidedAreaMin * fa,
      areaMax: DETECT.guidedAreaMax * fa,
      minSpacing: 0.25 * Math.min(f.width, f.height),
      maxSpacing: DETECT.guidedMaxSpacing * Math.max(f.width, f.height),
      centre: { x: f.x + f.width / 2, y: f.y + f.height / 2 },
      centreNorm: f.width,
      centreSigma2: 0.045,
    });
  } else {
    const prior = opts.prior ?? null;
    const area = g.width * g.height;
    cands = fullSearch(e, img, prior, DETECT.fullAreaMin * area, DETECT.fullAreaMax * area, DETECT.fullPeaks, DETECT.fullPerBand);
    const top = cands.reduce((m, c) => Math.max(m, c.score), 0);
    if (top < DETECT.windowBelow) cands = cands.concat(windowSearch(e, prior));
  }
  let c = choose(cands);
  if (!c) return null;
  if (opts.mode === "full") {
    // A photo has no frame to keep the card whole: make sure the winner is
    // not just a block of a card (see enclosure).
    const enc = enclosure(e, c.pts);
    if (enc === "part") return null;
    if (enc) c = { ...c, pts: enc, area: quadArea(enc) };
  }
  const det = toDetection(c);
  if (opts.refine) {
    det.quad = refineQuad(g, det.quad);
    det.refined = true;
  }
  return det;
}

/**
 * Detection limited to the neighbourhood of a point (a tap on the document
 * in the corner editor). Full-mode rules in three windows centred on the
 * point; only quads that contain it count.
 */
export function detectCardNear(g: Gray, at: Pt): Detection | null {
  const e = edgeMap(g);
  const c = choose(windowSearch(e, null, at));
  if (!c) return null;
  const det = toDetection(c);
  det.quad = refineQuad(g, det.quad);
  det.refined = true;
  return det;
}

type FitLine = { px: number; py: number; dx: number; dy: number };

function fitLineIRLS(pts: Pt[], init: FitLine, cs: number[]): { line: FitLine; inliers: number } {
  let line = init;
  for (const c of cs) {
    let sw = 0;
    let mx = 0;
    let my = 0;
    const w = new Float64Array(pts.length);
    const nx = -line.dy;
    const ny = line.dx;
    for (let i = 0; i < pts.length; i++) {
      const r = (pts[i].x - line.px) * nx + (pts[i].y - line.py) * ny;
      const u = r / c;
      w[i] = Math.abs(u) < 1 ? (1 - u * u) * (1 - u * u) : 0;
      sw += w[i];
      mx += w[i] * pts[i].x;
      my += w[i] * pts[i].y;
    }
    if (sw < 1e-6) break;
    mx /= sw;
    my /= sw;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i].x - mx;
      const dy = pts[i].y - my;
      sxx += w[i] * dx * dx;
      sxy += w[i] * dx * dy;
      syy += w[i] * dy * dy;
    }
    // Principal direction of the weighted scatter.
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let dx = Math.cos(th);
    let dy = Math.sin(th);
    if (dx * line.dx + dy * line.dy < 0) {
      dx = -dx;
      dy = -dy;
    }
    line = { px: mx, py: my, dx, dy };
  }
  const c = cs[cs.length - 1];
  let inliers = 0;
  for (const p of pts) {
    const r = (p.x - line.px) * -line.dy + (p.y - line.py) * line.dx;
    if (Math.abs(r) < c) inliers++;
  }
  return { line, inliers };
}

/**
 * Sub-pixel corners: along each side, 48 samples on its middle 80 % (the
 * rounded corners are skipped) look for the strongest edge step of the
 * side's majority polarity within ±max(4 px, 2 %) of the current line,
 * placed to a fraction of a pixel by a parabola; a robust line (Tukey, c =
 * 2 px, IRLS) is fitted to them and the four lines are intersected. A side
 * with too little evidence keeps its line, and a result that moved a corner
 * implausibly far (or is not convex) is discarded.
 */
export function refineQuad(
  g: Gray,
  q: Quad,
  { samples = 48, span = 0.8, tukey = 2 }: { samples?: number; span?: number; tukey?: number } = {}
): Quad {
  const ctr = centroid(q);
  const sl = sideLengths(q);
  const meanSide = (sl[0] + sl[1] + sl[2] + sl[3]) / 4;
  const R = Math.max(4, 0.02 * meanSide);
  const Ri = Math.ceil(R);
  const lines: FitLine[] = [];
  const prof = new Float64Array(2 * Ri + 3);
  for (let i = 0; i < 4; i++) {
    const A = q[i];
    const B = q[(i + 1) % 4];
    const L = dist(A, B) || 1;
    const tx = (B.x - A.x) / L;
    const ty = (B.y - A.y) / L;
    let nx = -ty;
    let ny = tx;
    if (nx * (ctr.x - A.x) + ny * (ctr.y - A.y) > 0) {
      nx = -nx;
      ny = -ny;
    }
    const init: FitLine = { px: A.x, py: A.y, dx: tx, dy: ty };
    const peaks: { p: Pt; d: Float64Array }[] = [];
    let posVotes = 0;
    let negVotes = 0;
    for (let k = 0; k < samples; k++) {
      const s = (1 - span) / 2 + (span * (k + 0.5)) / samples;
      const px = A.x + s * (B.x - A.x);
      const py = A.y + s * (B.y - A.y);
      for (let j = -Ri - 1; j <= Ri + 1; j++) {
        const bx = px + j * nx;
        const by = py + j * ny;
        prof[j + Ri + 1] =
          (sampleGray(g, bx - tx, by - ty) + sampleGray(g, bx, by) + sampleGray(g, bx + tx, by + ty)) / 3;
      }
      const d = new Float64Array(2 * Ri + 1);
      let best = 0;
      let bestSign = 0;
      for (let j = -Ri; j <= Ri; j++) {
        const v = prof[j + Ri + 2] - prof[j + Ri];
        d[j + Ri] = v;
        if (Math.abs(v) > best) {
          best = Math.abs(v);
          bestSign = v > 0 ? 1 : -1;
        }
      }
      if (best >= 4) {
        if (bestSign > 0) posVotes++;
        else negVotes++;
      }
      peaks.push({ p: { x: px, y: py }, d });
    }
    const sgn = posVotes >= negVotes ? 1 : -1;
    const pts: Pt[] = [];
    for (const { p, d } of peaks) {
      let bj = -1;
      let bv = 4;
      for (let j = 0; j < d.length; j++) {
        const v = sgn * d[j];
        if (v > bv) {
          bv = v;
          bj = j;
        }
      }
      if (bj < 0) continue;
      let delta = 0;
      if (bj > 0 && bj < d.length - 1) {
        const a = sgn * d[bj - 1];
        const c = sgn * d[bj + 1];
        const den = a - 2 * bv + c;
        if (den < 0) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
      }
      const off = bj - Ri + delta;
      pts.push({ x: p.x + off * nx, y: p.y + off * ny });
    }
    if (pts.length < Math.max(8, samples * 0.25)) {
      lines.push(init);
      continue;
    }
    const fit = fitLineIRLS(pts, init, [R + 0.5, tukey, tukey, tukey]);
    lines.push(fit.inliers >= Math.max(8, samples * 0.3) ? fit.line : init);
  }
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const a = lines[(i + 3) % 4];
    const b = lines[i];
    const p = lineIntersect(
      { x: a.px, y: a.py },
      { x: a.px + a.dx, y: a.py + a.dy },
      { x: b.px, y: b.py },
      { x: b.px + b.dx, y: b.py + b.dy }
    );
    if (!p) return q;
    out.push(p);
  }
  const limit = Math.max(3 * R, 0.05 * meanSide);
  for (let i = 0; i < 4; i++) if (dist(out[i], q[i]) > limit) return q;
  if (!isConvex(out)) return q;
  return out as Quad;
}
