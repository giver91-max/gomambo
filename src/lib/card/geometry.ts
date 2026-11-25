import type { Pt, Quad, Rect, Rotation, Size } from "./types";
import { applyH, solveHomography } from "./homography";

/** ID-1 (ISO/IEC 7810): 85.60 × 53.98 mm — every EU driving licence. */
export const CARD_ASPECT = 85.6 / 53.98;

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function centroid(pts: readonly Pt[]): Pt {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}

/** Four points as [TL, TR, BR, BL]: clockwise on screen, starting at the corner nearest the top-left. */
export function orderQuad(pts: readonly Pt[]): Quad {
  const c = centroid(pts);
  const s = [...pts].sort(
    (a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x)
  );
  let k = 0;
  for (let i = 1; i < 4; i++) if (s[i].x + s[i].y < s[k].x + s[k].y) k = i;
  return [s[k], s[(k + 1) % 4], s[(k + 2) % 4], s[(k + 3) % 4]];
}

function cross(o: Pt, a: Pt, b: Pt): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Strictly convex and not self-intersecting. */
export function isConvex(q: readonly Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
    if (!Number.isFinite(c) || Math.abs(c) < 1e-9) return false;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

export function quadArea(q: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const p = q[i];
    const n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Interior angle at each corner, in degrees. */
export function interiorAngles(q: readonly Pt[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const p = q[i];
    const a = q[(i + 3) % 4];
    const b = q[(i + 1) % 4];
    const v1x = a.x - p.x;
    const v1y = a.y - p.y;
    const v2x = b.x - p.x;
    const v2y = b.y - p.y;
    const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    out.push((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
  }
  return out;
}

/** [top, right, bottom, left] side lengths of an ordered quad. */
export function sideLengths(q: Quad): [number, number, number, number] {
  return [dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0])];
}

/** Long / short, from the means of opposite sides (≥ 1). */
export function sideAspect(q: Quad): number {
  const [t, r, b, l] = sideLengths(q);
  const h = (t + b) / 2;
  const v = (l + r) / 2;
  if (h <= 0 || v <= 0) return Infinity;
  return Math.max(h, v) / Math.min(h, v);
}

/** Horizontal / vertical, from the means of opposite sides (the card's own aspect as it is oriented). */
export function orientedAspect(q: Quad): number {
  const [t, r, b, l] = sideLengths(q);
  return (t + b) / Math.max(1e-9, l + r);
}

export function longestSide(q: Quad): number {
  return Math.max(...sideLengths(q));
}

/** Intersection of line p1–p2 with line p3–p4; null when (nearly) parallel. */
export function lineIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt | null {
  const d1x = p2.x - p1.x;
  const d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x;
  const d2y = p4.y - p3.y;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-12 * (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) + 1e-12)) return null;
  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / den;
  return { x: p1.x + t * d1x, y: p1.y + t * d1y };
}

const UNIT: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/**
 * The quad grown by `frac` of its own size on every side, measured on the
 * card's plane (perspective-correct): 0.01 adds a 1 % margin all round.
 */
export function expandQuad(q: Quad, frac: number): Quad {
  const H = solveHomography(UNIT, q);
  if (!H) return q;
  const a = -frac;
  const b = 1 + frac;
  return [
    applyH(H, { x: a, y: a }),
    applyH(H, { x: b, y: a }),
    applyH(H, { x: b, y: b }),
    applyH(H, { x: a, y: b }),
  ];
}

export function rectQuad(r: Rect): Quad {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
}

