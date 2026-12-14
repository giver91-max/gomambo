/**
 * Storage beyond one file (SEC-9): the project-wide usage alert, and which
 * paths of a car's files and of an avatar the app accepts from the browser
 * or may delete (authz: a stored path must never get somebody else's file
 * deleted).
 *
 *   npm run test:card
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  STORAGE_ALERT_BYTES,
  STORAGE_PLAN_BYTES,
  formatMegabytes,
  summarizeStorageUsage,
} from "../../src/lib/storage-housekeeping";
import {
  UPLOADED_FILE_RE,
  isCarUploadPath,
  isDeletableCarFilePath,
  isOwnAvatarPath,
} from "../../src/lib/car-file-paths";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CAR = "33333333-3333-4333-8333-333333333333";
const OTHER_CAR = "44444444-4444-4444-8444-444444444444";
const FILE = "55555555-5555-4555-8555-555555555555.jpg";

test("the alert threshold sits below the plan", () => {
  assert.equal(STORAGE_PLAN_BYTES, 1024 ** 3);
  assert.equal(STORAGE_ALERT_BYTES, 700 * 1024 ** 2);
  assert.ok(STORAGE_ALERT_BYTES < STORAGE_PLAN_BYTES);
});

test("summarizeStorageUsage adds up the buckets (bigint arrives as text) and flags only above the threshold", () => {
  const summary = summarizeStorageUsage([
    { bucket: "avatars", files: "3", bytes: "1000" },
    { bucket: "car-images", files: 10, bytes: 5000 },
  ]);
  assert.equal(summary.totalBytes, 6000);
  assert.equal(summary.totalFiles, 13);
  assert.equal(summary.overLimit, false);
  assert.deepEqual(
    summary.buckets.map((b) => b.bucket),
    ["car-images", "avatars"]
  );
  assert.equal(summarizeStorageUsage([{ bucket: "x", files: 1, bytes: STORAGE_ALERT_BYTES }]).overLimit, false);
  assert.equal(summarizeStorageUsage([{ bucket: "x", files: 1, bytes: STORAGE_ALERT_BYTES + 1 }]).overLimit, true);
  assert.equal(summarizeStorageUsage([]).totalBytes, 0);
});

test("formatMegabytes rounds up to whole megabytes", () => {
  assert.equal(formatMegabytes(0), "0 MB");
  assert.equal(formatMegabytes(1), "1 MB");
  assert.equal(formatMegabytes(700 * 1024 ** 2), "700 MB");
  assert.equal(formatMegabytes(700 * 1024 ** 2 + 1), "701 MB");
});

test("a car upload path from the browser: this folder, this car, a UUID file name", () => {
  assert.ok(UPLOADED_FILE_RE.test(FILE));
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/${FILE}`, OWNER, CAR), true);
  assert.equal(isCarUploadPath(`${OTHER}/${CAR}/${FILE}`, OWNER, CAR), false, "someone else's folder");
  assert.equal(isCarUploadPath(`${OWNER}/${OTHER_CAR}/${FILE}`, OWNER, CAR), false, "another car");
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/x/${FILE}`, OWNER, CAR), false, "deeper");
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/../${OTHER}/${FILE}`, OWNER, CAR), false, "..");
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/zdjecie.jpg`, OWNER, CAR), false, "not a UUID name");
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/${FILE}x`, OWNER, CAR), true, "a 4-letter extension");
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/${FILE}.exe.php`, OWNER, CAR), false);
  assert.equal(isCarUploadPath(null, OWNER, CAR), false);
  assert.equal(isCarUploadPath(`${OWNER}/${CAR}/${FILE}`, "", CAR), false);
});

test("a stored car file is deleted only when it belongs to that car", () => {
  assert.equal(isDeletableCarFilePath(`${OWNER}/${CAR}/${FILE}`, CAR), true);
  // An admin's upload for this car lives in the admin's folder: still this car's file.
  assert.equal(isDeletableCarFilePath(`${OTHER}/${CAR}/${FILE}`, CAR), true);
  assert.equal(isDeletableCarFilePath(`${OTHER}/${OTHER_CAR}/${FILE}`, CAR), false, "another car's photo");
  assert.equal(isDeletableCarFilePath(`${OTHER}/${FILE}`, CAR), false, "two segments");
  assert.equal(isDeletableCarFilePath(`${OWNER}/${CAR}/a/${FILE}`, CAR), false, "four segments");
  assert.equal(isDeletableCarFilePath(`${OWNER}/${CAR}/..`, CAR), false);
  assert.equal(isDeletableCarFilePath(`/${CAR}/${FILE}`, CAR), false);
  assert.equal(isDeletableCarFilePath(`${OWNER}/${CAR}/`, CAR), false);
  assert.equal(isDeletableCarFilePath(undefined, CAR), false);
});

test("an avatar only from the account's own folder", () => {
  assert.equal(isOwnAvatarPath(`${OWNER}/${FILE}`, OWNER), true);
  assert.equal(isOwnAvatarPath(`${OTHER}/${FILE}`, OWNER), false);
  assert.equal(isOwnAvatarPath(`${OWNER}/a/${FILE}`, OWNER), false);
  assert.equal(isOwnAvatarPath(`${OWNER}/..`, OWNER), false);
  assert.equal(isOwnAvatarPath(`${OWNER}/`, OWNER), false);
  assert.equal(isOwnAvatarPath(null, OWNER), false);
});

test("the server actions check browser paths and delete only stored, checked ones", () => {
  const edit = read("src/app/dashboard/cars/[id]/edit/actions.ts");
  const fn = (name: string) => {
    const start = edit.indexOf(`export async function ${name}(`);
    assert.ok(start >= 0, name);
    const next = edit.indexOf("\nexport async function ", start + 1);
    return edit.slice(start, next < 0 ? undefined : next);
  };
  assert.match(fn("addCarPhoto"), /isCarUploadPath\(path, user\.id, carId\)/);
  assert.match(fn("setCarInsuranceDocument"), /isCarUploadPath\(path, car\.owner_id, carId\)/);
  // The file removed is the one the deleted row named.
  const remove = fn("removeCarPhoto");
  assert.match(remove, /\.select\("storage_path"\)/);
  assert.match(remove, /isDeletableCarFilePath\(/);
  assert.doesNotMatch(remove, /storagePath/);
  assert.match(edit, /async function deleteCarCore[\s\S]*isDeletableCarFilePath\(p, carId\)/);
  // The OC policy goes with the car too: read before the delete (car_private
  // cascades), removed after it, with the service role (an admin's upload).
  const deleteCar = edit.slice(edit.indexOf("async function deleteCarCore"));
  const policyRead = deleteCar.indexOf('.select("insurance_document_path")');
  const carDelete = deleteCar.indexOf('.from("cars").delete()');
  const policyRemove = deleteCar.indexOf("isDeletableCarFilePath(insurancePath, carId)");
  assert.ok(policyRead >= 0 && carDelete > policyRead && policyRemove > carDelete, "policy read → delete → remove");
  assert.match(deleteCar.slice(policyRemove), /^isDeletableCarFilePath\(insurancePath, carId\)\) \{\s*const \{ error: removeError \} = await createAdminClient\(\)\.storage\.from\("car-insurance"\)/);
  // An admin's policy upload lands in the admin's own folder and is moved to
  // the owner's before anything points at it.
  const insurance = fn("setCarInsuranceDocument");
  assert.match(insurance, /isAdmin && isCarUploadPath\(path, user\.id, carId\)/);
  assert.match(insurance, /\.from\("car-insurance"\)\.move\(path, storedPath\)/);
  assert.match(insurance, /insurance_document_path: storedPath/);

  const purge = read("src/lib/delete-account.ts");
  assert.match(purge, /isOwnAvatarPath\(profile\?\.avatar_path, userId\)/);
  assert.match(purge, /isDeletableCarFilePath\(p, car\.id\)/);
  assert.match(purge, /isDeletableCarFilePath\(carPrivate\?\.insurance_document_path, car\.id\)/);
});
