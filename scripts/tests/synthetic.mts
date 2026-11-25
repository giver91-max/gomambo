/**
 * Seeded synthetic photos of a driving licence for the card-pipeline tests:
 * a pink ID-1 card with rounded corners, a dark photo block on the left, a
 * faint ghost portrait, an EU flag and rows of text-like glyphs, placed with
 * any rotation / tilt / size on wood, clutter, a gradient, white paper or a
 * dark desk — plus distractors (a laptop-like dark rectangle, an A4 sheet, a
 * second card, a finger) and degradations (Gaussian / defocus / motion blur,
 * glare, noise, gain, a JPEG-like round trip).
 */
import type { Gray, Pt, Quad, Rgba } from "../../src/lib/card/types";
import { applyH, invertH, solveHomography } from "../../src/lib/card/homography";
import { CARD_ASPECT } from "../../src/lib/card/geometry";

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function gauss(r: () => number): number {
  const u = Math.max(1e-12, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

type RGB = [number, number, number];

// ---------- a tiny rasteriser with exact coverage for rects / ellipses ----------

class Canvas {
  w: number;
  h: number;
  d: Float32Array; // RGBA, 0–255, alpha 0–1
  constructor(w: number, h: number, fill: RGB | null = null) {
    this.w = w;
    this.h = h;
    this.d = new Float32Array(w * h * 4);
    if (fill) for (let i = 0; i < w * h; i++) this.set(i, fill, 1);
  }
  set(i: number, c: RGB, a: number) {
    this.d[i * 4] = c[0];
    this.d[i * 4 + 1] = c[1];
    this.d[i * 4 + 2] = c[2];
    this.d[i * 4 + 3] = a;
  }
  blend(i: number, c: RGB, cov: number) {
    if (cov <= 0) return;
    const o = i * 4;
    const a = this.d[o + 3];
    const na = cov + a * (1 - cov);
    for (let k = 0; k < 3; k++) this.d[o + k] = (c[k] * cov + this.d[o + k] * a * (1 - cov)) / (na || 1);
    this.d[o + 3] = na;
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: RGB, alpha = 1) {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(this.w, Math.ceil(x1));
    const iy1 = Math.min(this.h, Math.ceil(y1));
    for (let y = iy0; y < iy1; y++) {
      const cy = Math.min(y + 1, y1) - Math.max(y, y0);
      if (cy <= 0) continue;
      for (let x = ix0; x < ix1; x++) {
        const cx = Math.min(x + 1, x1) - Math.max(x, x0);
        if (cx <= 0) continue;
        this.blend(y * this.w + x, c, cx * cy * alpha);
      }
    }
  }
  ellipse(cx: number, cy: number, a: number, b: number, c: RGB, alpha = 1) {
    const ix0 = Math.max(0, Math.floor(cx - a - 1));
    const iy0 = Math.max(0, Math.floor(cy - b - 1));
    const ix1 = Math.min(this.w, Math.ceil(cx + a + 1));
    const iy1 = Math.min(this.h, Math.ceil(cy + b + 1));
    const m = Math.min(a, b);
    for (let y = iy0; y < iy1; y++) {
      for (let x = ix0; x < ix1; x++) {
        const dx = (x + 0.5 - cx) / a;
        const dy = (y + 0.5 - cy) / b;
        const d = (Math.sqrt(dx * dx + dy * dy) - 1) * m;
        const cov = Math.max(0, Math.min(1, 0.5 - d));
        if (cov > 0) this.blend(y * this.w + x, c, cov * alpha);
      }
    }
  }
  /** A filled convex polygon by 4×4 supersampling. */
  poly(pts: Pt[], c: RGB, alpha = 1) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const inside = (x: number, y: number) => {
      let sign = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const cr = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
        const s = cr >= 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (s !== sign) return false;
      }
      return true;
    };
    // Pixels whose centre is more than half a diagonal inside every edge (or
    // outside one) need no supersampling: all 16 samples agree. Same result,
    // far faster for long thin lines across the whole image.
    let area2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    const orient = area2 >= 0 ? 1 : -1;
    const edges = pts.map((a, i) => {
      const b = pts[(i + 1) % pts.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { a, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len };
    });
    const H = 0.72;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) {
        let all = true;
        let none = false;
        for (const e of edges) {
          const d = orient * (e.dx * (y + 0.5 - e.a.y) - e.dy * (x + 0.5 - e.a.x));
          if (d < -H) {
            none = true;
            break;
          }
          if (d < H) all = false;
        }
        if (none) continue;
        if (all) {
          this.blend(y * this.w + x, c, alpha);
          continue;
        }
        let n = 0;
        for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) n++;
        if (n) this.blend(y * this.w + x, c, (n / 16) * alpha);
      }
    }
  }
  line(a: Pt, b: Pt, width: number, c: RGB, alpha = 1) {
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = (-(b.y - a.y) / L) * (width / 2);
    const ny = ((b.x - a.x) / L) * (width / 2);
    this.poly(
      [
        { x: a.x + nx, y: a.y + ny },
        { x: b.x + nx, y: b.y + ny },
        { x: b.x - nx, y: b.y - ny },
        { x: a.x - nx, y: a.y - ny },
      ],
      c,
      alpha
    );
  }
  toRgba(): Rgba {
    const out = new Uint8ClampedArray(this.w * this.h * 4);
    for (let i = 0; i < this.w * this.h; i++) {
      out[i * 4] = this.d[i * 4];
      out[i * 4 + 1] = this.d[i * 4 + 1];
      out[i * 4 + 2] = this.d[i * 4 + 2];
      out[i * 4 + 3] = Math.round(this.d[i * 4 + 3] * 255);
    }
    return { width: this.w, height: this.h, data: out };
  }
}

