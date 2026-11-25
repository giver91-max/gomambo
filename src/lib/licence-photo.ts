/**
 * The browser half of the licence-photo pipeline: decoding, canvases and the
 * camera. The maths lives in lib/card (plain TypeScript, tested in node);
 * this module only moves pixels between the DOM and it.
 *
 * Every licence image — live camera, the phone's own camera, a file from the
 * gallery or the disk — goes through the same three steps before anything is
 * uploaded: prepareLicencePhoto (find the card on a small copy), the corner
 * editor (components/licence-photo-review.tsx), and warpLicence (cut the card
 * out of the full-resolution image and straighten it). Only the card is
 * stored, never the table it lay on.
 *
 * Memory: a 12–108 MP photo is never read back as pixels whole. Detection
 * runs on an ~800 px copy; the warp reads only the card's bounding box, drawn
 * at about the output size (see lib/card/warp.ts). Every canvas made on the
 * way down is at most 8 MP (downscaleSteps; a 4K video frame is 8.3 MP). The
 * decoded photo stays in memory while the corners are adjusted, since the
 * card is cut from it at full resolution — so a photo above 24 MP
 * (MAX_KEPT_PIXELS: a 50–108 MP JPEG is 200–430 MB of RGBA, enough to crash a
 * mid-range phone's tab during the editor) is drawn once onto a canvas of at
 * most 16 MP (SAFE_CANVAS_PIXELS, under iOS Safari's ~16.7 MP limit) and the
 * original is released. Even a card a quarter of a 108 MP photo's width keeps
 * ~1150 px, and the output is at most 2000 px anyway. A still the camera
 * returned sideways is turned on such a canvas too.
 *
 * No top-level DOM access, so importing it from a server component is safe.
 */
import type { Gray, Quad, Rect, Rgba, Rotation } from "@/lib/card/types";
import { detectCard, refineQuad } from "@/lib/card/detect";
import {
  clampPt,
  fallbackQuad,
  findInsideCardCrop,
  fullImageQuad,
  landscapeTurns,
  longestSide,
  mapQuad,
  orderQuad,
  rotateCorners,
  scaleQuad,
} from "@/lib/card/geometry";
import { downscaleSteps, planWarp } from "@/lib/card/warp";
import { warpRgba } from "@/lib/card/homography";
import { pickStillRotation, rgbaToGray } from "@/lib/card/image-ops";
import { cardBlurAt, stillClearlyBlurrier } from "@/lib/card/quality";
import { canvasToJpeg, loadVerificationImage } from "@/lib/verification-image";

export type LicenceSource = {
  /** Drawable at full resolution, upright. */
  image: CanvasImageSource;
  width: number;
  height: number;
  /** Frees the decoded image. Safe to call twice. */
  release: () => void;
  /** Where it came from: decides the retake wording and the size gate. */
  kind: "camera" | "file";
};

export type PreparedLicence = {
  /** A display copy of the whole image (long side ≤ PREVIEW_SIDE). */
  preview: HTMLCanvasElement;
  /** Preview px per source px. */
  previewScale: number;
  /** The card's corners in source px, screen order [TL, TR, BR, BL], or null when not found. */
  detected: Quad | null;
  /** Where the editor starts: the detection, or a guess the person drags onto the card. */
  initial: Quad;
};

const DETECT_SIDE = 800;
const PREVIEW_SIDE = 1600;
/** Largest canvas made whole (a canvas that size is safe on every phone, iOS Safari included). */
const SAFE_CANVAS_PIXELS = 16_000_000;
/** A decoded photo larger than this is kept reduced to SAFE_CANVAS_PIXELS for the corner step. */
const MAX_KEPT_PIXELS = 24_000_000;

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
}

