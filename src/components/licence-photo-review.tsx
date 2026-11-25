"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCoarsePointer } from "@/components/verification-qr-panel";
import type { Pt, Quad, Rect, Rgba } from "@/lib/card/types";
import {
  clampPt,
  cornerJitter,
  isConvex,
  orderQuad,
  quadArea,
  quadBounds,
  quadLooksCardShaped,
  scaleQuad,
  stageLayout,
} from "@/lib/card/geometry";
import { warpRgba } from "@/lib/card/homography";
import { assessCard, type QualityIssue } from "@/lib/card/quality";
import {
  encodeLicence,
  orientQuad,
  putRgba,
  readRgba,
  warpLicence,
  type LicenceSource,
  type PreparedLicence,
} from "@/lib/licence-photo";

/** What the quality gate remembers for one side of the licence, across retakes. Kept by the parent. */
export type QualityGateMemory = { weak: number; overridden: boolean };

type Side = "front" | "back";

const SIDE_NAME: Record<Side, string> = { front: "przód prawa jazdy", back: "tył prawa jazdy" };

const CORNER_LABELS = ["Lewy górny róg", "Prawy górny róg", "Prawy dolny róg", "Lewy dolny róg"];

/**
 * Which advice fits where the photo came from: the camera in the browser on
 * a phone ("camera") or on a computer ("webcam"), the phone's own camera app
 * ("native": the file input on a phone opens it), or a picked file ("file").
 * "cameraLowRes": the browser camera on a phone whose stream is too small for
 * a readable card at a distance it can focus at (under 1800 px across, and no
 * full-resolution photo) — there a small card means: use the phone's camera.
 */
export type ReviewCopy = "camera" | "cameraLowRes" | "webcam" | "native" | "file";

// `blurOnly`: the blur advice without the distance tip, for when the card is
// also too small ("hold it farther" next to "come closer" would contradict).
const ISSUE_TEXT: Record<ReviewCopy, Record<QualityIssue | "blurOnly", string>> = {
  camera: {
    blur: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz, trzymając telefon nieruchomo i trochę dalej od karty, albo użyj aparatu telefonu — lepiej ustawia ostrość z bliska.",
    blurOnly: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz, trzymając telefon nieruchomo, albo użyj aparatu telefonu — lepiej ustawia ostrość z bliska.",
    glare: "Odblask zasłania część karty. Zrób zdjęcie jeszcze raz, lekko przechylając telefon.",
    small: "Karta jest na zdjęciu za mała, żeby odczytać dane. Zrób zdjęcie jeszcze raz tak, żeby karta wypełniła ramkę, albo użyj aparatu telefonu.",
  },
  cameraLowRes: {
    blur: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Najlepiej zrób je aparatem telefonu — przycisk poniżej.",
    blurOnly: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Najlepiej zrób je aparatem telefonu — przycisk poniżej.",
    glare: "Odblask zasłania część karty. Zrób zdjęcie jeszcze raz, lekko przechylając telefon.",
    small: "Aparat w przeglądarce daje na tym telefonie za mało szczegółów, żeby odczytać dane z karty. Zrób zdjęcie aparatem telefonu — przycisk poniżej.",
  },
  webcam: {
    blur: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz — trzymaj kartę nieruchomo, nie za blisko kamery.",
    blurOnly: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz — trzymaj kartę nieruchomo.",
    glare: "Odblask zasłania część karty. Zrób zdjęcie jeszcze raz, lekko przechylając kartę.",
    small: "Karta jest na zdjęciu za mała, żeby odczytać dane. Zrób zdjęcie jeszcze raz tak, żeby karta wypełniła ramkę, albo wybierz zdjęcie z dysku.",
  },
  native: {
    blur: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz — trzymaj telefon nieruchomo, trochę dalej od karty.",
    blurOnly: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Zrób je jeszcze raz — trzymaj telefon nieruchomo.",
    glare: "Odblask zasłania część karty. Zrób zdjęcie jeszcze raz, lekko przechylając telefon.",
    small: "Karta jest na zdjęciu za mała, żeby odczytać dane. Zrób zdjęcie jeszcze raz, bliżej karty.",
  },
  file: {
    blur: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Wybierz ostrzejsze zdjęcie albo zrób nowe — trzymaj telefon trochę dalej i nieruchomo.",
    blurOnly: "Zdjęcie jest nieostre i dane mogą być nieczytelne. Wybierz ostrzejsze zdjęcie albo zrób nowe — trzymaj telefon nieruchomo.",
    glare: "Odblask zasłania część karty. Wybierz inne zdjęcie albo zrób nowe, lekko przechylając kartę albo telefon.",
    small: "Karta jest na zdjęciu za mała, żeby odczytać dane. Zrób zdjęcie bliżej albo wybierz inne.",
  },
};