// ---------- the card ----------

export type CardStyle = "front" | "back" | "white" | "bright";

const textureCache = new Map<string, { tex: Rgba; L: number; H: number }>();

/** A flat licence, long side L px; alpha carries the rounded corners. Height = L / ID-1 aspect (fractional). */
export function cardTexture(L: number, seed = 1, style: CardStyle = "front"): { tex: Rgba; L: number; H: number } {
  const key = `${L}:${seed}:${style}`;
  const hit = textureCache.get(key);
  if (hit) return hit;
  const H = L / CARD_ASPECT;
  const w = L;
  const h = Math.ceil(H);
  const r = rng(seed * 7919 + 17);
  const base: RGB = style === "white" ? [246, 246, 244] : style === "bright" ? [240, 232, 236] : [232, 198, 210];
  const c = new Canvas(w, h);
  // Base with a low-contrast guilloche.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / L;
      const v = y / H;
      const g = style === "white" ? 0 : 7 * Math.sin(u * 90 + 5 * Math.sin(v * 23)) * Math.cos(v * 70 + 3 * Math.sin(u * 17));
      c.set(y * w + x, [base[0] + g, base[1] + g * 1.2, base[2] + g], 1);
    }
  }
  // Outer edge coverage for the fractional last row.
  const frac = H - Math.floor(H);
  if (frac > 0) for (let x = 0; x < w; x++) c.d[((h - 1) * w + x) * 4 + 3] = frac;
  const ink: RGB = [45, 35, 55];
  const glyphH = 0.018 * L;
  const glyphW = 0.012 * L;
  const st = Math.max(1, 0.0022 * L);
  const glyphs = (x0: number, y0: number, x1: number) => {
    let x = x0;
    while (x + glyphW < x1) {
      if (r() < 0.14) {
        x += glyphW * 1.2;
        continue;
      }
      const strokes = 2 + Math.floor(r() * 3);
      for (let s = 0; s < strokes; s++) {
        if (r() < 0.5) {
          const sx = x + r() * (glyphW - st);
          c.rect(sx, y0, sx + st, y0 + glyphH, ink);
        } else {
          const sy = y0 + r() * (glyphH - st);
          c.rect(x, sy, x + glyphW, sy + st, ink);
        }
      }
      x += glyphW * 1.25;
    }
  };
  if (style === "back") {
    // The back: a table of categories.
    for (let i = 0; i <= 10; i++) c.rect(0.04 * L, (0.08 + 0.075 * i) * H, 0.96 * L, (0.08 + 0.075 * i) * H + st, ink);
    for (const u of [0.04, 0.18, 0.36, 0.55, 0.96]) c.rect(u * L, 0.08 * H, u * L + st, 0.83 * H, ink);
    for (let i = 0; i < 10; i++) {
      glyphs(0.06 * L, (0.1 + 0.075 * i) * H, 0.16 * L);
      if (r() < 0.6) glyphs(0.2 * L, (0.1 + 0.075 * i) * H, 0.34 * L);
    }
    glyphs(0.06 * L, 0.88 * H, 0.7 * L);
  } else {
    // EU flag.
    c.rect(0.03 * L, 0.05 * H, 0.12 * L, 0.17 * H, [40, 60, 160]);
    // Title "PRAWO JAZDY".
    glyphs(0.3 * L, 0.07 * H, 0.75 * L);
    // Photo.
    c.rect(0.04 * L, 0.24 * H, 0.31 * L, 0.86 * H, [150, 155, 170]);
    c.ellipse(0.175 * L, 0.5 * H, 0.075 * L, 0.16 * H, [55, 42, 38]);
    c.ellipse(0.175 * L, 0.56 * H, 0.058 * L, 0.13 * H, [196, 154, 132]);
    c.rect(0.07 * L, 0.74 * H, 0.28 * L, 0.86 * H, [60, 70, 95]);
    // Ghost portrait.
    c.ellipse(0.87 * L, 0.66 * H, 0.03 * L, 0.07 * H, [200, 170, 182]);
    c.ellipse(0.87 * L, 0.69 * H, 0.024 * L, 0.055 * H, [214, 186, 196]);
    // Text rows.
    for (let row = 0; row < 8; row++) {
      const y0 = (0.24 + row * 0.075) * H;
      c.rect(0.35 * L, y0, 0.35 * L + glyphW, y0 + glyphH, [90, 60, 80]);
      glyphs(0.38 * L, y0, (0.55 + r() * 0.25) * L);
    }
    // Signature.
    for (let k = 0; k < 5; k++) {
      const x = (0.36 + k * 0.05) * L;
      c.line({ x, y: 0.88 * H }, { x: x + 0.04 * L, y: (0.84 + r() * 0.06) * H }, st, ink);
    }
  }
  // Rounded corners: ID-1 radius 3.18 mm.
  const rad = (3.18 / 85.6) * L;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const cx = px < rad ? rad : px > L - rad ? L - rad : px;
      const cy = py < rad ? rad : py > H - rad ? H - rad : py;
      if (cx === px || cy === py) continue;
      const d = Math.hypot(px - cx, py - cy);
      const cov = Math.max(0, Math.min(1, rad + 0.5 - d));
      c.d[(y * w + x) * 4 + 3] *= cov;
    }
  }
  const out = { tex: c.toRgba(), L, H };
  textureCache.set(key, out);
  return out;
}

