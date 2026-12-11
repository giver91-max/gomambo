"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { submitIdentityVerification } from "@/app/dashboard/profile/identity-actions";
import { cancelDocumentReplacement } from "@/app/dashboard/profile/verification-handoff-actions";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { SelfieCapture } from "@/components/selfie-capture";
import { VerificationQrPanel, useCoarsePointer } from "@/components/verification-qr-panel";
import {
  LicencePhotoReview,
  nextPaint,
  useObjectUrl,
  type QualityGateMemory,
} from "@/components/licence-photo-review";
import type { IdentityVerificationStatus } from "@/types/database";
import { BIOMETRIC_CONSENT_DETAILS, BIOMETRIC_CONSENT_TEXT } from "@/lib/terms";
import { uploadRefusalMessage } from "@/lib/storage-errors";
import {
  loadLicenceFile,
  prepareLicencePhoto,
  type LicenceSource,
  type PreparedLicence,
} from "@/lib/licence-photo";
import { UNREADABLE_IMAGE_MESSAGE, VerificationImageError } from "@/lib/verification-image";

type LicenceSide = "front" | "back";

// The file names a storage refusal is reported under: the uploads themselves
// are camera blobs with made-up names.
const SLOT_FILE_LABEL = {
  front: "przód prawa jazdy",
  back: "tył prawa jazdy",
  selfie: "selfie",
} as const;

function releaseAdjusting(a: { source: LicenceSource; prepared: PreparedLicence } | null) {
  if (!a) return;
  a.source.release();
  a.prepared.preview.width = 0;
  a.prepared.preview.height = 0;
}

const statusLabel: Record<IdentityVerificationStatus, string> = {
  pending: "Oczekuje na weryfikację",
  approved: "Zweryfikowano",
  rejected: "Odrzucono",
  withdrawn: "Do ponownej weryfikacji",
};

const statusVariant: Record<IdentityVerificationStatus, "secondary" | "default" | "destructive"> = {
  pending: "secondary",
  approved: "default",
  rejected: "destructive",
  withdrawn: "secondary",
};

// Shown when a request never got an answer (the connection dropped, or the
// page predates a deploy). The browser's own text — "Load failed", "Failed to
// fetch" — said nothing a person could act on.
const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

/**
 * Identity verification from a desktop. Collects the same three photos as the
 * phone route — both sides of a driving licence and a live selfie — because
 * the device someone happens to be sitting at shouldn't decide how carefully
 * they get verified.
 *
 * The browser uploads the three photos straight to Supabase Storage and then
 * hands the paths to the server action. That is not the server trusting the
 * client: Vercel caps a request body at ~4.5MB, far below three real phone
 * photos, so posting the files themselves would 413 before any code ran. The
 * action re-downloads what was stored and re-checks all of it — including
 * that the three images are genuinely three different images.
 */
