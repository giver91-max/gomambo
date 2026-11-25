"use client";

import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCoarsePointer } from "@/components/verification-qr-panel";
import {
  LicencePhotoReview,
  nextPaint,
  type QualityGateMemory,
} from "@/components/licence-photo-review";
import type { Quad, Rect } from "@/lib/card/types";
import { detectCard } from "@/lib/card/detect";
import {
  cardDistanceCm,
  cornerJitter,
  coverTransform,
  guideFrameLayout,
  FRAME_GATE,
  liveFit,
  longestSide,
  rectQuad,
} from "@/lib/card/geometry";
import { warpGray } from "@/lib/card/homography";
import { QUALITY, glareShareGray, liveBlur } from "@/lib/card/quality";
import { armStart, armStep, isArmed, type ArmState, type Disarm } from "@/lib/card/auto-capture";
import {
  captureStill,
  grabVideoGray,
  loadLicenceFile,
  prepareLicencePhoto,
  probeDocumentPhoto,
  tuneDocumentCamera,
  type DocumentPhoto,
  type LicenceSource,
  type PreparedLicence,
} from "@/lib/licence-photo";
import { UNREADABLE_IMAGE_MESSAGE, VerificationImageError } from "@/lib/verification-image";

const MAX_ATTEMPTS = 3;

type Side = "front" | "back";
type Phase = "idle" | "camera" | "processing" | "review";
type LiveState = "none" | "small" | "big" | "blur" | "glare" | "dark" | "ready";
/**
 * What the hint shows: the live state, or "manual" (card ready but the
 * automatic shot is disarmed — lib/card/auto-capture.ts) or "nocard" (no
 * card found for a while: point to the shutter).
 */
type HintKey = LiveState | "manual" | "nocard";

type HintText = Record<Exclude<HintKey, "none" | "manual">, string>;

// The card lies on a table; it is the phone that moves.
const HINTS_PHONE: HintText = {
  nocard: "Nie widać karty? Zrób zdjęcie okrągłym przyciskiem na dole.",
  small: "Przybliż telefon, aż karta wypełni ramkę",
  big: "Odsuń telefon — cała karta musi się zmieścić",
  // Live blur is as often a moving hand or dim light as a lens too close.
  blur: "Obraz jest nieostry — trzymaj telefon nieruchomo, trochę dalej od karty",
  glare: "Odblask na karcie — przechyl lekko telefon",
  dark: "Za ciemno — włącz światło",
  ready: "Nie ruszaj telefonem…",
};

// A webcam stays put; it is the card that moves.
const HINTS_DESKTOP: HintText = {
  nocard: "Nie widać karty? Zrób zdjęcie okrągłym przyciskiem na dole.",
  small: "Przybliż kartę do kamery, aż wypełni ramkę",
  big: "Odsuń kartę — musi się cała zmieścić w ramce",
  blur: "Obraz jest nieostry — trzymaj kartę nieruchomo, trochę dalej od kamery",
  glare: "Światło odbija się od karty — przechyl ją lekko",
  dark: "Za ciemno — włącz światło",
  ready: "Nie ruszaj kartą…",
};

const HINT_NONE: Record<Side, string> = {
  front: "Ustaw przód prawa jazdy w ramce",
  back: "Ustaw tył prawa jazdy w ramce",
};
/** On the back right after the front, which still lies face up. */
const HINT_TURN = "Odwróć kartę i ustaw tył w ramce";

// "Okrągły": two buttons sit at the bottom, and "Anuluj" is one of them.
const HINT_MANUAL: Record<Exclude<Disarm, null>, string> = {
  retake: "Naciśnij okrągły przycisk, żeby zrobić zdjęcie",
  back: "Jeśli w ramce jest już tył karty, naciśnij okrągły przycisk",
};

/** Under the hint once nothing has been ready for a while, whatever the hint says. */
const SHUTTER_TIP = "Możesz też zrobić zdjęcie okrągłym przyciskiem.";