// ---------- backgrounds ----------

export type Background = "wood" | "harshWood" | "clutter" | "gradient" | "white" | "dark" | "skin";

function background(kind: Background, w: number, h: number, seed: number, grainDeg: number): Canvas {
  const r = rng(seed * 31 + 7);
  const c = new Canvas(w, h, [0, 0, 0]);
  const L = Math.max(w, h);
  if (kind === "wood" || kind === "harshWood") {
    const harsh = kind === "harshWood";
    const a = (grainDeg * Math.PI) / 180;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const seam = (harsh ? 0.15 : 0.22) * w;
    const phase = r() * 1000;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x * ca + y * sa;
        const v = -x * sa + y * ca;
        const plank = Math.floor((v + phase) / seam);
        const pv = (v + phase) / (0.004 * L) + 3 * Math.sin(u / (0.08 * L) + plank * 1.7);
        const grain = Math.sin(pv) * 0.6 + Math.sin(pv * 2.7 + 1.3) * 0.4;
        const amp = harsh ? 38 : 18;
        const tone = plank % 2 === 0 ? 0 : 14;
        const base = 112 + tone + amp * grain;
        const sd = (v + phase) / seam - plank;
        const inSeam = sd < 0.012 || sd > 0.988;
        const k = inSeam ? 0.35 : 1;
        c.set(y * w + x, [base * 1.25 * k, base * 0.85 * k, base * 0.55 * k], 1);
      }
    }
  } else if (kind === "gradient") {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = (x / w + y / h) / 2;
        const v = 40 + 170 * t;
        c.set(y * w + x, [v, v * 0.97, v * 0.92], 1);
      }
    }
  } else if (kind === "white") {
    for (let i = 0; i < w * h; i++) c.set(i, [238, 238, 235], 1);
  } else if (kind === "dark") {
    for (let i = 0; i < w * h; i++) c.set(i, [38, 38, 44], 1);
  } else if (kind === "skin") {
    for (let i = 0; i < w * h; i++) c.set(i, [212, 168, 150], 1);
  } else {
    // clutter: a grey desk with paper, cables, pens, sticky notes, printed text.
    for (let i = 0; i < w * h; i++) c.set(i, [110, 112, 118], 1);
    const n = 70;
    for (let k = 0; k < n; k++) {
      const col: RGB = [40 + r() * 200, 40 + r() * 200, 40 + r() * 200];
      const t = r();
      if (t < 0.35) {
        const cx = r() * w;
        const cy = r() * h;
        const sw = (0.03 + r() * 0.2) * L;
        const sh = (0.02 + r() * 0.15) * L;
        const ang = r() * Math.PI;
        const pts: Pt[] = [
          [-sw, -sh],
          [sw, -sh],
          [sw, sh],
          [-sw, sh],
        ].map(([dx, dy]) => ({
          x: cx + dx * Math.cos(ang) - dy * Math.sin(ang),
          y: cy + dx * Math.sin(ang) + dy * Math.cos(ang),
        }));
        c.poly(pts, col);
      } else if (t < 0.6) {
        c.ellipse(r() * w, r() * h, (0.01 + r() * 0.08) * L, (0.01 + r() * 0.08) * L, col);
      } else if (t < 0.85) {
        c.line({ x: r() * w, y: r() * h }, { x: r() * w, y: r() * h }, 1 + r() * 0.008 * L, col);
      } else {
        // a block of printed "text"
        const x0 = r() * w;
        const y0 = r() * h;
        for (let row = 0; row < 6; row++) {
          for (let k2 = 0; k2 < 20; k2++) {
            if (r() < 0.3) continue;
            const gx = x0 + k2 * 0.012 * L;
            const gy = y0 + row * 0.03 * L;
            c.rect(gx, gy, gx + 0.008 * L, gy + 0.015 * L, [30, 30, 30]);
          }
        }
      }
    }
  }
  return c;
}