export function IdentityVerificationManager({
  userId,
  initialStatus,
  initialRejectionReason,
  initialDocumentUrl,
  initialDocumentBackUrl,
  initialSelfieUrl,
  verificationUpdatedAt = null,
  consentWithdrawnLabel = null,
}: {
  userId: string;
  initialStatus: IdentityVerificationStatus | null;
  initialRejectionReason: string | null;
  initialDocumentUrl: string | null;
  initialDocumentBackUrl: string | null;
  initialSelfieUrl: string | null;
  /** Changes whenever the saved verification does — including a resubmission that kept the same status. */
  verificationUpdatedAt?: string | null;
  /** When the biometric consent was withdrawn (formatted), for the 'withdrawn' status. */
  consentWithdrawnLabel?: string | null;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [rejectionReason, setRejectionReason] = useState(initialRejectionReason);
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [selfie, setSelfie] = useState<Blob | null>(null);
  const [preparing, setPreparing] = useState<"front" | "back" | null>(null);
  const [capturing, setCapturing] = useState(false);
  // The biometric consent is voluntary: without it the photos go to a human
  // and nothing is sent to AWS (identity-actions.ts).
  const [consent, setConsent] = useState(false);
  // An approved account replacing its documents, after saying so explicitly.
  const [replacing, setReplacing] = useState(false);
  const [cancellingReplace, setCancellingReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Just sent and waiting for a human. The form empties itself for a possible
  // resend, and the badge that changes sits far above, off a phone's screen —
  // without a word by the button the sending looked like it had failed.
  const [sent, setSent] = useState(false);
  const [isPending, startTransition] = useTransition();
  const frontInputRef = useRef<HTMLInputElement>(null);
  const backInputRef = useRef<HTMLInputElement>(null);
  const frontBtnRef = useRef<HTMLButtonElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);
  // The side whose button gets the focus back once the corner editor has
  // closed (it held the focus, and the buttons were disabled until then).
  const refocusRef = useRef<LicenceSide | null>(null);
  const isTouch = useCoarsePointer();
  // The licence photo being fitted: corners → straightened card → only that
  // is kept. A photo of the whole table never reaches the upload.
  const [adjusting, setAdjusting] = useState<{
    id: number;
    side: LicenceSide;
    source: LicenceSource;
    prepared: PreparedLicence;
  } | null>(null);
  const adjustCount = useRef(0);
  const adjustingRef = useRef(adjusting);
  adjustingRef.current = adjusting;
  // Weak-photo attempts per side survive "Wybierz inne zdjęcie".
  const frontGate = useRef<QualityGateMemory>({ weak: 0, overridden: false });
  const backGate = useRef<QualityGateMemory>({ weak: 0, overridden: false });
  const frontThumb = useObjectUrl(front);
  const backThumb = useObjectUrl(back);

  useEffect(() => () => releaseAdjusting(adjustingRef.current), []);

  // After the commit that closed the editor, when the buttons are enabled again.
  useEffect(() => {
    if (adjusting || !refocusRef.current) return;
    const side = refocusRef.current;
    refocusRef.current = null;
    (side === "front" ? frontBtnRef : backBtnRef).current?.focus();
  }, [adjusting]);

  // The status arrives as a prop, but finishing on the phone only refreshes
  // the page (router.refresh), which keeps this component's state — so the
  // badge stayed missing, or kept saying "Odrzucono" with the old reason,
  // after a successful verification. Follow the server whenever the saved
  // verification changes; a finished replacement also ends "replacing".
  useEffect(() => {
    setStatus(initialStatus);
    setRejectionReason(initialRejectionReason);
    setReplacing(false);
  }, [initialStatus, initialRejectionReason, verificationUpdatedAt]);

  const submitted = Boolean(initialDocumentUrl);

  function pick(side: LicenceSide) {
    return async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      setError(null);
      releaseAdjusting(adjustingRef.current);
      setAdjusting(null);
      setPreparing(side);
      await nextPaint();
      let source: LicenceSource | null = null;
      try {
        // Decoded at full resolution with the same checks as before (a file
        // the browser cannot decode — HEIC in Chrome — is refused here, with
        // the fix), then the card is looked for on a small copy. What gets
        // uploaded is only the straightened card (LicencePhotoReview), as a
        // JPEG Rekognition can take — see lib/licence-photo.ts.
        source = await loadLicenceFile(file);
        const prepared = prepareLicencePhoto(source);
        adjustCount.current += 1;
        setAdjusting({ id: adjustCount.current, side, source, prepared });
      } catch (err) {
        source?.release();
        setError(err instanceof VerificationImageError ? err.message : UNREADABLE_IMAGE_MESSAGE);
      } finally {
        setPreparing(null);
      }
    };
  }

  /** Closes the corner editor; `returnFocus`: to its side's button (not when a file picker opens next). */
  function closeAdjusting(returnFocus = true) {
    const a = adjustingRef.current;
    refocusRef.current = returnFocus && a ? a.side : null;
    releaseAdjusting(a);
    setAdjusting(null);
  }

  function confirmLicence(side: LicenceSide, blob: Blob) {
    const photo = new File([blob], `${side}.jpg`, { type: "image/jpeg" });
    if (side === "front") setFront(photo);
    else setBack(photo);
    closeAdjusting();
  }

  function pickAnother(side: LicenceSide) {
    closeAdjusting(false);
    (side === "front" ? frontInputRef : backInputRef).current?.click();
  }

  const ready = Boolean(front && back && selfie);
  const busy = isPending || preparing !== null || adjusting !== null;

  function startReplacing() {
    if (
      confirm(
        "Wymienić zweryfikowany dokument? Nowe zdjęcia zastąpią obecne. Jeśli automat ich nie potwierdzi albo nie wyrazisz zgody na porównanie twarzy, weryfikacja wróci do sprawdzenia przez administratora i do tego czasu nie będzie można dodawać aut ani rezerwować."
      )
    ) {
      setError(null);
      setReplacing(true);
    }
  }

  // The phone session opened for the replacement lives on the server, so the
  // cancel has to reach it there (cancelDocumentReplacement); hiding the panel
  // alone left it able to replace the approved document later.
  async function cancelReplacing() {
    setError(null);
    setCancellingReplace(true);
    try {
      await cancelDocumentReplacement();
      setReplacing(false);
    } catch (err) {
      console.error("[identity] could not cancel the replacement", err);
      setError(CONNECTION_FAILED);
    } finally {
      setCancellingReplace(false);
    }
  }

  function submit() {
    if (!ready) return;
    setError(null);
    setSent(false);
    startTransition(async () => {
      const supabase = createClient();
      const uploadedPaths: string[] = [];
      let actionStarted = false;
      // Identity photos nobody will ever look at must not stay in storage.
      // Safe only while the server has not saved them: before the action
      // runs, or when it answered with a refusal.
      const discardUploads = async () => {
        if (uploadedPaths.length === 0) return;
        try {
          await supabase.storage.from("id-documents").remove(uploadedPaths);
        } catch {
          // Best effort: the message about what went wrong matters more.
        }
      };

      try {
        const uploaded: Record<"front" | "back" | "selfie", string> = {
          front: "",
          back: "",
          selfie: "",
        };

        for (const [slot, blob] of [
          ["front", front!],
          ["back", back!],
          ["selfie", selfie!],
        ] as const) {
          const path = `${userId}/${crypto.randomUUID()}-${slot}.jpg`;
          const { error: uploadError } = await supabase.storage
            .from("id-documents")
            .upload(path, blob, { contentType: "image/jpeg" });
          if (uploadError) {
            await discardUploads();
            console.error("[identity] photo upload failed", uploadError);
            setError(
              uploadRefusalMessage(uploadError, {
                fileName: SLOT_FILE_LABEL[slot],
                maxMb: 5,
                accepts: "photo",
              }) ?? "Nie udało się wgrać zdjęcia. Sprawdź połączenie i spróbuj ponownie."
            );
            return;
          }
          uploadedPaths.push(path);
          uploaded[slot] = path;
        }

        actionStarted = true;
        const result = await submitIdentityVerification(uploaded, consent, {
          replaceApproved: replacing,
        });
        if (result.error) {
          await discardUploads();
          setError(result.error);
          return;
        }
        setStatus(result.approved ? "approved" : "pending");
        setSent(!result.approved);
        setRejectionReason(null);
        setReplacing(false);
        setFront(null);
        setBack(null);
        setSelfie(null);
      } catch (err) {
        // If the action may have run, its answer was lost but the photos may
        // already be the saved verification — leave them alone.
        if (!actionStarted) await discardUploads();
        console.error("[identity] verification submit failed", err);
        // Without this the user sat on "Sprawdzamy…" for ever whenever the
        // request failed before the action could answer. Once the action was
        // called, nobody can tell from here whether it saved the photos.
        setError(
          actionStarted
            ? "Nie dostaliśmy odpowiedzi z GoMambo — zdjęcia mogły już dotrzeć. Odśwież stronę, żeby sprawdzić status weryfikacji, zanim wyślesz je ponownie."
            : CONNECTION_FAILED
        );
      }
    });
  }

  const showForm = status !== "approved" || replacing;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Potrzebujemy zdjęć <strong className="text-foreground">obu stron prawa jazdy</strong> oraz
        selfie zrobionego na żywo. Prawo jazdy, nie dowód osobisty — bez niego nie da się wynająć
        auta. Zdjęcia widzi tylko nasz zespół podczas weryfikacji.
      </p>

      {status && <Badge variant={statusVariant[status]}>{statusLabel[status]}</Badge>}

      {status === "rejected" && rejectionReason && (
        <p className="text-sm text-destructive">Powód odrzucenia: {rejectionReason}</p>
      )}

      {status === "withdrawn" && (
        <p className="text-sm">
          Zgoda na porównanie twarzy została wycofana
          {consentWithdrawnLabel ? ` ${consentWithdrawnLabel}` : ""}. Selfie i wynik porównania
          usunęliśmy. Aby znów dodawać auta i rezerwować, wyślij zdjęcia jeszcze raz — możesz to
          zrobić bez zgody na porównanie twarzy.
        </p>
      )}

      {submitted && (
        <div className="flex flex-wrap gap-3">
          {[
            [initialDocumentUrl, "Prawo jazdy — przód"],
            [initialDocumentBackUrl, "Prawo jazdy — tył"],
            [initialSelfieUrl, "Selfie"],
          ]
            .filter(([url]) => url)
            .map(([url, label]) => (
              <figure key={label as string} className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element -- signed URL, next/image can't proxy it usefully */}
                <img
                  src={url as string}
                  alt={label as string}
                  className="max-h-40 rounded-lg border object-contain"
                />
                <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
              </figure>
            ))}
        </div>
      )}

      {/* An approved verification is done. The upload form stays one explicit,
          confirmed click away ("Zmień dokument" — e.g. a new licence) instead
          of sitting under the badge, where sending it again silently dropped
          the account back to pending. */}
      {!showForm && (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <p className="text-sm">Tożsamość zweryfikowana ✓ Możesz dodawać auta i rezerwować.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/dashboard/cars/new" className={buttonVariants({ size: "sm" })}>
              Dodaj auto →
            </Link>
            <Button type="button" variant="ghost" size="sm" onClick={startReplacing}>
              Zmień dokument (np. nowe prawo jazdy)
            </Button>
          </div>
        </div>
      )}

      {showForm && (
        <>
          {replacing && (
            <div className="space-y-2 rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-400">
              <p>
                Wymieniasz zweryfikowany dokument. Jeśli automat nie potwierdzi nowych zdjęć (albo
                wyślesz je bez zgody na porównanie twarzy), weryfikacja wróci do sprawdzenia przez
                administratora.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending || cancellingReplace}
                onClick={cancelReplacing}
              >
                {cancellingReplace ? "Anulowanie…" : "Anuluj wymianę"}
              </Button>
            </div>
          )}

          <div className="space-y-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              {frontThumb && (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img
                  src={frontThumb}
                  alt="Podgląd: przód prawa jazdy"
                  className="h-10 w-auto rounded border"
                />
              )}
              <button
                ref={frontBtnRef}
                type="button"
                className={cn(buttonVariants({ variant: front ? "secondary" : "outline", size: "sm" }))}
                disabled={busy}
                onClick={() => frontInputRef.current?.click()}
              >
                {preparing === "front"
                  ? "Przygotowuję zdjęcie…"
                  : front
                    ? "✓ Przód prawa jazdy"
                    : "1. Dodaj przód prawa jazdy"}
              </button>
              <input
                ref={frontInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={pick("front")}
              />

              {backThumb && (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img
                  src={backThumb}
                  alt="Podgląd: tył prawa jazdy"
                  className="h-10 w-auto rounded border"
                />
              )}
              <button
                ref={backBtnRef}
                type="button"
                className={cn(buttonVariants({ variant: back ? "secondary" : "outline", size: "sm" }))}
                disabled={busy}
                onClick={() => backInputRef.current?.click()}
              >
                {preparing === "back"
                  ? "Przygotowuję zdjęcie…"
                  : back
                    ? "✓ Tył prawa jazdy"
                    : "2. Dodaj tył prawa jazdy"}
              </button>
              <input
                ref={backInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={pick("back")}
              />

              {!capturing && (
                <Button
                  type="button"
                  variant={selfie ? "secondary" : "outline"}
                  size="sm"
                  disabled={busy}
                  onClick={() => setCapturing(true)}
                >
                  {selfie ? "✓ Selfie" : "3. Zrób selfie"}
                </Button>
              )}
            </div>

            {adjusting && (
              <LicencePhotoReview
                key={adjusting.id}
                source={adjusting.source}
                prepared={adjusting.prepared}
                side={adjusting.side}
                retakeLabel="Wybierz inne zdjęcie"
                onRetake={() => pickAnother(adjusting.side)}
                onCancel={() => closeAdjusting()}
                onConfirm={(blob) => confirmLicence(adjusting.side, blob)}
                gate={adjusting.side === "front" ? frontGate : backGate}
              />
            )}

            {capturing && (
              <SelfieCapture
                onConfirm={(blob) => {
                  setSelfie(blob);
                  setCapturing(false);
                }}
                onSkip={() => setCapturing(false)}
                cameraHelp={
                  isTouch
                    ? "Zezwól tej stronie na dostęp do aparatu (ustawienia przeglądarki albo ikona przy adresie strony) i spróbuj ponownie."
                    : "Na komputerze bez kamerki dokończ weryfikację telefonem — kod QR jest poniżej."
                }
                isSubmitting={isPending}
                autoStart
              />
            )}

            <div className="space-y-2">
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5"
                  disabled={isPending}
                />
                <span>
                  {BIOMETRIC_CONSENT_TEXT}{" "}
                  <a href="/polityka-prywatnosci" target="_blank" className="underline">
                    Polityka prywatności
                  </a>
                </span>
              </label>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {BIOMETRIC_CONSENT_DETAILS.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
              <p className="text-xs">
                {consent
                  ? "Zdjęcia porówna automat — jeśli wszystko się zgadza, konto zostanie zatwierdzone od razu."
                  : "Bez zgody zdjęcia sprawdzi człowiek z zespołu GoMambo, zwykle w ciągu 24 godzin. Zdjęć nie wysyłamy wtedy do Amazon Web Services."}
              </p>
            </div>

            <Button type="button" size="sm" disabled={!ready || busy} onClick={submit}>
              {isPending
                ? "Sprawdzamy…"
                : consent
                  ? "Wyślij do weryfikacji"
                  : "Wyślij do ręcznej weryfikacji"}
            </Button>

            {sent && status === "pending" && (
              <p className="text-sm text-primary">
                Wysłane ✓ Sprawdzimy zdjęcia, zwykle w ciągu 24 godzin, i damy znać mailem.
              </p>
            )}

            {/* Right after sending the empty form needs no explaining; the
                hint comes back once new photos are being added. */}
            {!ready && !isPending && !(sent && !front && !back && !selfie) && (
              <p className="text-xs text-muted-foreground">
                Potrzebne są wszystkie trzy zdjęcia.
              </p>
            )}
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          {/* Rendered while the selfie camera is open too: the camera is a
              full-screen overlay, and when it fails this is the way forward —
              hiding it (and unmounting a QR session already in progress) left
              a computer without a camera with no visible route at all. */}
          <div className="space-y-2 border-t pt-3">
            <p className="text-sm text-muted-foreground">
              {isTouch
                ? "Wolisz zdjęcia krok po kroku, z ramką do wyrównania dokumentu? Otwórz weryfikację w aparacie tego telefonu."
                : "Wolisz zrobić zdjęcia telefonem? Zeskanuj kod QR — aparat telefonu robi wyraźniejsze zdjęcia dokumentu niż kamerka w laptopie."}
            </p>
            <VerificationQrPanel replaceApproved={replacing} />
          </div>
        </>
      )}
    </div>
  );
}