/** Live analysis: at most this often, slower when one pass takes long (a weak phone). */
const TICK_MIN_MS = 160;
const TICK_MAX_MS = 600;
/** The hint changes at most this often, so it can be read (and a screen reader is not flooded). */
const HINT_HOLD_MS = 700;
/** No auto-capture this soon after the camera opens. */
const ARM_DELAY_MS = 1000;
/** How long the card must stay detected, sharp and steady before the automatic shot. */
const STEADY_MS = 700;
/** Corner movement between passes, as a share of the frame width, that still counts as steady. */
const STEADY_JITTER = 0.025;
/**
 * Nothing ready for this long: the hint points to the shutter — instead of
 * "put the card in the frame" when no card is seen, and as a second line
 * under any other hint (too dark, blurred, too small…).
 */
const NO_CARD_HELP_MS = 5000;
/**
 * A still from takePhoto() makes the small guide frame worth it only when it
 * has clearly more pixels than the stream; otherwise the card comes from the
 * video frame and needs a bigger frame.
 */
const PHOTO_GAIN = 1.5;

function roundTo5(cm: number): number {
  return Math.max(10, Math.round(cm / 5) * 5);
}

function sideFromLabel(label: string): Side {
  return /ty[łl]/i.test(label) ? "back" : "front";
}

/**
 * Photos of a physical document, for the phone route (and the profile form
 * on a phone). The rear camera shows a guide frame; the card is found live
 * in it, the frame turns green when the card is in, sharp and steady, and
 * the photo then takes itself — the shutter and "Anuluj" stay available the
 * whole time. Whatever the source (this camera, the phone's own camera app,
 * a file), the next step is the same: the corners of the card on the photo,
 * then the card alone, straightened, checked for blur, glare and size, and
 * only then handed to `onConfirm` as a JPEG. There is no skip: the
 * verification cannot be completed without both sides of the licence.
 */