// ---------- placing things ----------

export type Placement = {
  cx: number;
  cy: number;
  /** Long side in px (before tilt). */
  long: number;
  /** In-plane rotation, degrees clockwise on screen. */
  rot?: number;
  /** Tilt of the card plane about its horizontal axis, degrees (perspective). */
  tilt?: number;
  /** Tilt about the vertical axis. */
  tiltY?: number;
  aspect?: number;
};

/** The four corners (card's own TL, TR, BR, BL) of a placed rectangle. */
export function placeQuad(p: Placement, focal: number): Quad {
  const a = p.aspect ?? CARD_ASPECT;
  const hw = p.long / 2;
  const hh = p.long / a / 2;
  const rot = ((p.rot ?? 0) * Math.PI) / 180;
  const tx = ((p.tilt ?? 0) * Math.PI) / 180;
  const ty = ((p.tiltY ?? 0) * Math.PI) / 180;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([X0, Y0]) => {
    // tilt about x, then about y, then rotate in plane, then project.
    let X = X0;
    let Y = Y0 * Math.cos(tx);
    let Z = Y0 * Math.sin(tx);
    const X2 = X * Math.cos(ty) + Z * Math.sin(ty);
    Z = -X * Math.sin(ty) + Z * Math.cos(ty);
    X = X2;
    const px = (focal * X) / (focal + Z);
    const py = (focal * Y) / (focal + Z);
    return {
      x: p.cx + px * Math.cos(rot) - py * Math.sin(rot),
      y: p.cy + px * Math.sin(rot) + py * Math.cos(rot),
    };
  }) as Quad;
}

