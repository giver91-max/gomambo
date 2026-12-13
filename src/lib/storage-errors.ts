/**
 * Supabase Storage refusals that the limits from 0054 produce (size and file
 * type of one file, the byte budget of the account's folder), told apart
 * from a dropped connection. No imports, so the node tests import it as it is.
 *
 * Depending on the storage-api version, a refusal comes back as HTTP 400 with
 * the code (413/415) in the body, or as HTTP 413/415 itself; storage-js copies
 * them into status/statusCode. All three are looked at. The budget is a
 * condition of the upload policy, so going over it reads as a row-level
 * security refusal (403). Anything else is left to the caller's own message
 * about the connection.
 */
export function storageRejection(error: unknown): "too_large" | "bad_type" | "over_quota" | null {
  if (!error || typeof error !== "object") return null;
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  const status = typeof e.status === "number" ? e.status : null;
  const statusCode = e.statusCode === undefined || e.statusCode === null ? null : String(e.statusCode);
  const message = typeof e.message === "string" ? e.message : "";

  if (statusCode === "413" || status === 413 || /maximum allowed size/i.test(message)) {
    return "too_large";
  }
  if (statusCode === "415" || status === 415 || /mime type .* is not supported/i.test(message)) {
    return "bad_type";
  }
  // The app uploads only into the caller's own folder, so a policy refusal
  // there is the folder's byte budget.
  if (/row-level security/i.test(message)) {
    return "over_quota";
  }
  return null;
}

/**
 * The message for a refused upload, or null when it was not a refusal (the
 * caller then shows its usual "check the connection" text). After a deploy
 * these refusals come practically only from a page opened before it, hence
 * "Odśwież stronę".
 */
export function uploadRefusalMessage(
  error: unknown,
  o: { fileName: string; maxMb: number; accepts: "photo" | "document" }
): string | null {
  const rejection = storageRejection(error);
  if (rejection === "too_large") {
    return `Plik „${o.fileName}” jest za duży (limit: ${o.maxMb} MB). Odśwież stronę i wybierz go ponownie.`;
  }
  if (rejection === "bad_type") {
    return `Plik „${o.fileName}” ma format, którego nie przyjmujemy. Odśwież stronę i wybierz ${
      o.accepts === "document" ? "PDF albo zdjęcie JPG lub PNG" : "zdjęcie JPG lub PNG"
    }.`;
  }
  if (rejection === "over_quota") {
    return `Nie zapisaliśmy pliku „${o.fileName}”: to konto wykorzystało już miejsce na pliki tego rodzaju. Usuń niepotrzebne zdjęcia lub dokumenty albo napisz do nas na kontakt@gomambo.pl.`;
  }
  return null;
}