export function quadBounds(q: readonly Pt[]): Rect {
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
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** A card-shaped landscape quad centred in a w × h image, `fill` of the limiting dimension. */
export function centredCardQuad(w: number, h: number, fill = 0.7): Quad {
  let cw = fill * w;
  let ch = cw / CARD_ASPECT;
  if (ch > fill * h) {
    ch = fill * h;
    cw = ch * CARD_ASPECT;
  }
  return rectQuad({ x: (w - cw) / 2, y: (h - ch) / 2, width: cw, height: ch });
}

/** The whole image, `inset` of each dimension in from every edge. */
export function fullImageQuad(w: number, h: number, inset = 0.005): Quad {
  return rectQuad({ x: w * inset, y: h * inset, width: w * (1 - 2 * inset), height: h * (1 - 2 * inset) });
}

/**
 * True when an image already has the shape of the card, either way round:
 * possibly a scan or a crop of just the card. Tight on purpose, because
 * whole-scene photos come close: 3:2 is 5 % off, 16:9 12 %, and 16:10 only
 * 0.9 % — which is why fallbackQuad looks at the size as well.
 */
export function looksLikeCardCrop(w: number, h: number, tolerance = 0.03): boolean {
  const a = Math.max(w, h) / Math.min(w, h);
  return Math.abs(a / CARD_ASPECT - 1) <= tolerance;
}

/**
 * True when `q` (a detection) is probably a box inside the card, not the card:
 * the image itself is card-shaped (a scan, a photo already cropped to the
 * card), so the card's own edges are the image's edges and cannot be found,
 * and the find covers less than half of it — the portrait, a block of text.
 * Such a find is not trusted; the corners start on the whole image instead.
 */
export function findInsideCardCrop(q: Quad, w: number, h: number): boolean {
  return looksLikeCardCrop(w, h) && quadArea(q) < 0.5 * w * h;
}

/**
 * The starting corners for a photo in which no card was found. Only an image
 * that is both card-shaped and no bigger than a scan or crop of a card
 * usually is (long side ≤ 2200 px) starts from the whole image — cutting a
 * 70 % quad out of it would throw data away. Anything else — a 16:10
 * screenshot, a camera photo of a table — starts from a centred card-shaped
 * quad for the person to drag onto the card: starting from the image's
 * edges, one tap on "Dalej" would store the whole scene again.
 */
export function fallbackQuad(w: number, h: number): Quad {
  return looksLikeCardCrop(w, h) && Math.max(w, h) <= 2200
    ? fullImageQuad(w, h, 0.005)
    : centredCardQuad(w, h, 0.7);
}

/**
 * Where the corner editor draws `view` (a part of the photo) in a sw × sh
 * stage: as large as it fits with `pad` px free on every side, centred. The
 * pad keeps a corner lying on the photo's edge a whole handle away from the
 * stage's edge — on a phone, out of the screen-edge "back" gesture as well.
 */
export function stageLayout(
  view: Rect,
  sw: number,
  sh: number,
  pad = 0
): { scale: number; dx: number; dy: number; dw: number; dh: number } {
  const p = Math.max(0, Math.min(pad, sw / 4, sh / 4));
  const scale = Math.max(1e-6, Math.min((sw - 2 * p) / view.width, (sh - 2 * p) / view.height));
  const dw = view.width * scale;
  const dh = view.height * scale;
  return { scale, dx: (sw - dw) / 2, dy: (sh - dh) / 2, dw, dh };
}

/** object-fit: cover of a vw × vh video in a cw × ch box: video px → box px is p·scale − offset. */
export function coverTransform(
  cw: number,
  ch: number,
  vw: number,
  vh: number
): { scale: number; offsetX: number; offsetY: number } {
  const scale = Math.max(cw / vw, ch / vh);
  return { scale, offsetX: (vw * scale - cw) / 2, offsetY: (vh * scale - ch) / 2 };
}

export function videoToView(p: Pt, t: { scale: number; offsetX: number; offsetY: number }): Pt {
  return { x: p.x * t.scale - t.offsetX, y: p.y * t.scale - t.offsetY };
}

/**
 * Where the guide frame goes on screen (viewport px). Its width is
 * `frameFrac` of the camera stream's short side as drawn (object-cover), so
 * the distance at which a card fills it depends on the camera's field of view
 * and not on the browser's toolbars or the screen's aspect ratio. It then has
 * to fit: at most `maxWidthFrac` of the viewport width, `maxWidthPx`, and the
 * height left between the hint (`reservedTop`) and the buttons
 * (`reservedBottom`).
 */
export function guideFrameLayout({
  vpW,
  vpH,
  videoW,
  videoH,
  frameFrac,
  maxWidthFrac = 0.9,
  maxWidthPx = Infinity,
  minWidthPx = 160,
  reservedTop = 0,
  reservedBottom = 0,
}: {
  vpW: number;
  vpH: number;
  videoW: number;
  videoH: number;
  frameFrac: number;
  maxWidthFrac?: number;
  maxWidthPx?: number;
  minWidthPx?: number;
  reservedTop?: number;
  reservedBottom?: number;
}): Rect {
  const { scale } = videoW > 0 && videoH > 0 ? coverTransform(vpW, vpH, videoW, videoH) : { scale: 0 };
  const streamShort = scale > 0 ? Math.min(videoW, videoH) * scale : Math.min(vpW, vpH);
  const availH = Math.max(40, vpH - reservedTop - reservedBottom);
  let w = frameFrac * streamShort;
  w = Math.min(w, maxWidthFrac * vpW, maxWidthPx, 0.95 * availH * CARD_ASPECT);
  w = Math.max(Math.min(minWidthPx, maxWidthFrac * vpW), w);
  const h = w / CARD_ASPECT;
  let y = (vpH - h) / 2;
  if (y < reservedTop) y = reservedTop;
  if (y + h > vpH - reservedBottom) y = Math.max(reservedTop, vpH - reservedBottom - h);
  return { x: (vpW - w) / 2, y, width: w, height: h };
}

/**
 * Distance (cm) at which an ID-1 card fills a guide frame `frameFrac` of the
 * stream's short side wide, for a phone main camera (about 44° across the
 * short side of 16:9 video) zoomed `zoom`×.
 */
export function cardDistanceCm(frameFrac: number, zoom = 1): number {
  const halfTan = Math.tan(((44 / 2) * Math.PI) / 180) / Math.max(1, zoom);
  return 85.6 / (2 * halfTan * frameFrac) / 10;
}

/**
 * How a card found live sits in the guide frame (both in the analysed
 * image's px, `width` × `height`): "big" when it is clearly larger than the
 * frame or touches the edge of the analysed region (held too close — below
 * the lens's minimum focus distance on most phones), "small" when it fills
 * under LIVE_MIN_FILL (60 %) of it, "ok" otherwise.
 */
/**
 * The least share of the guide frame's area a card must fill to count as
 * fitting live (77 % of its width). The size gate after the shot is set below
 * it (DocumentPhotoCapture's sizeGate: 70 % of the width), so a card the
 * frame turned green for is never then called too small.
 */
export const LIVE_MIN_FILL = 0.6;

/** The size gate after a camera shot, as a share of the guide frame's width on that picture (DocumentPhotoCapture). */
export const FRAME_GATE = 0.7;

export function liveFit(quad: Quad, frame: Rect, width: number, height: number): "big" | "small" | "ok" {
  const ratio = quadArea(quad) / (frame.width * frame.height);
  const atEdge = quad.some((p) => p.x < 3 || p.y < 3 || p.x > width - 3 || p.y > height - 3);
  if (ratio > 1.12 || atEdge) return "big";
  if (ratio < LIVE_MIN_FILL) return "small";
  return "ok";
}

/** Inverse of cardDistanceCm: the frame fraction that puts the card `cm` away. */
export function frameFracForDistance(cm: number, zoom = 1): number {
  const halfTan = Math.tan(((44 / 2) * Math.PI) / 180) / Math.max(1, zoom);
  return 85.6 / (2 * halfTan * cm * 10);
}

/** A point of a w × h image, in the image rotated clockwise by `rot`. */
export function rotatePoint(p: Pt, w: number, h: number, rot: Rotation): Pt {
  switch (rot) {
    case 90:
      return { x: h - p.y, y: p.x };
    case 180:
      return { x: w - p.x, y: h - p.y };
    case 270:
      return { x: p.y, y: w - p.x };
    default:
      return { x: p.x, y: p.y };
  }
}

export function rotatedSize(s: Size, rot: Rotation): Size {
  return rot === 90 || rot === 270 ? { width: s.height, height: s.width } : { width: s.width, height: s.height };
}

/**
 * Maps a quad from one capture of a scene to another of the same scene with
 * a different size and aspect — the live video frame to the still the camera
 * took. `rot` is how far the still must be turned clockwise to stand like the
 * video (pickStillRotation). The video is assumed to be a centred crop of the
 * still's field of view (16:9 video from a 4:3 sensor); stabilisation crops
 * make that approximate, which is why the result is used as a prior only.
 */
export function mapQuad(q: Quad, from: Size, to: Size, rot: Rotation): Quad {
  const aligned = rotatedSize(to, rot);
  const s = Math.min(aligned.width / from.width, aligned.height / from.height);
  const ox = (aligned.width - from.width * s) / 2;
  const oy = (aligned.height - from.height * s) / 2;
  const back = ((360 - rot) % 360) as Rotation;
  return q.map((p) =>
    rotatePoint({ x: p.x * s + ox, y: p.y * s + oy }, aligned.width, aligned.height, back)
  ) as Quad;
}

/** Largest corner displacement between two quads. */
export function cornerJitter(a: Quad, b: Quad): number {
  let m = 0;
  for (let i = 0; i < 4; i++) m = Math.max(m, dist(a[i], b[i]));
  return m;
}

/** out[i] = q[(i + k) mod 4]: k = 1 turns the result a quarter clockwise-to-upright, 2 a half turn. */
export function rotateCorners(q: Quad, k: number): Quad {
  const s = ((k % 4) + 4) % 4;
  return [q[s % 4], q[(s + 1) % 4], q[(s + 2) % 4], q[(s + 3) % 4]];
}

/**
 * How many quarter turns of the corner order make an ordered image quad come
 * out with its long side horizontal: 0 when it already lies landscape; when
 * the card stands upright, its left side becomes the top (k = 3).
 */
export function landscapeTurns(q: Quad): number {
  return orientedAspect(q) >= 1 ? 0 : 3;
}

/**
 * Size of the straightened card, always landscape and always ID-1: every
 * Polish (and EU) driving licence is ID-1, and the quad's side ratio in the
 * image is not the card's — 35° of tilt alone makes it 1.9. The long side is
 * as long as the quad's longest side in the source (never upscaled), at
 * most `maxLong`.
 */
export function cardOutputSize(
  quad: Quad,
  { maxLong = 2000 }: { maxLong?: number } = {}
): { width: number; height: number } {
  const long = Math.max(1, Math.min(maxLong, Math.round(longestSide(quad))));
  return { width: long, height: Math.max(1, Math.round(long / CARD_ASPECT)) };
}

/**
 * Whether the quad's own proportions are within `tolerance` of a card's. A
 * corner dragged far off the card (or onto a sheet of paper) fails it; the
 * corner editor says so instead of silently stretching the result to ID-1.
 * Generous because tilt alone changes the image proportions.
 */
export function quadLooksCardShaped(q: Quad, tolerance = 0.3): boolean {
  const a = orientedAspect(q);
  const land = a >= 1 ? a : 1 / a;
  return Math.abs(Math.log(land / CARD_ASPECT)) <= Math.log(1 + tolerance);
}

/** Clamps a point into [0, w] × [0, h]. */
export function clampPt(p: Pt, w: number, h: number): Pt {
  return { x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) };
}

/** True when every corner of `inner` lies inside the convex quad `outer` (with `tol` px slack). */
export function quadContains(outer: Quad, inner: readonly Pt[], tol = 0): boolean {
  // Orientation of outer.
  const sgn = cross(outer[0], outer[1], outer[2]) > 0 ? 1 : -1;
  for (const p of inner) {
    for (let i = 0; i < 4; i++) {
      const a = outer[i];
      const b = outer[(i + 1) % 4];
      const len = dist(a, b) || 1;
      if ((sgn * cross(a, b, p)) / len < -tol) return false;
    }
  }
  return true;
}

export function scaleQuad(q: Quad, s: number, dx = 0, dy = 0): Quad {
  return q.map((p) => ({ x: p.x * s + dx, y: p.y * s + dy })) as Quad;
}