/** Composites the texture (with alpha) onto the canvas through the quad, 2×2 supersampled. */
function drawTextured(c: Canvas, tex: Rgba, texW: number, texH: number, q: Quad) {
  const H = solveHomography(q, [
    { x: 0, y: 0 },
    { x: texW, y: 0 },
    { x: texW, y: texH },
    { x: 0, y: texH },
  ]);
  if (!H) return;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of q) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const tw = tex.width;
  const th = tex.height;
  const td = tex.data;
  const sample = (u: number, v: number, out: number[]) => {
    if (u < 0 || v < 0 || u > texW || v > texH) {
      out[3] = 0;
      return;
    }
    const uu = Math.min(tw - 1, Math.max(0, u - 0.5));
    const vv = Math.min(th - 1, Math.max(0, v - 0.5));
    const xa = Math.min(tw - 2, Math.floor(uu));
    const ya = Math.min(th - 2, Math.floor(vv));
    const ax = uu - xa;
    const ay = vv - ya;
    for (let k = 0; k < 4; k++) {
      const i00 = (ya * tw + xa) * 4 + k;
      const v0 = td[i00] * (1 - ax) + td[i00 + 4] * ax;
      const v1 = td[i00 + tw * 4] * (1 - ax) + td[i00 + tw * 4 + 4] * ax;
      out[k] = v0 * (1 - ay) + v1 * ay;
    }
    out[3] /= 255;
  };
  const s = [0, 0, 0, 0];
  for (let y = Math.max(0, Math.floor(y0) - 1); y < Math.min(c.h, Math.ceil(y1) + 1); y++) {
    for (let x = Math.max(0, Math.floor(x0) - 1); x < Math.min(c.w, Math.ceil(x1) + 1); x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const p = applyH(H, { x: x + 0.25 + sx * 0.5, y: y + 0.25 + sy * 0.5 });
          sample(p.x, p.y, s);
          r += s[0] * s[3];
          g += s[1] * s[3];
          b += s[2] * s[3];
          a += s[3];
        }
      }
      if (a <= 0) continue;
      c.blend(y * c.w + x, [r / a, g / a, b / a], a / 4);
    }
  }
  void invertH;
}

export type SceneOptions = {
  width: number;
  height: number;
  seed?: number;
  bg?: Background;
  grainDeg?: number;
  card?: Placement & { style?: CardStyle } | null;
  /** Things drawn before the card (an A4 sheet under it) or beside it. */
  under?: (Placement & { color?: RGB; textured?: boolean })[];
  beside?: (Placement & { color?: RGB; card?: boolean; style?: CardStyle })[];
  /** A finger over the card's side 0–3 (top, right, bottom, left). */
  finger?: number | null;
  /** Glare blobs in card-normalised coords (u, v in 0–1; r as a share of the card's long side). */
  glare?: { u: number; v: number; r: number }[];
  /** Whole-card overexposure: the card's colours pushed towards white. */
  overexpose?: number;
  sigma?: number;
  noise?: number;
  gain?: number;
  offset?: number;
};

export type Scene = { rgba: Rgba; quad: Quad | null };