function issueTexts(copy: ReviewCopy, issues: QualityIssue[]): string[] {
  const t = ISSUE_TEXT[copy];
  return issues.map((i) => (i === "blur" && issues.includes("small") ? t.blurOnly : t[i]));
}

/** Free space (px) around the photo in the corner editor, so a corner on its edge keeps a whole handle. */
const STAGE_PAD_TOUCH = 28;
const STAGE_PAD_MOUSE = 24;

/**
 * An object URL for a blob, made after the blob is shown and revoked when it
 * changes or the component unmounts. Made in an effect, never next to the
 * state update: a component that unmounts in the same render (the profile
 * form closes the editor as soon as the photo is confirmed) would otherwise
 * leave a URL of a cut-out identity document alive until the page reloads.
 */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** Lets React paint ("Przygotowuję zdjęcie…") before a long synchronous step. */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/**
 * Where the stage shows the image: a crop around a small card so it is at
 * least ~70 % of the stage's width (the profile form's table photo had the
 * card at a third of a 330-px wide picture), or the whole image.
 */
function zoomedView(q: Quad, w: number, h: number): Rect | null {
  const b = quadBounds(q);
  if (b.width >= 0.4 * w && b.height >= 0.4 * h) return null;
  const mx = 0.25 * b.width;
  const my = 0.25 * b.height;
  const x0 = Math.max(0, b.x - mx);
  const y0 = Math.max(0, b.y - my);
  const x1 = Math.min(w, b.x + b.width + mx);
  const y1 = Math.min(h, b.y + b.height + my);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The corner editor: the photo with the detected quadrilateral and four
 * draggable corners (mouse, touch, keyboard). Corners are in preview px and
 * can go anywhere on the photo; when one is taken past the edge of a zoomed
 * `view`, `onLeaveView` lets the parent show the whole photo.
 */
function CornerStage({
  preview,
  quad,
  onChange,
  view,
  pad,
  onLeaveView,
  className,
}: {
  preview: HTMLCanvasElement;
  quad: Quad;
  onChange: (q: Quad) => void;
  view: Rect;
  pad: number;
  onLeaveView?: () => void;
  className?: string;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [draft, setDraft] = useState<Quad | null>(null);
  const [drag, setDrag] = useState<{ index: number; px: number; py: number } | null>(null);
  const dragRef = useRef<{ index: number; offX: number; offY: number; pointerId: number } | null>(null);
  const shown = draft ?? quad;

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lay = useMemo(() => (size.w && size.h ? stageLayout(view, size.w, size.h, pad) : null), [view, size, pad]);

  // The photo itself: redrawn only when the stage or the view changes.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !lay) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.max(1, Math.round(size.w * dpr));
    c.height = Math.max(1, Math.round(size.h * dpr));
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(preview, view.x, view.y, view.width, view.height, lay.dx, lay.dy, lay.dw, lay.dh);
  }, [preview, view, lay, size]);

  const toDisplay = useCallback(
    (p: Pt): Pt => (lay ? { x: lay.dx + (p.x - view.x) * lay.scale, y: lay.dy + (p.y - view.y) * lay.scale } : p),
    [lay, view]
  );
  const toPreview = useCallback(
    (p: Pt): Pt => (lay ? { x: view.x + (p.x - lay.dx) / lay.scale, y: view.y + (p.y - lay.dy) / lay.scale } : p),
    [lay, view]
  );
  // Corners stay on the photo — anywhere on it, not only in the zoomed view:
  // a corner taken past the view's edge (where the photo goes on) switches to
  // the whole photo.
  const place = useCallback(
    (p: Pt): Pt => {
      const leaves =
        (p.x < view.x && view.x > 0) ||
        (p.y < view.y && view.y > 0) ||
        (p.x > view.x + view.width && view.x + view.width < preview.width) ||
        (p.y > view.y + view.height && view.y + view.height < preview.height);
      if (leaves) onLeaveView?.();
      return clampPt(p, preview.width, preview.height);
    },
    [preview, view, onLeaveView]
  );

  function commit(next: Quad) {
    const ordered = orderQuad(next);
    // A crossed or collapsed outline is not a card: go back to the last good one.
    if (isConvex(ordered) && quadArea(ordered) > 64) onChange(ordered);
    setDraft(null);
  }

  function drawLoupe(index: number, q: Quad) {
    const c = loupeRef.current;
    if (!c || !lay) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const S = 100;
    if (c.width !== S * dpr) {
      c.width = S * dpr;
      c.height = S * dpr;
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, S, S);
    // 2× the stage's own magnification.
    const span = S / (2 * lay.scale);
    const p = q[index];
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(preview, p.x - span / 2, p.y - span / 2, span, span, 0, 0, S, S);
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(S / 2, 0);
    ctx.lineTo(S / 2, S);
    ctx.moveTo(0, S / 2);
    ctx.lineTo(S, S / 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.strokeRect(S / 2 - 3, S / 2 - 3, 6, 6);
  }

  function onPointerDown(index: number, e: React.PointerEvent<HTMLButtonElement>) {
    if (!lay) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const stage = stageRef.current!.getBoundingClientRect();
    const h = toDisplay(shown[index]);
    const px = e.clientX - stage.left;
    const py = e.clientY - stage.top;
    dragRef.current = { index, offX: px - h.x, offY: py - h.y, pointerId: e.pointerId };
    setDraft(shown);
    setDrag({ index, px, py });
    requestAnimationFrame(() => drawLoupe(index, shown));
  }

  function onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId || !lay) return;
    const stage = stageRef.current!.getBoundingClientRect();
    const px = e.clientX - stage.left;
    const py = e.clientY - stage.top;
    const p = place(toPreview({ x: px - d.offX, y: py - d.offY }));
    const next = [...(draft ?? quad)] as Quad;
    next[d.index] = p;
    setDraft(next);
    setDrag({ index: d.index, px, py });
    drawLoupe(d.index, next);
  }

  function onPointerEnd(e: React.PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    commit(draft ?? quad);
  }

  function onKeyDown(index: number, e: React.KeyboardEvent<HTMLButtonElement>) {
    const step = (e.shiftKey ? 10 : 2) / (lay?.scale || 1);
    let dx = 0;
    let dy = 0;
    if (e.key === "ArrowLeft") dx = -step;
    else if (e.key === "ArrowRight") dx = step;
    else if (e.key === "ArrowUp") dy = -step;
    else if (e.key === "ArrowDown") dy = step;
    else return;
    e.preventDefault();
    const next = [...quad] as Quad;
    next[index] = place({ x: quad[index].x + dx, y: quad[index].y + dy });
    const ordered = orderQuad(next);
    if (isConvex(ordered) && quadArea(ordered) > 64) {
      onChange(ordered);
      // The same corner may now sit at another index: keep focus on it.
      const k = ordered.findIndex((p) => p === next[index]);
      if (k >= 0 && k !== index) {
        requestAnimationFrame(() => stageRef.current?.querySelector<HTMLButtonElement>(`[data-corner="${k}"]`)?.focus());
      }
    }
  }

  const pts = shown.map(toDisplay);
  const poly = pts.map((p) => `${p.x},${p.y}`).join(" ");
  const loupePos = drag
    ? (() => {
        const S = 100;
        let cy = drag.py - 90;
        if (cy - S / 2 < 4) cy = drag.py + 90;
        const cx = Math.min(size.w - S / 2 - 4, Math.max(S / 2 + 4, drag.px));
        return { left: cx - S / 2, top: cy - S / 2 };
      })()
    : null;

  return (
    <div
      ref={stageRef}
      className={`relative select-none overflow-hidden ${className ?? ""}`}
      style={{ touchAction: "none" }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      {lay && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          <path
            d={`M0 0H${size.w}V${size.h}H0Z M${poly.split(" ").join(" L")} Z`}
            fill="rgba(0,0,0,0.45)"
            fillRule="evenodd"
          />
          <polygon points={poly} fill="none" stroke="#22c55e" strokeWidth={2} />
        </svg>
      )}
      {lay &&
        pts.map((p, i) => (
          <button
            key={i}
            type="button"
            data-corner={i}
            aria-label={`${CORNER_LABELS[i]} — przesuń strzałkami`}
            className="absolute flex size-12 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full outline-none focus-visible:ring-4 focus-visible:ring-sky-400 active:cursor-grabbing"
            style={{ left: p.x, top: p.y, touchAction: "none" }}
            onPointerDown={(e) => onPointerDown(i, e)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onKeyDown={(e) => onKeyDown(i, e)}
          >
            <span className="block size-[22px] rounded-full border-[3px] border-white bg-[#22c55e]/30 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]" />
          </button>
        ))}
      <canvas
        ref={loupeRef}
        aria-hidden="true"
        className="pointer-events-none absolute size-[100px] rounded-full border-2 border-white shadow-lg"
        style={loupePos ? { left: loupePos.left, top: loupePos.top } : { display: "none" }}
      />
    </div>
  );
}