/** Lets the browser free a canvas's backing store now (iOS counts them against a fixed budget). */
export function freeCanvas(c: HTMLCanvasElement | null | undefined): void {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

function context(c: HTMLCanvasElement, readBack = false): CanvasRenderingContext2D {
  const ctx = c.getContext("2d", readBack ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new Error("canvas 2d unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

/**
 * `region` of `image` drawn into a new w × h canvas. Large reductions go in
 * halving steps (Safari's drawImage is plain bilinear, which aliases fine
 * print when the factor is big), none of them larger than 8 MP: from a very
 * large photo the first step goes straight down to that (downscaleSteps).
 */
export function drawScaled(image: CanvasImageSource, region: Rect, w: number, h: number): HTMLCanvasElement {
  let src: CanvasImageSource = image;
  let r = region;
  let prev: HTMLCanvasElement | null = null;
  for (const size of downscaleSteps(r.width, r.height, Math.round(w), Math.round(h))) {
    const step = makeCanvas(size.width, size.height);
    context(step).drawImage(src, r.x, r.y, r.width, r.height, 0, 0, step.width, step.height);
    freeCanvas(prev);
    prev = step;
    src = step;
    r = { x: 0, y: 0, width: step.width, height: step.height };
  }
  const out = makeCanvas(w, h);
  const ctx = context(out, true);
  // JPEG has no transparency; a transparent PNG would otherwise turn black.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(src, r.x, r.y, r.width, r.height, 0, 0, out.width, out.height);
  freeCanvas(prev);
  return out;
}

export function readRgba(c: HTMLCanvasElement): Rgba {
  const d = context(c, true).getImageData(0, 0, c.width, c.height);
  return { width: d.width, height: d.height, data: d.data };
}

export function putRgba(c: HTMLCanvasElement, img: Rgba): void {
  c.width = img.width;
  c.height = img.height;
  const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  context(c).putImageData(data, 0, 0);
}

/**
 * A file from the gallery, the disk or the phone's camera app, decoded at
 * full resolution and upright (EXIF orientation applied). Same checks and
 * Polish messages as the rest of the verification (HEIC in Chrome, not an
 * image, over 30 MB). Above 24 MP only a copy reduced to 16 MP is kept (see
 * the module comment); the full decode is released at once.
 *
 * @throws VerificationImageError
 */
export async function loadLicenceFile(file: File): Promise<LicenceSource> {
  const d = await loadVerificationImage(file);
  if (d.width * d.height > MAX_KEPT_PIXELS) {
    try {
      const c = drawTurned(d.source, d.width, d.height, 0, SAFE_CANVAS_PIXELS);
      d.release();
      return sourceFromCanvas(c, "file");
    } catch {
      // No canvas that size (out of memory): carry on with the original.
    }
  }
  let released = false;
  return {
    image: d.source,
    width: d.width,
    height: d.height,
    kind: "file",
    release: () => {
      if (released) return;
      released = true;
      d.release();
    },
  };
}

export function sourceFromCanvas(c: HTMLCanvasElement, kind: LicenceSource["kind"]): LicenceSource {
  return { image: c, width: c.width, height: c.height, kind, release: () => freeCanvas(c) };
}

/**
 * `image` (w × h) turned clockwise by `rot` and, when it is larger than
 * `maxPixels`, scaled down to that — in one drawImage, so the full-size
 * turned copy never exists.
 */
function drawTurned(image: CanvasImageSource, w: number, h: number, rot: Rotation, maxPixels: number): HTMLCanvasElement {
  const s = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  const turned = rot === 90 || rot === 270;
  const ow = Math.max(1, Math.floor((turned ? h : w) * s));
  const oh = Math.max(1, Math.floor((turned ? w : h) * s));
  const c = makeCanvas(ow, oh);
  try {
    const ctx = context(c);
    ctx.translate(ow / 2, oh / 2);
    ctx.rotate((rot * Math.PI) / 180);
    // Along the image's own axes: turned a quarter, its width runs down the canvas.
    const dw = turned ? oh : ow;
    const dh = turned ? ow : oh;
    ctx.drawImage(image, 0, 0, w, h, -dw / 2, -dh / 2, dw, dh);
    return c;
  } catch (e) {
    freeCanvas(c);
    throw e;
  }
}

/**
 * The display copy and a first guess at the corners. `prior` (source px) is
 * where the card probably is — the live detection, mapped onto a still. When
 * the still itself yields nothing, a prior that came from a real detection
 * (`trustPrior`) is used as the detection, since it was found moments ago.
 * `start` (source px) is where the editor's corners begin when nothing was
 * found — the camera's guide frame, which the person lined the card up with;
 * it never counts as a detection. Without it: fallbackQuad.
 */
export function prepareLicencePhoto(
  src: LicenceSource,
  prior: Quad | null = null,
  trustPrior = false,
  start: Quad | null = null
): PreparedLicence {
  const W = src.width;
  const H = src.height;
  const ps = Math.min(1, PREVIEW_SIDE / Math.max(W, H));
  const preview = drawScaled(src.image, { x: 0, y: 0, width: W, height: H }, W * ps, H * ps);
  const previewScale = preview.width / W;
  const ds = Math.min(1, DETECT_SIDE / Math.max(preview.width, preview.height));
  const small =
    ds < 1
      ? drawScaled(preview, { x: 0, y: 0, width: preview.width, height: preview.height }, preview.width * ds, preview.height * ds)
      : preview;
  let detected: Quad | null = null;
  try {
    const gray = rgbaToGray(readRgba(small));
    const k = small.width / W;
    const det = detectCard(gray, { mode: "full", prior: prior ? scaleQuad(prior, k) : null, refine: true });
    if (det) detected = orderQuad(scaleQuad(det.quad, 1 / k));
  } finally {
    if (small !== preview) freeCanvas(small);
  }
  // A scan or a crop of just the card: a small find is a box inside it. The
  // corners start on the whole image, as an unconfirmed guess (detected: null
  // keeps the "check the corners" step before a single tap can save it).
  let startQuad = start ? orderQuad(start.map((p) => clampPt(p, W, H))) : null;
  if (detected && findInsideCardCrop(detected, W, H)) {
    detected = null;
    startQuad ??= fullImageQuad(W, H, 0.005);
  }
  if (!detected && prior && trustPrior) detected = orderQuad(prior);
  return { preview, previewScale, detected, initial: detected ?? startQuad ?? fallbackQuad(W, H) };
}

/** The corners as the output should stand: long side on top, plus `flip` half turns (the "Obróć" button). */
export function orientQuad(screenQuad: Quad, flip: boolean): Quad {
  return rotateCorners(screenQuad, landscapeTurns(screenQuad) + (flip ? 2 : 0));
}

/**
 * The straightened card from the full-resolution source. `quad` is in
 * source px, already oriented (orientQuad). `refine` fits the sides to the
 * edges at full resolution — right for an automatic detection, wrong for
 * corners the person placed by hand.
 */
export function warpLicence(src: LicenceSource, quad: Quad, { refine = false, maxLong = 2000 } = {}): Rgba {
  const plan = planWarp(quad, src.width, src.height, { maxLong });
  const crop = drawScaled(src.image, plan.crop, plan.cropW, plan.cropH);
  try {
    const rgba = readRgba(crop);
    let q = plan.quad;
    if (refine) q = refineQuad(rgbaToGray(rgba), q);
    return warpRgba(rgba, q, plan.out.width, plan.out.height);
  } finally {
    freeCanvas(crop);
  }
}

/** The card as the JPEG that gets uploaded (Rekognition-safe size, see verification-image.ts). */
export async function encodeLicence(card: Rgba): Promise<Blob | null> {
  const c = makeCanvas(card.width, card.height);
  try {
    putRgba(c, card);
    return await canvasToJpeg(c);
  } finally {
    freeCanvas(c);
  }
}

// ---------- live camera ----------

/**
 * One frame's `region` (video px), drawn at most `maxSide` px long into the
 * reusable `canvas`, as gray. Returns the scale (canvas px per video px).
 * The canvas is deliberately not `willReadFrequently`: a software canvas
 * would read the whole 4K frame back from the GPU and scale it on the CPU
 * several times a second; on the GPU only the ~480-px result is read back.
 */
export function grabVideoGray(
  video: HTMLVideoElement,
  region: Rect,
  maxSide: number,
  canvas: HTMLCanvasElement
): { gray: Gray; scale: number } {
  const s = Math.min(1, maxSide / Math.max(region.width, region.height));
  const w = Math.max(1, Math.round(region.width * s));
  const h = Math.max(1, Math.round(region.height * s));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = context(canvas);
  ctx.drawImage(video, region.x, region.y, region.width, region.height, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  return { gray: rgbaToGray({ width: w, height: h, data: d.data }), scale: w / region.width };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function thumbGray(image: CanvasImageSource, w: number, h: number): Gray {
  const s = 96 / Math.max(w, h);
  const c = drawScaled(image, { x: 0, y: 0, width: w, height: h }, Math.max(4, w * s), Math.max(4, h * s));
  try {
    return rgbaToGray(readRgba(c));
  } finally {
    freeCanvas(c);
  }
}

export type CapturedStill = {
  source: LicenceSource;
  /** Where the live detection (video px) lands on this still, as a prior for detection. */
  prior: Quad | null;
  /** The guide frame on this still: where the corner editor starts when nothing is found. */
  guide: Quad | null;
  /** True when it came from ImageCapture.takePhoto() at the camera's full resolution. */
  fullResolution: boolean;
};

/**
 * What the camera can take as a photo (ImageCapture, Chrome on Android),
 * found out when the camera starts: the guide frame is made small — the card
 * held farther away, where the lens can focus — only when a photo of clearly
 * more pixels than the stream will follow.
 */
export type DocumentPhoto = {
  capture: ImageCapture;
  /** The camera's largest photo, no flash. */
  settings: PhotoSettings;
  /** No flash, the camera's default size (when the largest is refused). */
  plain: PhotoSettings;
  /** Long side of the largest photo, px. */
  long: number;
};

export async function probeDocumentPhoto(track: MediaStreamTrack): Promise<DocumentPhoto | null> {
  if (typeof ImageCapture === "undefined" || track.readyState !== "live") return null;
  try {
    const capture = new ImageCapture(track);
    const caps = await withTimeout(capture.getPhotoCapabilities(), 1500);
    const w = caps.imageWidth?.max ?? 0;
    const h = caps.imageHeight?.max ?? 0;
    if (!(w > 0 && h > 0)) return null;
    const plain: PhotoSettings = caps.fillLightMode?.includes("off") ? { fillLightMode: "off" } : {};
    return { capture, plain, settings: { ...plain, imageWidth: w, imageHeight: h }, long: Math.max(w, h) };
  } catch {
    return null;
  }
}

/** Card long side (px) at which the video frame and the still are compared. */
const COMPARE_LONG = 640;

/** Blur of the card `quad` of `image`, straightened to `long` px (see cardBlurAt). */
function blurOfCard(image: CanvasImageSource, w: number, h: number, quad: Quad, long: number): number {
  const plan = planWarp(quad, w, h, { maxLong: long });
  const crop = drawScaled(image, plan.crop, plan.cropW, plan.cropH);
  try {
    return cardBlurAt(rgbaToGray(readRgba(crop)), plan.quad, plan.out.width, plan.out.height);
  } finally {
    freeCanvas(crop);
  }
}

function isTimeout(e: unknown): boolean {
  return e instanceof Error && e.message === "timeout";
}

/**
 * The picture for the corner editor. The video frame is grabbed first, at
 * the moment of the shutter (that frame is what was judged sharp and
 * steady). Where the camera can take a real photo (`photo`, from
 * probeDocumentPhoto: often 12 MP against the stream's 2 MP) it is taken
 * next, at its largest size and without flash, for up to 4 s, and used when
 * its orientation can be matched to the video (pickStillRotation; turned and,
 * above 24 MP, reduced to 16 MP on one canvas) — and when its card is not
 * clearly blurrier than the frame's at the frame's scale (the phone may
 * refocus during the capture, or the hand relax once the frame went green);
 * the frame is only preferred when its card is big enough on its own
 * (`videoMinLong`). Anything else — no API, an error, a timeout, a turn that
 * cannot be told — keeps the video frame. `liveQuad` and `guide` are in video px.
 */
export async function captureStill(
  video: HTMLVideoElement,
  {
    photo,
    liveQuad,
    guide,
    videoMinLong,
  }: { photo: DocumentPhoto | null; liveQuad: Quad | null; guide: Quad | null; videoMinLong: number }
): Promise<CapturedStill> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const frame = makeCanvas(vw, vh);
  context(frame).drawImage(video, 0, 0, vw, vh);
  const fromVideo = (): CapturedStill => ({
    source: sourceFromCanvas(frame, "camera"),
    prior: liveQuad,
    guide,
    fullResolution: false,
  });
  // A webcam's "photo" is its stream size: not worth the wait.
  if (!photo || photo.long <= Math.max(vw, vh) * 1.15 || photo.capture.track.readyState !== "live") return fromVideo();
  let bitmap: ImageBitmap | null = null;
  let source: LicenceSource | null = null;
  try {
    const deadline = performance.now() + 4000;
    let blob: Blob;
    try {
      blob = await withTimeout(photo.capture.takePhoto(photo.settings), 4000);
    } catch (e) {
      // A capture still running cannot be retried; a size the camera refuses can, at its default.
      if (isTimeout(e)) throw e;
      blob = await withTimeout(photo.capture.takePhoto(photo.plain), Math.max(500, deadline - performance.now()));
    }
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
    const sw = bitmap.width;
    const sh = bitmap.height;
    // Only worth it when the still really has more pixels than the stream.
    if (Math.max(sw, sh) <= Math.max(vw, vh) * 1.15) throw new Error("no gain");
    const rot = pickStillRotation(thumbGray(frame, vw, vh), thumbGray(bitmap, sw, sh));
    // A turn that cannot be told would map the live corners and the guide
    // across a portrait/landscape mismatch: the video frame is safer.
    if (rot === null) throw new Error("orientation unknown");
    if (rot === 0 && sw * sh <= MAX_KEPT_PIXELS) {
      const bmp = bitmap;
      source = { image: bmp, width: sw, height: sh, kind: "camera", release: () => bmp.close() };
    } else {
      const c = drawTurned(bitmap, sw, sh, rot, SAFE_CANVAS_PIXELS);
      bitmap.close();
      source = sourceFromCanvas(c, "camera");
    }
    bitmap = null;
    const still = source;
    const toStill = (q: Quad) => mapQuad(q, { width: vw, height: vh }, { width: still.width, height: still.height }, 0);
    const ref = liveQuad ?? guide;
    if (ref && longestSide(ref) >= videoMinLong) {
      try {
        const long = Math.max(64, Math.min(COMPARE_LONG, Math.round(longestSide(ref))));
        const frameBlur = blurOfCard(frame, vw, vh, ref, long);
        const stillBlur = blurOfCard(still.image, still.width, still.height, toStill(ref), long);
        if (stillClearlyBlurrier(stillBlur, frameBlur)) {
          still.release();
          return fromVideo();
        }
      } catch {
        // No comparison: keep the photo.
      }
    }
    freeCanvas(frame);
    return {
      source: still,
      prior: liveQuad ? toStill(liveQuad) : null,
      guide: guide ? toStill(guide) : null,
      fullResolution: true,
    };
  } catch {
    bitmap?.close();
    source?.release();
    return fromVideo();
  }
}

/**
 * Optional camera settings that help a document photo, applied only where
 * the browser reports them: continuous autofocus (Chrome on Android
 * otherwise may lock focus at start). Zoom is deliberately left at 1×: on
 * most phones a browser zoom is a digital crop, so holding the card twice as
 * far at 2× gives it half the real pixels — the guide frame's distance
 * (~20 cm) is already beyond the main camera's close-focus limit, and for a
 * real macro the person can use "Zrób zdjęcie aparatem telefonu".
 */
export async function tuneDocumentCamera(track: MediaStreamTrack): Promise<void> {
  try {
    const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { focusMode?: string[] };
    if (caps.focusMode?.includes("continuous")) {
      await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] });
    }
  } catch {
    // Not supported or refused: the camera's defaults are fine.
  }
}