/** Renders a scene; `quad` is the card's sharp-cornered outline (TL, TR, BR, BL of the card itself). */
export function renderScene(o: SceneOptions): Scene {
  const seed = o.seed ?? 1;
  const r = rng(seed * 101 + 3);
  const c = background(o.bg ?? "wood", o.width, o.height, seed, o.grainDeg ?? (o.card?.rot ?? 0));
  const focal = 1.4 * Math.max(o.width, o.height);
  for (const u of o.under ?? []) {
    const q = placeQuad(u, focal);
    c.poly(q, u.color ?? [246, 246, 243]);
    if (u.textured) {
      const L = u.long;
      for (let row = 0; row < 18; row++) {
        const a = { x: q[0].x + (q[3].x - q[0].x) * (0.1 + row * 0.045), y: q[0].y + (q[3].y - q[0].y) * (0.1 + row * 0.045) };
        const b = { x: a.x + (q[1].x - q[0].x) * (0.3 + 0.5 * r()), y: a.y + (q[1].y - q[0].y) * (0.3 + 0.5 * r()) };
        c.line(a, b, Math.max(1, 0.006 * L), [70, 70, 70]);
      }
    }
  }
  for (const b of o.beside ?? []) {
    const q = placeQuad(b, focal);
    if (b.card) {
      const L = Math.min(3200, Math.max(200, Math.round(2 * b.long)));
      const t = cardTexture(L, seed + 99, b.style ?? "front");
      drawTextured(c, t.tex, t.L, t.H, q);
    } else c.poly(q, b.color ?? [28, 28, 32]);
  }
  let quad: Quad | null = null;
  if (o.card) {
    quad = placeQuad(o.card, focal);
    const L = Math.min(3200, Math.max(200, Math.round(2 * o.card.long)));
    const t = cardTexture(L, seed, o.card.style ?? "front");
    let tex = t.tex;
    if (o.glare?.length || o.overexpose) {
      const cv = new Canvas(tex.width, tex.height);
      for (let i = 0; i < tex.width * tex.height; i++) {
        const a = tex.data[i * 4 + 3] / 255;
        let rgb: RGB = [tex.data[i * 4], tex.data[i * 4 + 1], tex.data[i * 4 + 2]];
        if (o.overexpose) rgb = rgb.map((v) => Math.min(255, v * o.overexpose! + 40)) as RGB;
        cv.set(i, rgb, a);
      }
      for (const g of o.glare ?? []) {
        const gx = g.u * t.L;
        const gy = g.v * t.H;
        const rad = g.r * t.L;
        for (let y = Math.max(0, Math.floor(gy - rad * 1.6)); y < Math.min(tex.height, Math.ceil(gy + rad * 1.6)); y++) {
          for (let x = Math.max(0, Math.floor(gx - rad * 1.6)); x < Math.min(tex.width, Math.ceil(gx + rad * 1.6)); x++) {
            const d = Math.hypot(x + 0.5 - gx, y + 0.5 - gy) / rad;
            const i = y * tex.width + x;
            if (cv.d[i * 4 + 3] <= 0) continue;
            const k = d < 1 ? 1 : Math.max(0, 1 - (d - 1) / 0.6);
            for (let ch = 0; ch < 3; ch++) cv.d[i * 4 + ch] = cv.d[i * 4 + ch] * (1 - k) + 255 * k;
          }
        }
      }
      tex = cv.toRgba();
    }
    drawTextured(c, tex, t.L, t.H, quad);
    if (o.finger != null) {
      const s = o.finger;
      const A = quad[s];
      const B = quad[(s + 1) % 4];
      const m = { x: A.x + 0.45 * (B.x - A.x), y: A.y + 0.45 * (B.y - A.y) };
      const ctr = { x: (quad[0].x + quad[2].x) / 2, y: (quad[0].y + quad[2].y) / 2 };
      const dir = { x: m.x - ctr.x, y: m.y - ctr.y };
      const dl = Math.hypot(dir.x, dir.y) || 1;
      const end = { x: m.x + (dir.x / dl) * o.card.long * 0.6, y: m.y + (dir.y / dl) * o.card.long * 0.6 };
      const start = { x: m.x - (dir.x / dl) * o.card.long * 0.06, y: m.y - (dir.y / dl) * o.card.long * 0.06 };
      c.line(start, end, o.card.long * 0.11, [205, 150, 125]);
    }
  }
  let rgba = c.toRgba();
  for (let i = 0; i < rgba.width * rgba.height; i++) rgba.data[i * 4 + 3] = 255;
  if (o.sigma && o.sigma > 0) rgba = gaussianBlurRgba(rgba, o.sigma);
  if (o.noise || o.gain != null || o.offset) {
    const nr = rng(seed * 13 + 5);
    const gain = o.gain ?? 1;
    const off = o.offset ?? 0;
    const sd = o.noise ?? 0;
    const d = rgba.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let k = 0; k < 3; k++) d[i + k] = d[i + k] * gain + off + (sd ? sd * gauss(nr) : 0);
    }
  }
  return { rgba, quad };
}

