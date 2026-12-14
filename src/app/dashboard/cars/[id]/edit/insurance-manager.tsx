"use client";

import { useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { setCarInsuranceDocument } from "./actions";
import { Button } from "@/components/ui/button";
import { fileExtension, prepareDocumentFile } from "@/lib/image-resize";
import { uploadRefusalMessage } from "@/lib/storage-errors";

const MAX_INSURANCE_BYTES = 8 * 1024 * 1024;
const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

export function InsuranceManager({
  carId,
  initialUrl,
  initialIsPdf,
}: {
  carId: string;
  initialUrl: string | null;
  initialIsPdf: boolean;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [isPdf, setIsPdf] = useState(initialIsPdf);
  const [error, setError] = useState<string | null>(null);
  // The car went back to GoMambo's review because of the new policy (0054).
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setError(null);
    setNotice(null);

    startTransition(async () => {
      try {
        // A phone photo over the limit, or a HEIC one other browsers cannot
        // show, is re-encoded as a JPEG instead of being refused.
        const prepared = await prepareDocumentFile(file, MAX_INSURANCE_BYTES);
        if (prepared.error !== undefined) {
          setError(prepared.error);
          return;
        }
        const upload = prepared.file;
        const uploadIsPdf = upload.type === "application/pdf" || /\.pdf$/i.test(upload.name);

        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) {
          setError("Sesja wygasła. Zaloguj się ponownie.");
          return;
        }
        // Into the uploader's OWN folder — the only one the storage policy
        // lets a session write to. For the owner that is the car's folder; an
        // admin editing someone else's car uploads into their own, and
        // setCarInsuranceDocument moves the file to the owner (photo-manager
        // does the same for photos).
        const path = `${user.id}/${carId}/${crypto.randomUUID()}.${fileExtension(upload, uploadIsPdf ? "pdf" : "jpg")}`;

        const { error: uploadError } = await supabase.storage
          .from("car-insurance")
          .upload(path, upload, { contentType: upload.type || undefined });

        if (uploadError) {
          console.error("insurance manager: upload failed", uploadError);
          setError(
            uploadRefusalMessage(uploadError, { fileName: file.name, maxMb: 8, accepts: "document" }) ??
              "Nie udało się wgrać pliku — sprawdź połączenie z internetem i spróbuj ponownie."
          );
          return;
        }

        const result = await setCarInsuranceDocument(carId, path);
        if (!result || result.error) {
          // A refused save never pointed the car at this file.
          if (result?.error) await supabase.storage.from("car-insurance").remove([path]);
          setError(result?.error ?? CONNECTION_FAILED);
          return;
        }

        if (result.backToReview) {
          setNotice(
            "Auto wróciło do sprawdzenia przez GoMambo, bo dodano nową polisę OC. Do czasu ponownego zatwierdzenia nie będzie widoczne w katalogu — damy znać mailem."
          );
        }

        // Where the server stored it: an admin's upload was moved to the owner.
        const { data: signed } = await supabase.storage
          .from("car-insurance")
          .createSignedUrl(result.path ?? path, 60 * 5);
        setUrl(signed?.signedUrl ?? null);
        setIsPdf(uploadIsPdf);
      } catch (err) {
        // Without this a dropped connection rethrows into Next's bare
        // "Application error" screen.
        console.error("insurance manager", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Polisę OC widzi tylko nasz zespół podczas weryfikacji ogłoszenia.
      </p>

      {url &&
        (isPdf ? (
          <a href={url} target="_blank" rel="noreferrer" className="text-sm text-primary underline">
            Zobacz wgraną polisę (PDF) →
          </a>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- signed URL, next/image can't proxy it usefully
          <img src={url} alt="Polisa OC" className="max-h-48 rounded-lg border object-contain" />
        ))}

      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() => fileInputRef.current?.click()}
        >
          {isPending ? "Wgrywanie…" : url ? "Wgraj nową polisę" : "Wgraj polisę OC"}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,application/pdf"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {notice && <p className="text-sm text-yellow-700 dark:text-yellow-400">{notice}</p>}
    </div>
  );
}
