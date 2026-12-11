"use client";

import { useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { setAvatar, removeAvatar } from "@/app/dashboard/profile/actions";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  checkPhotoFile,
  fileExtension,
  MAX_UPLOAD_IMAGE_BYTES,
  resizeImageForUpload,
  unreadablePhotoMessage,
} from "@/lib/image-resize";
import { uploadRefusalMessage } from "@/lib/storage-errors";

// The largest place an avatar is shown is 64 px (size-16); 512 px leaves room
// for sharp rendering on any screen and keeps the public bucket small.
const AVATAR_MAX_DIMENSION = 512;

export function AvatarManager({
  userId,
  initialUrl,
  fallbackLabel,
}: {
  userId: string;
  initialUrl: string | null;
  fallbackLabel: string;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setError(null);

    // The avatars bucket takes only JPEG/PNG/WebP/GIF up to 5 MB (0054), so
    // the photo is converted here first, as car photos are: an iPhone HEIC in
    // Safari becomes a JPEG, one in Chrome (which cannot open it) is refused
    // with the fix, and SVG is refused — it used to go to the PUBLIC bucket
    // as it was, and Chrome showed nobody a HEIC avatar.
    startTransition(async () => {
      try {
        const problem = await checkPhotoFile(file);
        if (problem) {
          setError(problem);
          return;
        }
        let image: File;
        try {
          image = await resizeImageForUpload(file, AVATAR_MAX_DIMENSION);
        } catch {
          setError(unreadablePhotoMessage(file));
          return;
        }
        if (image.size > MAX_UPLOAD_IMAGE_BYTES) {
          setError(`Zdjęcie „${file.name}” jest za duże nawet po zmniejszeniu — wybierz inne.`);
          return;
        }

        const supabase = createClient();
        const path = `${userId}/${crypto.randomUUID()}.${fileExtension(image)}`;

        const { error: uploadError } = await supabase.storage
          .from("avatars")
          .upload(path, image, { contentType: image.type });

        if (uploadError) {
          // Storage answers in English; logged, not shown.
          console.error("avatar: upload failed", uploadError);
          setError(
            uploadRefusalMessage(uploadError, { fileName: file.name, maxMb: 5, accepts: "photo" }) ??
              "Nie udało się wgrać zdjęcia — sprawdź połączenie z internetem i spróbuj ponownie."
          );
          return;
        }

        const result = await setAvatar(path);
        if (result.error) {
          // Nothing points at the file, so it does not stay in the public bucket.
          await supabase.storage.from("avatars").remove([path]);
          setError(result.error);
          return;
        }

        const { data: publicUrl } = supabase.storage.from("avatars").getPublicUrl(path);
        setUrl(publicUrl.publicUrl);
      } catch (err) {
        console.error("avatar", err);
        setError("Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie.");
      }
    });
  }

  function handleRemove() {
    setError(null);
    startTransition(async () => {
      const result = await removeAvatar();
      if (result.error) {
        setError(result.error);
        return;
      }
      setUrl(null);
    });
  }

  return (
    <div className="flex items-center gap-4">
      <Avatar size="lg" className="size-16">
        <AvatarImage src={url ?? undefined} alt="Zdjęcie profilowe" />
        <AvatarFallback className="text-base">{fallbackLabel}</AvatarFallback>
      </Avatar>
      <div className="space-y-2">
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => fileInputRef.current?.click()}
          >
            {url ? "Zmień zdjęcie" : "Dodaj zdjęcie"}
          </Button>
          {url && (
            <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={handleRemove}>
              Usuń
            </Button>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </div>
  );
}