// ---------- degradations ----------

function convolveSeparable(src: Float32Array, w: number, h: number, ch: number, k: number[]): Float32Array {
  const r = (k.length - 1) / 2;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let a = 0;
        for (let i = -r; i <= r; i++) {
          const xx = Math.min(w - 1, Math.max(0, x + i));
          a += k[i + r] * src[(y * w + xx) * ch + c];
        }
        tmp[(y * w + x) * ch + c] = a;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let a = 0;
        for (let i = -r; i <= r; i++) {
          const yy = Math.min(h - 1, Math.max(0, y + i));
          a += k[i + r] * tmp[(yy * w + x) * ch + c];
        }
        out[(y * w + x) * ch + c] = a;
      }
    }
  }
  return out;
}

function gaussKernel(s: number): number[] {
  const r = Math.max(1, Math.ceil(3 * s));
  const k: number[] = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * s * s));
    k.push(v);
    sum += v;
  }
  return k.map((v) => v / sum);
}

export function gaussianBlurRgba(img: Rgba, s: number): Rgba {
  const f = Float32Array.from(img.data);
  const o = convolveSeparable(f, img.width, img.height, 4, gaussKernel(s));
  return { width: img.width, height: img.height, data: Uint8ClampedArray.from(o) };
}

export function grayFromRgba(img: Rgba): Gray {
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) {
    out[i] = (77 * img.data[i * 4] + 150 * img.data[i * 4 + 1] + 29 * img.data[i * 4 + 2] + 128) >> 8;
  }
  return { width: img.width, height: img.height, data: out };
}

/** Applies a 2-D kernel (k × k, normalised) to RGB. */
function convolve2d(img: Rgba, kernel: Float32Array, k: number): Rgba {
  const r = (k - 1) / 2;
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(data.length);
  const taps: { dx: number; dy: number; w: number }[] = [];
  for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) if (kernel[y * k + x] > 0) taps.push({ dx: x - r, dy: y - r, w: kernel[y * k + x] });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a0 = 0;
      let a1 = 0;
      let a2 = 0;
      for (const t of taps) {
        const xx = Math.min(w - 1, Math.max(0, x + t.dx));
        const yy = Math.min(h - 1, Math.max(0, y + t.dy));
        const i = (yy * w + xx) * 4;
        a0 += t.w * data[i];
        a1 += t.w * data[i + 1];
        a2 += t.w * data[i + 2];
      }
      const o = (y * w + x) * 4;
      out[o] = a0;
      out[o + 1] = a1;
      out[o + 2] = a2;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Defocus: a uniform disk of radius `rad` px (supersampled edge). */
export function diskBlurRgba(img: Rgba, rad: number): Rgba {
  const r = Math.ceil(rad);
  const k = 2 * r + 1;
  const ker = new Float32Array(k * k);
  let sum = 0;
  for (let y = 0; y < k; y++) {
    for (let x = 0; x < k; x++) {
      let n = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (Math.hypot(x - r + (sx + 0.5) / 4 - 0.5, y - r + (sy + 0.5) / 4 - 0.5) <= rad) n++;
      ker[y * k + x] = n / 16;
      sum += n / 16;
    }
  }
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;
  return convolve2d(img, ker, k);
}

/** Linear motion blur of `len` px at `deg` degrees. */
export function motionBlurRgba(img: Rgba, len: number, deg: number): Rgba {
  const r = Math.ceil(len / 2);
  const k = 2 * r + 1;
  const ker = new Float32Array(k * k);
  const a = (deg * Math.PI) / 180;
  const steps = Math.max(2, Math.ceil(len * 4));
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps - 0.5) * len;
    const x = Math.round(r + t * Math.cos(a));
    const y = Math.round(r + t * Math.sin(a));
    ker[y * k + x] += 1;
  }
  let sum = 0;
  for (const v of ker) sum += v;
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;
  return convolve2d(img, ker, k);
}

