/**
 * Which storage paths the app accepts for a car's files and an avatar, and
 * which stored paths it may delete. Pure, no imports: the server actions,
 * delete-account and the node tests share it.
 *
 * The browser names every upload `<folder>/<car id>/<uuid>.<ext>`
 * (new-car-form.tsx, photo-manager.tsx, insurance-manager.tsx) and an avatar
 * `<user id>/<uuid>.<ext>` (avatar-manager.tsx). A path the browser sends is
 * only ever trusted in that shape: stored as sent, it could point a car at
 * somebody else's file, which deleting the car or the account then deleted
 * with the service role. The database checks the same shape for sessions
 * (car_file_path_allowed, migration 0054).
 */

/** What the browser names an upload: a random UUID and a short extension. */
export const UPLOADED_FILE_RE = /^[0-9a-f-]{36}\.[a-z0-9]{1,5}$/i;

/** A file uploaded for this car into this folder: `${folder}/${carId}/<uuid>.<ext>`. */
export function isCarUploadPath(path: unknown, folder: string, carId: string): path is string {
  if (typeof path !== "string" || !folder || !carId) return false;
  const prefix = `${folder}/${carId}/`;
  return path.startsWith(prefix) && UPLOADED_FILE_RE.test(path.slice(prefix.length));
}

/**
 * A stored path of this car's file that may be deleted: exactly three
 * segments with the car's id second and no "..". Whoever uploaded it (the
 * owner, or an admin into their own folder), it belongs to this car; a path
 * of another car's file never passes, whatever row it came from.
 */
export function isDeletableCarFilePath(path: unknown, carId: string): path is string {
  if (typeof path !== "string" || !carId || path.includes("..")) return false;
  const parts = path.split("/");
  return parts.length === 3 && parts[0] !== "" && parts[1] === carId && parts[2] !== "";
}

/** An avatar in the account's own folder: `${userId}/<file>`, nothing deeper, no "..". */
export function isOwnAvatarPath(path: unknown, userId: string): path is string {
  if (typeof path !== "string" || !userId || path.includes("..")) return false;
  const parts = path.split("/");
  return parts.length === 2 && parts[0] === userId && parts[1] !== "";
}