/**
 * The step between taking (or picking) a licence photo and sending it: the
 * corners of the card on the photo, a small straightened preview with a
 * half-turn, then the straightened card itself, checked for blur, glare and
 * size. Good → onConfirm(JPEG) at once. Weak → a clear message and a retake
 * (or `alternative`, the other way of taking the photo); from the second weak
 * attempt also "Użyj mimo to", so nobody is stuck. When no card was found and
 * no corner was moved, "Dalej" first asks to check the corners: otherwise one
 * tap would store a card-shaped piece of the table.
 */
export function LicencePhotoReview({
  source,
  prepared,
  side,
  retakeLabel,
  copy,
  alternative,
  onRetake,
  onCancel,
  onConfirm,
  isSubmitting = false,
  minLongSide,
  gate,
}: {
  source: LicenceSource;
  prepared: PreparedLicence;
  side: Side;
  retakeLabel: string;
  /** Which advice the quality messages give (default: from source.kind). */
  copy?: ReviewCopy;
  /** Another way to take the photo, offered with a weak result (e.g. the phone's own camera). */
  alternative?: { label: string; onClick: () => void };
  onRetake: () => void;
  onCancel: () => void;
  onConfirm: (blob: Blob) => void;
  isSubmitting?: boolean;
  /** Size gate (px of the straightened card's long side); lower for a live video frame. */
  minLongSide?: number;
  gate: React.MutableRefObject<QualityGateMemory>;
}) {
  const isTouch = useCoarsePointer();
  const ids = useId();
  const issuesId = `${ids}-issues`;
  const { preview, previewScale, detected } = prepared;
  const textCopy: ReviewCopy = copy ?? (source.kind === "camera" ? "camera" : "file");
  const [quad, setQuad] = useState<Quad>(() => scaleQuad(prepared.initial, previewScale));
  const [flip, setFlip] = useState(false);
  // Where the stage is zoomed in (preview px), or null for the whole photo.
  // It starts on a found card; a guess in the middle of a tall photo would
  // show a strip without the card in it.
  const [zoomView, setZoomView] = useState<Rect | null>(() =>
    detected ? zoomedView(scaleQuad(prepared.initial, previewScale), preview.width, preview.height) : null
  );
  const [moved, setMoved] = useState(false);
  // When "Dalej" asked to check corners nobody moved (0: not asked).
  const [askedAt, setAskedAt] = useState(0);
  const [phase, setPhase] = useState<"corners" | "working" | "result">("corners");
  const [result, setResult] = useState<{ blob: Blob; issues: QualityIssue[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const thumbRef = useRef<HTMLCanvasElement>(null);
  const previewRgbaRef = useRef<Rgba | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const resultFocusRef = useRef<HTMLButtonElement>(null);
  const flipHintId = `${ids}-flip`;

  const fullView = useMemo<Rect>(() => ({ x: 0, y: 0, width: preview.width, height: preview.height }), [preview]);
  const zoomOn = zoomView !== null;
  const view = zoomView ?? fullView;
  const leaveZoom = useCallback(() => setZoomView(null), []);
  // Zooming in works on the corners as they are now — also corners dragged
  // roughly onto a small card by hand, to place them precisely. Not on the
  // untouched guess, which may not be where the card is.
  const canZoomIn = !zoomOn && (Boolean(detected) || moved) && zoomedView(quad, preview.width, preview.height) !== null;

  // Made only while the result is on screen, and always revoked (useObjectUrl).
  const resultUrl = useObjectUrl(result?.blob ?? null);

  // The small straightened preview, redone whenever the corners settle.
  useEffect(() => {
    if (phase !== "corners") return;
    const c = thumbRef.current;
    if (!c) return;
    try {
      if (!previewRgbaRef.current) previewRgbaRef.current = readRgba(preview);
      const q = orientQuad(quad, flip);
      putRgba(c, warpRgba(previewRgbaRef.current, q, 320, 202));
    } catch {
      // A preview is a nicety; the real warp happens on "Dalej".
    }
  }, [quad, flip, preview, phase]);

  // Focus follows the step: "Dalej" on the corners; on the result the first
  // thing to do (which also scrolls it into view after the full-screen editor),
  // again when "Użyj mimo to" turns a weak result into a good one.
  const resultWeak = result ? result.issues.length > 0 : null;
  useEffect(() => {
    if (phase === "corners") nextRef.current?.focus();
    else if (phase === "result") resultFocusRef.current?.focus();
  }, [phase, resultWeak]);

  function changeQuad(q: Quad) {
    // A tap on a corner without moving it keeps the detection's precision.
    if (cornerJitter(q, quad) < 0.5) return;
    setMoved(true);
    setQuad(q);
  }

  async function next() {
    if (!detected && !moved) {
      const now = performance.now();
      // A double tap is not a confirmation.
      if (!askedAt || now - askedAt < 600) {
        if (!askedAt) setAskedAt(now);
        return;
      }
    }
    setError(null);
    setPhase("working");
    await nextPaint();
    try {
      const oriented = orientQuad(scaleQuad(quad, 1 / previewScale), flip);
      // Fit the sides to the edges at full resolution only for an automatic
      // detection; corners placed by hand stay where they were put.
      const card = warpLicence(source, oriented, { refine: Boolean(detected) && !moved });
      const q = assessCard(card, minLongSide ? { minLongSide, side } : { side });
      const blob = await encodeLicence(card);
      if (!blob) throw new Error("encode failed");
      const issues = gate.current.overridden ? [] : q.issues;
      if (issues.length) gate.current.weak += 1;
      setResult({ blob, issues });
      setPhase("result");
      if (!issues.length) onConfirm(blob);
    } catch {
      setError(`Nie udało się przygotować zdjęcia. Naciśnij „Dalej” jeszcze raz albo „${retakeLabel}”.`);
      setPhase("corners");
    }
  }

  function acceptAnyway() {
    if (!result) return;
    gate.current.overridden = true;
    setResult({ ...result, issues: [] });
    onConfirm(result.blob);
  }

  const shapeOk = quadLooksCardShaped(quad);

  if (phase === "result" && result) {
    const weak = result.issues.length > 0;
    // A browser camera that cannot give a readable card: the phone's own
    // camera is the way forward, so it comes first.
    const altFirst =
      weak && alternative !== undefined && textCopy === "cameraLowRes" && result.issues.some((i) => i !== "glare");
    return (
      <div className="flex w-full flex-col items-center gap-3">
        {/* The straightened card is always ID-1: its box is known before the URL is. */}
        <div className="aspect-[85.6/53.98] w-full max-w-sm overflow-hidden rounded-xl border">
          {resultUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- local blob preview
            <img src={resultUrl} alt={`Podgląd: ${SIDE_NAME[side]}`} className="h-full w-full object-contain" />
          )}
        </div>
        <div role="status" className="w-full max-w-sm text-sm">
          {weak ? (
            <ul id={issuesId} className="space-y-1 text-left text-amber-700 dark:text-amber-400">
              {issueTexts(textCopy, result.issues).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex w-full max-w-sm flex-wrap gap-3">
          {weak ? (
            <>
              {altFirst && alternative && (
                <button
                  ref={resultFocusRef}
                  type="button"
                  aria-describedby={issuesId}
                  className={buttonVariants({ size: "lg", className: "w-full" })}
                  onClick={alternative.onClick}
                  disabled={isSubmitting}
                >
                  {alternative.label}
                </button>
              )}
              <button
                ref={altFirst ? undefined : resultFocusRef}
                type="button"
                aria-describedby={altFirst ? undefined : issuesId}
                // cn: the outline border must win over the base border-transparent (Button does the same).
                className={cn(buttonVariants({ size: "lg", variant: altFirst ? "outline" : "default", className: "flex-1" }))}
                onClick={onRetake}
                disabled={isSubmitting}
              >
                {retakeLabel}
              </button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="flex-1"
                onClick={() => setPhase("corners")}
                disabled={isSubmitting}
              >
                Popraw rogi
              </Button>
              {alternative && !altFirst && (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="w-full"
                  onClick={alternative.onClick}
                  disabled={isSubmitting}
                >
                  {alternative.label}
                </Button>
              )}
              {gate.current.weak >= 2 && (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="w-full"
                  onClick={acceptAnyway}
                  disabled={isSubmitting}
                >
                  Użyj mimo to
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="flex-1"
                onClick={onRetake}
                disabled={isSubmitting}
              >
                {retakeLabel}
              </Button>
              <button
                ref={resultFocusRef}
                type="button"
                className={buttonVariants({ size: "lg", className: "flex-1" })}
                onClick={() => onConfirm(result.blob)}
                disabled={isSubmitting}
              >
                {isSubmitting ? "Przesyłanie…" : "Dalej"}
              </button>
            </>
          )}
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="w-full"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            Anuluj
          </Button>
        </div>
      </div>
    );
  }

  const fullScreen = isTouch;
  const working = phase === "working";
  const asking = askedAt > 0 && !detected && !moved;

  // Full screen (touch): header, photo, controls stacked; on a phone held
  // sideways (short-landscape, globals.css) the photo takes the left and the
  // header and controls share a narrow column on the right — stacked, the
  // photo was left 30–80 px tall there and the corners could not be placed.
  return (
    <div
      role={fullScreen ? "dialog" : "group"}
      aria-modal={fullScreen ? true : undefined}
      aria-labelledby="licence-corners-title"
      className={
        fullScreen
          ? "fixed inset-0 z-[60] grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] bg-black text-white short-landscape:grid-cols-[minmax(0,1fr)_13rem] short-landscape:grid-rows-[minmax(0,1fr)_auto]"
          : "flex w-full flex-col gap-3 rounded-xl border p-3"
      }
      onKeyDown={(e) => {
        if (e.key === "Escape" && !working) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        className={
          fullScreen
            ? "space-y-1 px-4 pt-4 text-center short-landscape:col-start-2 short-landscape:row-start-1 short-landscape:overflow-y-auto short-landscape:px-2 short-landscape:pt-2 short-landscape:text-left"
            : "space-y-1"
        }
      >
        <h2 id="licence-corners-title" className="text-lg font-semibold short-landscape:text-base">
          Dopasuj rogi: {side === "front" ? "przód" : "tył"} prawa jazdy
        </h2>
        <p
          role="status"
          className={`text-sm short-landscape:text-xs ${
            asking
              ? fullScreen
                ? "font-medium text-amber-300"
                : "font-medium text-amber-700 dark:text-amber-400"
              : fullScreen
                ? "text-white/80"
                : "text-muted-foreground"
          }`}
        >
          {asking
            ? "Żadne kółko nie zostało przesunięte. Jeśli kółka leżą na rogach prawa jazdy, naciśnij „Dalej” jeszcze raz. Jeśli nie, przeciągnij je na rogi."
            : detected
              ? "Sprawdź, czy kółka leżą na rogach prawa jazdy. W razie potrzeby przeciągnij je."
              : "Nie udało się znaleźć karty automatycznie. Przeciągnij kółka na cztery rogi prawa jazdy."}
          {zoomOn && " Karty nie widać w całości? Naciśnij „Pokaż całe zdjęcie”."}
          {!shapeOk && " Kółka nie układają się w kształt karty — każde powinno leżeć na innym rogu."}
        </p>
      </div>

      <CornerStage
        preview={preview}
        quad={quad}
        onChange={changeQuad}
        view={view}
        pad={isTouch ? STAGE_PAD_TOUCH : STAGE_PAD_MOUSE}
        onLeaveView={zoomOn ? leaveZoom : undefined}
        className={
          fullScreen
            ? "mx-2 my-2 min-h-0 min-w-0 short-landscape:col-start-1 short-landscape:row-span-2 short-landscape:row-start-1 short-landscape:mr-0"
            : "h-[min(60vh,480px)] w-full rounded-lg bg-black"
        }
      />

      <div
        className={
          fullScreen
            ? "space-y-3 px-4 pb-5 short-landscape:col-start-2 short-landscape:row-start-2 short-landscape:space-y-2 short-landscape:px-2 short-landscape:pb-2"
            : "space-y-3"
        }
      >
        <div className="space-y-1">
          <div className="flex items-center gap-3 short-landscape:flex-wrap short-landscape:gap-2">
            <canvas
              ref={thumbRef}
              role="img"
              aria-label={`Podgląd: ${SIDE_NAME[side]}`}
              className="h-auto w-32 shrink-0 rounded-md border border-white/40 bg-white short-landscape:w-28"
            />
            <div className="flex flex-col gap-2 short-landscape:contents">
              <Button
                type="button"
                variant={fullScreen ? "secondary" : "outline"}
                size={isTouch ? "lg" : "sm"}
                aria-label="Obróć zdjęcie o 180°"
                aria-describedby={flipHintId}
                className="short-landscape:flex-1"
                onClick={() => setFlip((f) => !f)}
                disabled={working}
              >
                Obróć
              </Button>
              {(zoomOn || canZoomIn) && (
                <Button
                  type="button"
                  variant={fullScreen ? "secondary" : "outline"}
                  size={isTouch ? "lg" : "sm"}
                  className="short-landscape:w-full"
                  onClick={() => setZoomView(zoomOn ? null : zoomedView(quad, preview.width, preview.height))}
                  disabled={working}
                >
                  {zoomOn ? "Pokaż całe zdjęcie" : "Powiększ kartę"}
                </Button>
              )}
            </div>
          </div>
          <p id={flipHintId} className={`text-xs ${fullScreen ? "text-white/70" : "text-muted-foreground"}`}>
            Do góry nogami? Naciśnij „Obróć”.
          </p>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {fullScreen ? (
          // One row on a phone (wrapping only when the labels do not fit):
          // every px of height goes to the photo.
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="flex-1"
              onClick={onRetake}
              disabled={working || isSubmitting}
            >
              {retakeLabel}
            </Button>
            <button
              ref={nextRef}
              type="button"
              onClick={next}
              disabled={working || isSubmitting}
              className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-primary px-2.5 text-sm font-medium whitespace-nowrap text-primary-foreground outline-none hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
            >
              {working ? "Przygotowuję…" : "Dalej"}
            </button>
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="text-white hover:bg-white/10 hover:text-white"
              onClick={onCancel}
              disabled={working}
            >
              Anuluj
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="flex-1"
              onClick={onRetake}
              disabled={working || isSubmitting}
            >
              {retakeLabel}
            </Button>
            <button
              ref={nextRef}
              type="button"
              onClick={next}
              disabled={working || isSubmitting}
              className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-primary px-2.5 text-sm font-medium whitespace-nowrap text-primary-foreground outline-none hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
            >
              {working ? "Przygotowuję…" : "Dalej"}
            </button>
            <Button type="button" variant="ghost" size="lg" className="w-full" onClick={onCancel} disabled={working}>
              Anuluj
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