export function DocumentPhotoCapture({
  label,
  onConfirm,
  isSubmitting = false,
  autoStart = false,
  side: sideProp,
}: {
  label: string;
  onConfirm: (blob: Blob) => void;
  isSubmitting?: boolean;
  autoStart?: boolean;
  side?: Side;
}) {
  const side = sideProp ?? sideFromLabel(label);
  const isTouch = useCoarsePointer();
  const hints = isTouch ? HINTS_PHONE : HINTS_DESKTOP;
  const hintText = (key: HintKey, disarm: Disarm): string =>
    key === "none"
      ? disarm === "back"
        ? HINT_TURN
        : HINT_NONE[side]
      : key === "manual"
        ? HINT_MANUAL[disarm ?? "retake"]
        : hints[key];

  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const shutterRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const grabCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const reviewRef = useRef<{ source: LicenceSource; prepared: PreparedLicence } | null>(null);
  const gateRef = useRef<QualityGateMemory>({ weak: 0, overridden: false });
  const frameRef = useRef<Rect | null>(null);
  const frameFracRef = useRef(0.55);
  const photoRef = useRef<DocumentPhoto | null>(null);
  // Whether probeDocumentPhoto has answered for this camera session.
  const probeDoneRef = useRef(false);
  // Every camera start, cancel and unmount bumps it: a stream or a shot that
  // resolves for an older session is stopped and dropped, never shown.
  const sessionRef = useRef(0);
  const mountedRef = useRef(false);
  // The corners (video px) at the moment of the last shot: a retake waits
  // until the card has moved away from them (lib/card/auto-capture.ts).
  const shotQuadRef = useRef<Quad | null>(null);
  const liveRef = useRef({
    startedAt: 0,
    arm: armStart(null) as ArmState,
    lastReadyAt: 0,
    lastQuad: null as Quad | null,
    lastQuadVideo: null as Quad | null,
    steadySince: 0,
    shownKey: "none" as HintKey,
    shownDisarm: null as Disarm,
    shownTip: false,
    shownAt: 0,
    capturing: false,
  });

  const [phase, setPhase] = useState<Phase>("idle");
  const [starting, setStarting] = useState(false);
  // startCamera may be the first render's copy (autoStart runs from a mount
  // effect, before useCoarsePointer has answered): what it calls later reads
  // the current values through these refs, never its own stale closure.
  // Failed camera starts so far (the message counts them).
  const attemptsRef = useRef(0);
  const layoutRef = useRef<() => void>(() => {});
  const [error, setError] = useState<string | null>(null);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [frame, setFrame] = useState<Rect | null>(null);
  // The frame's real width as a share of the stream's short side (it is
  // capped by the free height, on a phone held sideways most of all).
  const [frameFrac, setFrameFrac] = useState(0.55);
  const [hint, setHint] = useState<{ key: HintKey; disarm: Disarm; tip: boolean }>({
    key: "none",
    disarm: null,
    tip: false,
  });
  const [busyShot, setBusyShot] = useState(false);
  // A phone whose browser camera cannot give a readable card at a distance it
  // can focus at: the phone's own camera is offered right in the camera view.
  const [limited, setLimited] = useState(false);
  const [review, setReview] = useState<{
    source: LicenceSource;
    prepared: PreparedLicence;
    minLongSide?: number;
    /** The card came from such a camera's video frame (see `limited`). */
    limited?: boolean;
  } | null>(null);

  function stopTracks() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  function releaseReview() {
    const r = reviewRef.current;
    reviewRef.current = null;
    if (r) {
      r.source.release();
      r.prepared.preview.width = 0;
      r.prepared.preview.height = 0;
    }
    setReview(null);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current += 1;
      stopTracks();
      const r = reviewRef.current;
      if (r) {
        r.source.release();
        r.prepared.preview.width = 0;
        r.prepared.preview.height = 0;
      }
      if (grabCanvasRef.current) {
        grabCanvasRef.current.width = 0;
        grabCanvasRef.current.height = 0;
      }
    };
  }, []);

  // Where the guide frame goes, from the overlay's size and the stream's.
  function layoutFrame() {
    const overlay = overlayRef.current;
    const video = videoRef.current;
    if (!overlay || !video) return;
    const r = overlay.getBoundingClientRect();
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!r.width || !r.height) return;
    // Phone: a small frame, so the card is held ~20 cm away — closer, the main
    // camera cannot focus and the photo came out soft. Only where the card will
    // have the pixels at that distance: a 4K stream, or a camera that has said
    // (probeDocumentPhoto) that its photo is clearly bigger than the stream. A
    // 1080p stream without one gets a bigger frame, or the card would be ~600
    // px. Webcam: the frame as large as it fits, since a 720p webcam needs
    // every pixel and is not focus-limited at arm's length.
    const photo = photoRef.current;
    const hiRes =
      Math.min(vw, vh) >= 1800 || (vw > 0 && photo !== null && photo.long >= PHOTO_GAIN * Math.max(vw, vh));
    frameFracRef.current = isTouch ? (hiRes ? 0.55 : 0.7) : 0.85;
    // Known only once the camera has said whether it can take a bigger photo.
    setLimited(isTouch && vw > 0 && probeDoneRef.current && !hiRes);
    const rect = guideFrameLayout({
      vpW: r.width,
      vpH: r.height,
      videoW: vw,
      videoH: vh,
      frameFrac: frameFracRef.current,
      maxWidthFrac: 0.9,
      reservedTop: 88,
      reservedBottom: isTouch ? 150 : 120,
    });
    frameRef.current = rect;
    setFrame(rect);
    const t = vw > 0 && vh > 0 ? coverTransform(r.width, r.height, vw, vh) : null;
    setFrameFrac(t ? rect.width / (Math.min(vw, vh) * t.scale) : frameFracRef.current);
  }
  layoutRef.current = layoutFrame;

  // The <video> element only mounts in the camera phase, so the stream is
  // attached here, after it has committed to the DOM.
  useEffect(() => {
    if (phase !== "camera") return;
    const video = videoRef.current;
    if (video && streamRef.current) video.srcObject = streamRef.current;
    layoutFrame();
    const onResize = () => layoutFrame();
    window.addEventListener("resize", onResize);
    video?.addEventListener("loadedmetadata", onResize);
    // The stream's own size changes when the phone turns.
    video?.addEventListener("resize", onResize);
    shutterRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelCamera();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onResize);
      video?.removeEventListener("loadedmetadata", onResize);
      video?.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per camera session
  }, [phase, isTouch]);

  // The live loop: find the card in the frame, say what to fix, shoot when ready.
  useEffect(() => {
    if (phase !== "camera") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = true;
    const live = liveRef.current;
    if (!grabCanvasRef.current) grabCanvasRef.current = document.createElement("canvas");
    const canvas = grabCanvasRef.current;

    const show = (key: HintKey, tip: boolean, now: number) => {
      const disarm = live.arm.disarm;
      if (key === live.shownKey && disarm === live.shownDisarm && tip === live.shownTip) return;
      if (now - live.shownAt < HINT_HOLD_MS) return;
      live.shownKey = key;
      live.shownDisarm = disarm;
      live.shownTip = tip;
      live.shownAt = now;
      setHint({ key, disarm, tip });
    };

    const analyse = () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      const fv = guideInVideo();
      if (!fv) return;
      const now = performance.now();
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const px = 0.25 * fv.width;
      const py = 0.25 * fv.height;
      const rx0 = Math.max(0, fv.x - px);
      const ry0 = Math.max(0, fv.y - py);
      const region = {
        x: rx0,
        y: ry0,
        width: Math.min(vw, fv.x + fv.width + px) - rx0,
        height: Math.min(vh, fv.y + fv.height + py) - ry0,
      };
      if (region.width < 8 || region.height < 8) return;
      const { gray, scale } = grabVideoGray(video, region, 480, canvas);
      const fg = {
        x: (fv.x - region.x) * scale,
        y: (fv.y - region.y) * scale,
        width: fv.width * scale,
        height: fv.height * scale,
      };
      // Brightness inside the frame.
      let sum = 0;
      let n = 0;
      const x0 = Math.max(0, Math.floor(fg.x));
      const x1 = Math.min(gray.width, Math.ceil(fg.x + fg.width));
      const y0 = Math.max(0, Math.floor(fg.y));
      const y1 = Math.min(gray.height, Math.ceil(fg.y + fg.height));
      for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) {
        sum += gray.data[y * gray.width + x];
        n++;
      }
      const dark = n > 0 && sum / n < 45;

      const det = detectCard(gray, { mode: "guided", frame: fg, refine: true });
      let state: LiveState;
      if (!det) {
        state = dark ? "dark" : "none";
        live.lastQuad = null;
        live.lastQuadVideo = null;
        live.steadySince = 0;
      } else {
        const fit = liveFit(det.quad, fg, gray.width, gray.height);
        if (fit !== "ok") state = fit;
        else if (dark) state = "dark";
        else {
          const card = warpGray(gray, det.quad, 320, 202);
          if (liveBlur(card) > QUALITY.liveMaxBlur) state = "blur";
          else if (glareShareGray(card) > QUALITY.liveMaxGlare) state = "glare";
          else state = "ready";
        }
        const steady = live.lastQuad !== null && cornerJitter(live.lastQuad, det.quad) < STEADY_JITTER * fg.width;
        if (state !== "ready") live.steadySince = 0;
        else if (!steady || !live.steadySince) live.steadySince = now;
        live.lastQuad = det.quad;
        live.lastQuadVideo = det.quad.map((p) => ({ x: p.x / scale + region.x, y: p.y / scale + region.y })) as Quad;
      }
      if (state === "ready") live.lastReadyAt = now;
      const wasArmed = isArmed(live.arm);
      live.arm = armStep(live.arm, { quad: live.lastQuadVideo, ready: state === "ready", frameWidth: fv.width });
      // Steadiness counts from the moment the automatic shot is allowed again.
      if (!wasArmed && isArmed(live.arm)) live.steadySince = state === "ready" ? now : 0;
      const armed = isArmed(live.arm);
      // Until the automatic shot is allowed, no green frame and no "Nie ruszaj…".
      const stuck = now - live.lastReadyAt >= NO_CARD_HELP_MS;
      let key: HintKey = state;
      if (state === "ready" && !armed) key = "manual";
      else if (state === "none" && stuck) key = "nocard";
      show(key, stuck && key !== "nocard", now);
      if (armed && now - live.startedAt >= ARM_DELAY_MS && state === "ready" && live.steadySince && now - live.steadySince >= STEADY_MS) {
        void shoot();
      }
    };

    const tick = () => {
      if (!running) return;
      let dt = 0;
      if (!document.hidden && !live.capturing) {
        const t0 = performance.now();
        try {
          analyse();
        } catch {
          // A failed pass (a frame not ready yet) is simply skipped.
        }
        dt = performance.now() - t0;
      }
      if (running) timer = setTimeout(tick, Math.min(TICK_MAX_MS, Math.max(TICK_MIN_MS, 4 * dt)));
    };
    timer = setTimeout(tick, TICK_MIN_MS);
    return () => {
      running = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per camera session
  }, [phase]);

  /** The guide frame in video px (null before the camera has a size). */
  function guideInVideo(): Rect | null {
    const video = videoRef.current;
    const overlay = overlayRef.current;
    const fr = frameRef.current;
    if (!video || !overlay || !fr || !video.videoWidth || !video.videoHeight) return null;
    const o = overlay.getBoundingClientRect();
    const t = coverTransform(o.width, o.height, video.videoWidth, video.videoHeight);
    return {
      x: (fr.x + t.offsetX) / t.scale,
      y: (fr.y + t.offsetY) / t.scale,
      width: fr.width / t.scale,
      height: fr.height / t.scale,
    };
  }

  async function startCamera(afterRetake = false) {
    const session = ++sessionRef.current;
    stopTracks();
    setError(null);
    setCameraFailed(false);
    setStarting(true);
    setPhase("idle");
    try {
      // Soft ("ideal") constraints: a camera that cannot do 4K gives its best
      // instead of failing. 4K, not 1440p: iOS Safari only has 1080p and 4K
      // presets and rounds 1440p down. The card is cut out of this frame (or
      // of a full-resolution photo, where the browser can take one).
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "environment",
          width: { ideal: 3840 },
          height: { ideal: 2160 },
        },
      });
      // Cancelled, unmounted or started again while the permission prompt was
      // open: this stream belongs to nobody — turn the camera off again.
      if (session !== sessionRef.current || !mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      photoRef.current = null;
      probeDoneRef.current = false;
      setLimited(false);
      const track = stream.getVideoTracks()[0];
      if (track) {
        void tuneDocumentCamera(track);
        void probeDocumentPhoto(track).then((photo) => {
          if (session !== sessionRef.current) return;
          photoRef.current = photo;
          probeDoneRef.current = true;
          layoutRef.current();
        });
      } else {
        probeDoneRef.current = true;
      }
      const live = liveRef.current;
      const now = performance.now();
      live.startedAt = now;
      // Right after a rejected shot, or on the back while the front still lies
      // face up, the camera does not shoot by itself until something changes.
      const disarm: Disarm = afterRetake ? "retake" : side === "back" ? "back" : null;
      live.arm = armStart(disarm, afterRetake ? shotQuadRef.current : null);
      live.lastReadyAt = now;
      live.lastQuad = null;
      live.lastQuadVideo = null;
      live.steadySince = 0;
      live.shownKey = "none";
      live.shownDisarm = disarm;
      live.shownTip = false;
      live.shownAt = 0;
      live.capturing = false;
      setHint({ key: "none", disarm, tip: false });
      setBusyShot(false);
      setPhase("camera");
    } catch {
      if (session !== sessionRef.current || !mountedRef.current) return;
      const next = attemptsRef.current + 1;
      attemptsRef.current = next;
      setCameraFailed(true);
      setPhase("idle");
      setError(
        next >= MAX_ATTEMPTS
          ? "Nie udało się włączyć aparatu. Zezwól tej stronie na dostęp do kamery w ustawieniach przeglądarki, odśwież stronę i spróbuj ponownie."
          : `Nie udało się włączyć aparatu (próba ${next} z ${MAX_ATTEMPTS}). Sprawdź, czy przeglądarka ma zgodę na użycie kamery.`
      );
    } finally {
      if (session === sessionRef.current && mountedRef.current) setStarting(false);
    }
  }

  // Auto-continue straight into the next capture instead of making the
  // user tap "start camera" again right after finishing the previous shot.
  useEffect(() => {
    if (autoStart) void startCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cancelCamera() {
    sessionRef.current += 1;
    liveRef.current.capturing = false;
    stopTracks();
    setBusyShot(false);
    setStarting(false);
    setPhase("idle");
    requestAnimationFrame(() => startRef.current?.focus());
  }

  /**
   * The size gate for the card from this shot: the usual 1000 px, lowered only
   * as far as the guide frame forces it — to FRAME_GATE of the frame's width
   * in the picture's own px (`frameLong`), below what the live view already
   * calls fitting (liveFit: 60 % of the frame's area, 77 % of its width). So a
   * card the frame turned green for is never then called too small. On a
   * phone whose stream is under 1800 px and that gave no bigger photo
   * (`limited`) it stays at 800 px: such a camera cannot give a readable card
   * at a distance it can focus at, and the phone's own camera is suggested.
   */
  function sizeGate(frameLong: number, limited: boolean): number {
    const frameBased = Math.round(Math.min(QUALITY.minLongSide, FRAME_GATE * frameLong));
    return limited ? Math.max(800, frameBased) : frameBased;
  }

  async function shoot() {
    const live = liveRef.current;
    const video = videoRef.current;
    const session = sessionRef.current;
    if (live.capturing || !video || !video.videoWidth) return;
    // The camera was cancelled, the component unmounted, or another session began.
    const stale = () => session !== sessionRef.current || !mountedRef.current;
    live.capturing = true;
    setBusyShot(true);
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const fv = guideInVideo();
    const lowStream = isTouch && Math.min(vw, vh) < 1800;
    // Without a frame yet (a shutter tap in the first instant), as if it filled the short side.
    const minLong = sizeGate(fv?.width ?? Math.min(vw, vh), lowStream);
    const liveQuad = live.lastQuadVideo;
    shotQuadRef.current = liveQuad;
    try {
      const still = await captureStill(video, {
        photo: photoRef.current,
        liveQuad,
        guide: fv ? rectQuad(fv) : null,
        videoMinLong: minLong,
      });
      if (stale()) {
        still.source.release();
        return;
      }
      stopTracks();
      setPhase("processing");
      await nextPaint();
      if (stale()) {
        still.source.release();
        return;
      }
      const prepared = prepareLicencePhoto(still.source, still.prior, Boolean(still.prior), still.guide);
      // A video frame is as good as this camera gets: only call the card
      // "too small" when it is clearly smaller than the frame it was meant to fill.
      const limitedShot = lowStream && !still.fullResolution;
      // The frame on the picture actually used (the still has its own px).
      const minLongSide = still.fullResolution
        ? sizeGate(still.guide ? longestSide(still.guide) : QUALITY.minLongSide / FRAME_GATE, false)
        : minLong;
      reviewRef.current = { source: still.source, prepared };
      setReview({ source: still.source, prepared, minLongSide, limited: limitedShot });
      setPhase("review");
    } catch {
      if (stale()) return;
      stopTracks();
      setPhase("idle");
      setError("Nie udało się zrobić zdjęcia. Spróbuj ponownie.");
    } finally {
      if (!stale()) {
        live.capturing = false;
        setBusyShot(false);
      }
    }
  }

  async function pickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    // A camera still starting (or running) gives way to the picked photo.
    const session = ++sessionRef.current;
    const stale = () => session !== sessionRef.current || !mountedRef.current;
    stopTracks();
    setStarting(false);
    setError(null);
    releaseReview();
    setPhase("processing");
    await nextPaint();
    if (stale()) return;
    let source: LicenceSource | null = null;
    try {
      source = await loadLicenceFile(file);
      if (stale()) {
        source.release();
        return;
      }
      const prepared = prepareLicencePhoto(source);
      reviewRef.current = { source, prepared };
      setReview({ source, prepared });
      setPhase("review");
    } catch (err) {
      source?.release();
      if (stale()) return;
      setError(err instanceof VerificationImageError ? err.message : UNREADABLE_IMAGE_MESSAGE);
      setPhase("idle");
    }
  }

  function retake() {
    const kind = review?.source.kind;
    releaseReview();
    if (kind === "file") {
      setPhase("idle");
      fileRef.current?.click();
      return;
    }
    void startCamera(true);
  }

  // From a weak camera result straight to the other route. Synchronous in the
  // click, or the browser would not open the file picker / camera app.
  function switchToOtherRoute() {
    releaseReview();
    setPhase("idle");
    fileRef.current?.click();
  }

  // The phone's own camera from the camera view: the picker opens in this tap
  // (browsers open it only from one), and the browser camera is switched off.
  function openPhoneCamera() {
    fileRef.current?.click();
    cancelCamera();
  }

  function cancelReview() {
    releaseReview();
    setPhase("idle");
    requestAnimationFrame(() => startRef.current?.focus());
  }

  const nativeLabel = isTouch ? "Zrób zdjęcie aparatem telefonu" : "Wybierz zdjęcie z dysku";
  // One input for the whole life of the component: a retake from the corner
  // step opens it while the screen changes, and an input unmounted in
  // between would never report the picked file.
  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept="image/*"
      capture="environment"
      className="hidden"
      onChange={pickFile}
    />
  );

  return (
    <>
      {fileInput}
      {renderPhase()}
    </>
  );

  function renderPhase() {
    if (phase === "review" && review) {
      const fromCamera = review.source.kind === "camera";
      return (
        <div className="flex w-full flex-col items-center gap-4">
          <LicencePhotoReview
            source={review.source}
            prepared={review.prepared}
            side={side}
            // On a phone the input opens the camera app (capture), not the gallery.
            retakeLabel={!fromCamera && !isTouch ? "Wybierz inne zdjęcie" : "Zrób ponownie"}
            copy={
              fromCamera ? (isTouch ? (review.limited ? "cameraLowRes" : "camera") : "webcam") : isTouch ? "native" : "file"
            }
            alternative={fromCamera ? { label: nativeLabel, onClick: switchToOtherRoute } : undefined}
            onRetake={retake}
            onCancel={cancelReview}
            onConfirm={onConfirm}
            isSubmitting={isSubmitting}
            minLongSide={review.minLongSide}
            gate={gateRef}
          />
        </div>
      );
    }

    if (phase === "processing") {
      return (
        <div className="flex flex-col items-center gap-3 text-center" role="status">
          <p className="text-sm text-muted-foreground">Przygotowuję zdjęcie…</p>
        </div>
      );
    }

    if (phase === "camera") {
      const ready = hint.key === "ready";
      const found = hint.key !== "none" && hint.key !== "nocard" && hint.key !== "dark";
      const distance = roundTo5(cardDistanceCm(frameFrac));
      return (
        // z-[60]: above the cookie banner (z-50, rendered after the page in the
        // root layout), which would otherwise cover the shutter and "Anuluj" —
        // on a phone that has never been on GoMambo it is always there.
        <div
          ref={overlayRef}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          className="fixed inset-0 z-[60] bg-black"
        >
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 h-full w-full object-cover"
          />
          {frame && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute rounded-2xl border-[3px] transition-colors ${
                ready ? "border-green-400" : found ? "border-amber-300" : "border-white"
              }`}
              style={{
                left: frame.x,
                top: frame.y,
                width: frame.width,
                height: frame.height,
                boxShadow: "0 0 0 2000px rgba(0,0,0,0.55)",
              }}
            />
          )}
          <div className="absolute inset-x-0 top-0 z-10 flex justify-center px-6 pt-5">
            {/* The shutter tip is a second line here rather than under the
                frame: on a phone held sideways only ~20 px are left between
                the frame and the shutter. */}
            <p
              aria-live="polite"
              className="rounded-xl bg-black/60 px-4 py-2 text-center text-sm text-white"
            >
              {busyShot
                ? isTouch
                  ? "Robię zdjęcie — nie ruszaj telefonem…"
                  : "Robię zdjęcie — nie ruszaj kartą…"
                : hintText(hint.key, hint.disarm)}
              {!busyShot && hint.tip && (
                <span className="mt-0.5 block text-xs text-white/85">{SHUTTER_TIP}</span>
              )}
            </p>
          </div>
          {frame && isTouch && (
            <div
              className="absolute inset-x-0 z-10 flex justify-center px-6"
              style={{ top: frame.y + frame.height + 12 }}
            >
              <p className="rounded-xl bg-black/60 px-3 py-1 text-center text-xs text-white">
                {limited
                  ? "Ostrzejsze zdjęcie zrobisz aparatem telefonu (przycisk na dole)"
                  : `Trzymaj telefon ok. ${distance} cm od karty`}
              </p>
            </div>
          )}
          {/* The shutter stays in the middle; "Aparat telefonu" only where the
              browser camera cannot give a readable card (`limited`). */}
          <div className="absolute inset-x-0 bottom-0 z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-3 pb-8">
            <Button type="button" variant="secondary" size="lg" className="justify-self-end" onClick={cancelCamera}>
              Anuluj
            </Button>
            <button
              ref={shutterRef}
              type="button"
              onClick={() => void shoot()}
              aria-label="Zrób zdjęcie"
              className="size-18 rounded-full border-4 border-white bg-white/20 outline-none focus-visible:ring-4 focus-visible:ring-sky-400 active:bg-white/40"
            />
            {limited ? (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="h-auto min-h-10 justify-self-start py-1 leading-tight whitespace-normal"
                onClick={openPhoneCamera}
              >
                Aparat telefonu
              </Button>
            ) : (
              <span />
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <button
          ref={startRef}
          type="button"
          className={buttonVariants({ size: "lg", className: "w-full max-w-xs" })}
          onClick={() => void startCamera()}
          disabled={starting}
        >
          {starting ? "Włączam aparat…" : label}
        </button>
        <p className="max-w-xs text-sm text-muted-foreground">
          {/* A webcam stays put and the card is held up to it (HINTS_DESKTOP). */}
          {isTouch
            ? "Połóż prawo jazdy na gładkim, ciemnym tle i zadbaj o dobre światło."
            : "Trzymaj prawo jazdy nieruchomo przed kamerą, w dobrym świetle."}
        </p>
        {error && <p className="max-w-xs text-sm text-destructive">{error}</p>}
        {cameraFailed && (
          // The error above already says the camera did not start: only the way forward here.
          <p className="max-w-xs text-sm text-muted-foreground">
            {isTouch
              ? "Możesz też zrobić zdjęcie zwykłym aparatem telefonu i potem dopasować rogi karty."
              : "Możesz też wybrać zdjęcie prawa jazdy z dysku i potem dopasować rogi karty."}
          </p>
        )}
        <Button
          type="button"
          variant={cameraFailed ? "default" : "outline"}
          size="lg"
          className="w-full max-w-xs"
          // Not disabled while the camera is starting: a permission prompt can
          // stay open (Firefox), and pickFile drops a stream that arrives late.
          onClick={() => fileRef.current?.click()}
        >
          {nativeLabel}
        </Button>
      </div>
    );
  }
}
