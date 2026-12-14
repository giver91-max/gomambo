"use client";

import { useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { addPartnerDocument } from "./actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PARTNER_DOCUMENT_KINDS as KINDS, partnerDocumentLabel } from "./document-kinds";
import { fileExtension, prepareDocumentFile } from "@/lib/image-resize";
import { uploadRefusalMessage } from "@/lib/storage-errors";

const MAX_BYTES = 10 * 1024 * 1024;
const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

export function PartnerDocuments({
  partnerId,
  documents,
}: {
  partnerId: string;
  documents: { id: string; kind: string; originalName: string | null; verifiedAt: string | null }[];
}) {
  const [kind, setKind] = useState("krs");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);

    startTransition(async () => {
      try {
        // The bucket takes a PDF or a JPEG/PNG/WebP/GIF up to 10 MB (0054):
        // a HEIC or TIFF scan becomes a JPEG here, a photo over the limit is
        // shrunk, and a .docx is refused with a message instead of an upload
        // nobody could open.
        const prepared = await prepareDocumentFile(
          file,
          MAX_BYTES,
          "Dokument musi być PDF-em albo zdjęciem (JPG lub PNG)."
        );
        if (prepared.error !== undefined) {
          setError(prepared.error);
          return;
        }
        const upload = prepared.file;
        const isPdf = upload.type === "application/pdf";
        const supabase = createClient();
        // Keyed on the PARTNER, not the uploader — the document belongs to the
        // company and every member of it must be able to read it.
        const path = `${partnerId}/${crypto.randomUUID()}.${isPdf ? "pdf" : fileExtension(upload, "jpg")}`;
        const { error: uploadError } = await supabase.storage
          .from("partner-documents")
          .upload(path, upload, { contentType: upload.type });
        if (uploadError) {
          // Storage answers in English ("Failed to fetch"); logged, not shown.
          console.error("partner documents: upload failed", uploadError);
          setError(
            // No byte budget on partner-documents: a policy refusal is not "no space".
            uploadRefusalMessage(uploadError, { fileName: file.name, maxMb: 10, accepts: "document", budget: false }) ??
              "Nie udało się wgrać pliku — sprawdź połączenie z internetem i spróbuj ponownie."
          );
          return;
        }
        const result = await addPartnerDocument(kind, path, file.name);
        if (!result || result.error) {
          // A refused document was never recorded, so nothing points at the file.
          if (result?.error) await supabase.storage.from("partner-documents").remove([path]);
          setError(result?.error ?? CONNECTION_FAILED);
        }
      } catch (err) {
        // Without this a dropped connection, or a page left open across a
        // deploy, rethrows into the error screen instead of a message here.
        console.error("partner documents", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Dokumenty firmy</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <p>
          Potrzebujemy odpisu z KRS albo wydruku z CEIDG, żeby potwierdzić, że firma istnieje i że
          działasz w jej imieniu. Polisę floty możesz dołączyć od razu — przyspieszy to weryfikację
          aut.
        </p>

        {documents.length > 0 && (
          <ul className="space-y-1">
            {documents.map((doc) => (
              <li key={doc.id} className="flex items-center justify-between gap-2 border-b py-1">
                <span className="text-foreground">
                  {partnerDocumentLabel(doc.kind)}
                  {doc.originalName ? ` — ${doc.originalName}` : ""}
                </span>
                <Badge variant={doc.verifiedAt ? "default" : "secondary"}>
                  {doc.verifiedAt ? "Zweryfikowany" : "Czeka"}
                </Badge>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="rounded-md border bg-background p-2 text-sm"
          >
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => fileRef.current?.click()}
          >
            {isPending ? "Wgrywanie…" : "Wgraj dokument"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,image/*"
            className="hidden"
            onChange={handleFile}
          />
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