export function addNoiseRgba(img: Rgba, sd: number, seed = 5): Rgba {
  const r = rng(seed);
  const d = Uint8ClampedArray.from(img.data);
  for (let i = 0; i < d.length; i += 4) {
    const n = sd * gauss(r);
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  return { width: img.width, height: img.height, data: d };
}

export function adjustRgba(img: Rgba, contrast: number, brightness: number): Rgba {
  const d = Uint8ClampedArray.from(img.data);
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) d[i + k] = (d[i + k] - 128) * contrast + 128 + brightness;
  }
  return { width: img.width, height: img.height, data: d };
}

// A JPEG-like round trip on luma and chroma: 8×8 DCT, the standard
// quantisation tables scaled for `quality` (IJG formula), rounding, inverse.
// No entropy coding (lossless anyway) and no chroma subsampling.
const QY = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...new Array(32).fill(99)];

export function jpegRoundTrip(img: Rgba, quality = 0.8): Rgba {
  const q = Math.round(quality * 100);
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  const qy = QY.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
  const qc = QC.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
  const C = new Float64Array(64);
  for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) C[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  const { width: w, height: h, data } = img;
  const Y = new Float64Array(w * h);
  const Cb = new Float64Array(w * h);
  const Cr = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  const blk = new Float64Array(64);
  const tmp = new Float64Array(64);
  const process = (P: Float64Array, Q: number[]) => {
    for (let by = 0; by < h; by += 8) {
      for (let bx = 0; bx < w; bx += 8) {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) blk[y * 8 + x] = P[Math.min(h - 1, by + y) * w + Math.min(w - 1, bx + x)];
        // forward DCT: F = C · B · Cᵀ
        for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) {
          let a = 0;
          for (let y = 0; y < 8; y++) a += C[u * 8 + y] * blk[y * 8 + x];
          tmp[u * 8 + x] = a;
        }
        for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
          let a = 0;
          for (let x = 0; x < 8; x++) a += tmp[u * 8 + x] * C[v * 8 + x];
          blk[u * 8 + v] = Math.round(a / Q[u * 8 + v]) * Q[u * 8 + v];
        }
        // inverse: B = Cᵀ · F · C
        for (let y = 0; y < 8; y++) for (let v = 0; v < 8; v++) {
          let a = 0;
          for (let u = 0; u < 8; u++) a += C[u * 8 + y] * blk[u * 8 + v];
          tmp[y * 8 + v] = a;
        }
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          let a = 0;
          for (let v = 0; v < 8; v++) a += tmp[y * 8 + v] * C[v * 8 + x];
          if (by + y < h && bx + x < w) P[(by + y) * w + bx + x] = a;
        }
      }
    }
  };
  process(Y, qy);
  process(Cb, qc);
  process(Cr, qc);
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < w * h; i++) {
    const yy = Y[i] + 128;
    out[i * 4] = yy + 1.402 * Cr[i];
    out[i * 4 + 1] = yy - 0.344136 * Cb[i] - 0.714136 * Cr[i];
    out[i * 4 + 2] = yy + 1.772 * Cb[i];
    out[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data: out };
}

/** Max corner distance between two quads under the best cyclic correspondence (card turned any way). */
export function quadError(a: Quad, b: Quad, cyclic = false): number {
  let best = Infinity;
  for (let s = 0; s < (cyclic ? 4 : 1); s++) {
    let m = 0;
    for (let i = 0; i < 4; i++) m = Math.max(m, Math.hypot(a[i].x - b[(i + s) % 4].x, a[i].y - b[(i + s) % 4].y));
    best = Math.min(best, m);
  }
  return best;
}

export function cardWidth(q: Quad): number {
  return Math.max(Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y), Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y));
}

/** Median of numbers. */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** Writes an RGBA image as a binary PPM (for eyeballing scenes while debugging). */
export function toPPM(img: Rgba): Uint8Array {
  const head = new TextEncoder().encode(`P6\n${img.width} ${img.height}\n255\n`);
  const out = new Uint8Array(head.length + img.width * img.height * 3);
  out.set(head);
  for (let i = 0, j = head.length; i < img.width * img.height; i++, j += 3) {
    out[j] = img.data[i * 4];
    out[j + 1] = img.data[i * 4 + 1];
    out[j + 2] = img.data[i * 4 + 2];
  }
  return out;
}
