/**
 * Upload limits (SEC-9): how a storage refusal (413/415) is recognised and
 * reported, the per-day / per-session limits on paid identity checks, and
 * the client-side image helpers that keep files within the bucket limits.
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { storageRejection, uploadRefusalMessage } from "../../src/lib/storage-errors";
import {
  identityCheckMessage,
  identityCheckRefusal,
  type IdentityCheckRefusal,
} from "../../src/lib/identity-check-limits";
import { computeResizedDimensions, isImageFile } from "../../src/lib/image-resize";

test("storageRejection recognises both shapes of a 413 and a 415", () => {
  assert.equal(
    storageRejection({
      status: 400,
      statusCode: "413",
      message: "The object exceeded the maximum allowed size",
    }),
    "too_large"
  );
  assert.equal(storageRejection({ status: 413 }), "too_large");
  assert.equal(
    storageRejection({
      status: 400,
      statusCode: "415",
      message: "mime type image/svg+xml is not supported",
    }),
    "bad_type"
  );
  assert.equal(storageRejection({ status: 415 }), "bad_type");
});

test("a refusal by the upload policy is the folder's byte budget (0054, 7e)", () => {
  const refusal = {
    statusCode: "403",
    error: "Unauthorized",
    message: "new row violates row-level security policy",
  };
  assert.equal(storageRejection(refusal), "over_quota");
  const message = uploadRefusalMessage(refusal, { fileName: "auto.jpg", maxMb: 5, accepts: "photo" });
  assert.ok(message);
  assert.ok(message.includes("auto.jpg"));
  assert.ok(message.includes("kontakt@gomambo.pl"));
  assert.doesNotMatch(message, /ł[ae]ś(?!\p{L})/iu);
});

test("storageRejection leaves everything else to the caller", () => {
  assert.equal(storageRejection({ message: "Failed to fetch" }), null);
  assert.equal(storageRejection(null), null);
  assert.equal(storageRejection("x"), null);
});

test("a policy refusal outside a byte budget does not claim the space ran out", () => {
  const rls = { statusCode: "403", message: "new row violates row-level security policy" };
  const budget = uploadRefusalMessage(rls, { fileName: "a.jpg", maxMb: 5, accepts: "photo" });
  assert.ok(budget?.includes("wykorzystało już miejsce"));
  const noBudget = uploadRefusalMessage(rls, { fileName: "a.jpg", maxMb: 5, accepts: "photo", budget: false });
  assert.ok(noBudget);
  assert.ok(noBudget.includes("a.jpg"));
  assert.ok(!noBudget.includes("miejsce"));
  assert.ok(noBudget.includes("kontakt@gomambo.pl"));
});

test("uploadRefusalMessage names the file, the limit and what is accepted", () => {
  const tooLarge = uploadRefusalMessage(
    { statusCode: "413" },
    { fileName: "polisa.pdf", maxMb: 8, accepts: "document" }
  );
  assert.ok(tooLarge);
  assert.ok(tooLarge.includes("polisa.pdf"));
  assert.ok(tooLarge.includes("8 MB"));

  const badType = uploadRefusalMessage(
    { statusCode: "415" },
    { fileName: "polisa.tiff", maxMb: 8, accepts: "document" }
  );
  assert.ok(badType);
  assert.ok(badType.includes("polisa.tiff"));
  assert.ok(badType.includes("PDF albo zdjęcie JPG lub PNG"));

  assert.equal(
    uploadRefusalMessage(
      { message: "Failed to fetch" },
      { fileName: "a.jpg", maxMb: 5, accepts: "photo" }
    ),
    null
  );
});

test("identityCheckRefusal lets exactly the limit through", () => {
  const zero = { perDay: 0, perSession: 0 };
  assert.equal(identityCheckRefusal("desktop_submit", { ...zero, perDay: 5 }), null);
  assert.equal(identityCheckRefusal("desktop_submit", { ...zero, perDay: 6 }), "per_day");

  assert.equal(identityCheckRefusal("phone_photo", { perDay: 1, perSession: 20 }), null);
  assert.equal(identityCheckRefusal("phone_photo", { perDay: 1, perSession: 21 }), "per_session");
  // The session limit is checked before the day's.
  assert.equal(identityCheckRefusal("phone_photo", { perDay: 61, perSession: 21 }), "per_session");
  assert.equal(identityCheckRefusal("phone_photo", { perDay: 60, perSession: 1 }), null);
  assert.equal(identityCheckRefusal("phone_photo", { perDay: 61, perSession: 1 }), "per_day");

  assert.equal(identityCheckRefusal("phone_finalize", { ...zero, perDay: 10 }), null);
  assert.equal(identityCheckRefusal("phone_finalize", { ...zero, perDay: 11 }), "per_day");

  assert.equal(identityCheckRefusal("booking_selfie", { ...zero, perDay: 10 }), null);
  assert.equal(identityCheckRefusal("booking_selfie", { ...zero, perDay: 11 }), "per_day");
});

test("identityCheckMessage has a neutral, complete text for every case", () => {
  const kinds = ["desktop_submit", "phone_photo", "phone_finalize", "booking_selfie"] as const;
  const reasons: IdentityCheckRefusal[] = ["per_day", "per_session", "unavailable"];
  for (const kind of kinds) {
    for (const reason of reasons) {
      const message = identityCheckMessage(kind, reason);
      assert.ok(message.length > 0, `${kind}/${reason}`);
      // A past-tense verb ending in -łeś/-łaś (not "właściciel").
      assert.doesNotMatch(message, /ł[ae]ś(?!\p{L})/iu, `${kind}/${reason}`);
      assert.ok(!message.includes("undefined"), `${kind}/${reason}`);
    }
  }
});

test("isImageFile refuses SVG and PDF, accepts HEIC without a type", () => {
  assert.equal(isImageFile(new File([""], "a.svg", { type: "image/svg+xml" })), false);
  assert.equal(isImageFile(new File([""], "a.heic", { type: "" })), true);
  assert.equal(isImageFile(new File([""], "a.jpg", { type: "image/jpeg" })), true);
  assert.equal(isImageFile(new File([""], "a.pdf", { type: "application/pdf" })), false);
});

test("computeResizedDimensions honours the optional bound", () => {
  assert.deepEqual(computeResizedDimensions(4000, 3000), { width: 1920, height: 1440 });
  assert.deepEqual(computeResizedDimensions(4000, 3000, 512), { width: 512, height: 384 });
  assert.deepEqual(computeResizedDimensions(300, 200, 512), { width: 300, height: 200 });
});
