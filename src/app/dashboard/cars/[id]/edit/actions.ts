"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionPassesMfa } from "@/lib/admin-guard";
import { sendNotificationEmail } from "@/lib/email";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { DEPOSIT_HELD_STATES } from "@/lib/deposit";
import { isMaintenanceMode } from "@/lib/maintenance";
import { hasAcceptedCurrentTerms } from "@/lib/terms";
import { identityResumeBlockedMessage, isIdentityWithdrawalPause } from "@/lib/identity-withdrawal";
import {
  groundAllowed,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
  type ModerationGround,
} from "@/lib/moderation-statement";
import { existingContentReportId, recordModerationDecision } from "@/lib/moderation-log";
import { isCarUploadPath, isDeletableCarFilePath } from "@/lib/car-file-paths";
import {
  isAwaitingOwnerStatement,
  PARTNER_INACTIVE_REASON,
  RENTAL_RIGHT_PENDING_REASON,
} from "@/app/admin/cars/approval-gate";
import {
  carDocumentsExpired,
  carWriteErrorMessage,
  DOCUMENTS_EXPIRED_REASON,
  joinPolishList,
  missingCarDocuments,
  ownerListingGate,
  parseCarDocumentsForm,
  parseCarListingForm,
  rentalRightConfirmBlocker,
  type CarDocumentsRecord,
  type CarListingFields,
} from "@/lib/car-form";
import type { Car, CarPrivate } from "@/types/database";

export type EditCarState = {
  error: string | null;
  success?: boolean;
  /** The save sent a published (or paused) car back to GoMambo's review. */
  backToReview?: boolean;
  /** A published (or paused) car was saved and stayed as it was. */
  stayedApproved?: boolean;
  /** Said instead of the standard success line (an admin's save that moved the car). */
  notice?: string;
};

// Shown instead of the database's own (English) error text; the details go
// to the server log through carWriteErrorMessage.
const SAVE_FAILED = "Nie udało się zapisać zmian. Spróbuj ponownie za chwilę.";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireOwnedCar(carId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const [{ data: car }, { data: profile }] = await Promise.all([
    supabase
      .from("cars")
      .select("owner_id, status, partner_id, rejection_reason, partners(status)")
      .eq("id", carId)
      .single(),
    supabase.from("profiles").select("role").eq("id", user.id).single(),
  ]);
  // Admin powers here mean writing someone else's car with the admin's own
  // session — the reviewer, so no trip back to review — so only on a session
  // that passed two-step verification when the account has it on (SEC-V2).
  // Without the code the admin counts as an ordinary owner: no access to
  // anyone else's car.
  const isAdmin = profile?.role === "admin" && (await sessionPassesMfa(supabase, user));

  if (!car || (car.owner_id !== user.id && !isAdmin)) {
    return {
      supabase,
      user,
      car: null as null | {
        owner_id: string;
        status: string;
        partner_id: string | null;
        rejection_reason: string | null;
        partners: { status: string } | null;
      },
      isAdmin,
    };
  }

  return { supabase, user, car, isAdmin };
}

// Whether an edit sends a published (or paused) car back to review is the
// database's call since 0054 (OWN-12: enforce_car_update_rules and the
// car_images / car_private triggers), not this file's. A change to what
// GoMambo reviewed — photos, the policy, the plate, the dates, the
// description, the make… — by anyone but an admin's own session sends it
// back; prices, the deposit and the other commercial terms do not. So an
// admin's edit is written with the admin's SESSION (to the database, the
// reviewer) and an owner's with the service role (to the database, not an
// admin). The app only reads back what happened, tells the owner, and mails
// auto@gomambo.pl; the admins' panel entry is the database's own, so none is
// inserted here.

/** Whether the car just left the catalogue (or a pause) for review. */
async function wentBackToReview(carId: string, statusBefore: string): Promise<boolean> {
  if (statusBefore !== "approved" && statusBefore !== "paused") return false;
  const { data } = await createAdminClient().from("cars").select("status").eq("id", carId).maybeSingle();
  return data?.status === "pending";
}

/** The mail to auto@gomambo.pl when an owner's edit sent a car back to review. */
async function emailCarBackToReview(carId: string, user: User, what: string): Promise<void> {
  const { data: car } = await createAdminClient()
    .from("cars")
    .select("brand, model, year, city")
    .eq("id", carId)
    .maybeSingle();
  if (!car) return;
  const carLabel = `${car.brand} ${car.model} (${car.year})`;
  const ownerName = String(user.user_metadata?.full_name ?? user.email ?? "nieznany");
  // Free text (make, model, city, name): escaped, or a "make" holding an
  // <a href> becomes a link in a mail from the GoMambo domain.
  await sendNotificationEmail({
    to: "auto@gomambo.pl",
    subject: `Zmienione auto do ponownej weryfikacji: ${car.brand} ${car.model}`.trim(),
    html: `
      <p>Zatwierdzone auto zostało zmienione i wróciło do weryfikacji. Do czasu ponownego zatwierdzenia nie ma go w katalogu.</p>
      <ul>
        <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
        <li><strong>Miasto:</strong> ${escapeHtml(car.city ?? "")}</li>
        <li><strong>Co się zmieniło:</strong> ${escapeHtml(what)}</li>
        <li><strong>Właściciel:</strong> ${escapeHtml(ownerName)} (${escapeHtml(user.email ?? "")})</li>
      </ul>
      <p><a href="${SITE_URL}/admin/cars">Przejdź do panelu admina</a></p>
    `,
  });
}

/** The reviewed fields of the edit form, as the mail names them. */
const REVIEWED_FIELD_LABELS: [keyof CarListingFields, string][] = [
  ["brand", "marka"],
  ["model", "model"],
  ["year", "rok produkcji"],
  ["city", "miasto"],
  ["description", "opis"],
  ["vehicle_type", "typ pojazdu"],
  ["fuel_type", "rodzaj paliwa"],
  ["transmission", "skrzynia biegów"],
  ["seats", "liczba miejsc"],
  ["delivery_available", "dowóz"],
  ["delivery_info", "opis dowozu"],
];

type DocumentUpdate = Partial<
  Pick<
    CarPrivate,
    | "insurance_valid_until"
    | "inspection_valid_until"
    | "rental_right_confirmed_at"
    | "rental_right_confirmed_by"
    | "rental_right_source"
  >
>;

/**
 * What changed, for the mail only — whether the car goes back to review is
 * decided by the database. The rental-right statement is left out: it is the
 * owner's declaration, not reviewed content, and does not send a car back.
 */
function describeReviewedChanges(
  before: Car | null,
  fields: CarListingFields,
  privBefore: Pick<CarPrivate, "registration_number" | "insurance_valid_until" | "inspection_valid_until"> | null,
  registrationNumber: string,
  documentUpdate: DocumentUpdate
): string {
  const same = (a: unknown, b: unknown) => String(a ?? "") === String(b ?? "");
  const changed: string[] = [];
  if (before) {
    for (const [field, label] of REVIEWED_FIELD_LABELS) {
      if (!same(before[field], fields[field])) changed.push(label);
    }
  }
  if (!same(privBefore?.registration_number, registrationNumber || null)) changed.push("numer rejestracyjny");
  if (
    documentUpdate.insurance_valid_until !== undefined &&
    !same(privBefore?.insurance_valid_until, documentUpdate.insurance_valid_until)
  ) {
    changed.push("data ważności OC");
  }
  if (
    documentUpdate.inspection_valid_until !== undefined &&
    !same(privBefore?.inspection_valid_until, documentUpdate.inspection_valid_until)
  ) {
    changed.push("termin badania technicznego");
  }
  return changed.length > 0 ? changed.join(", ") : "dane auta";
}

export async function updateCarDetails(
  carId: string,
  _prevState: EditCarState,
  formData: FormData
): Promise<EditCarState> {
  const { supabase, user, car, isAdmin } = await requireOwnedCar(carId);
  if (!user) redirect("/login");
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }

  const parsed = parseCarListingForm(formData);
  if (!parsed.ok) {
    return { error: parsed.error };
  }
  const { fields, registrationNumber } = parsed;
  // An admin editing their OWN car is its owner here: they give the dates and
  // the rental-right statement like anyone else.
  const actingAsAdmin = isAdmin && car.owner_id !== user.id;

  const admin = createAdminClient();
  // The admin's session for an admin: to the database the reviewer, so the
  // edit never sends the car back (OWN-12, 0054). The service role for an
  // owner: cars_update_own_or_admin would let the session write too, but the
  // dates and the statement are pinned for an owner's session (0051), and
  // the service role counts as "not an admin" just the same.
  const writer = isAdmin ? supabase : admin;

  // Owners give the OC / inspection dates on every save, so cars listed
  // before 0051 get them the first time they are edited. An admin fixing a
  // typo in someone's listing may not know them, so for the admin they are
  // checked only when filled in — and the rental-right statement is never
  // the admin's to make here.
  const { data: currentPrivate } = await admin
    .from("car_private")
    .select(
      "rental_right_confirmed_at, rental_right_confirmed_by, rental_right_source, insurance_valid_until, inspection_valid_until, registration_number"
    )
    .eq("car_id", carId)
    .maybeSingle();
  const postedInsurance = String(formData.get("insurance_valid_until") ?? "").trim();
  const postedInspection = String(formData.get("inspection_valid_until") ?? "").trim();
  // For the admin: only dates they actually changed. The form is prefilled,
  // so "given" would otherwise be true for every car with dates — and an
  // expired one would block the admin from saving anything at all.
  const adminChangedDocs =
    (!!postedInsurance && postedInsurance !== (currentPrivate?.insurance_valid_until ?? "")) ||
    (!!postedInspection && postedInspection !== (currentPrivate?.inspection_valid_until ?? ""));
  let documentUpdate: DocumentUpdate = {};
  if (!actingAsAdmin || adminChangedDocs) {
    const docs = parseCarDocumentsForm(formData, {
      rentalRightAlreadyConfirmed: actingAsAdmin || !!currentPrivate?.rental_right_confirmed_at,
    });
    if (!docs.ok) return { error: docs.error };
    documentUpdate = {
      ...docs.documents,
      // Who made the statement and where (N3, 0054). The service role is
      // trusted with the owner it acts for; an admin session is recorded as
      // that admin by the trigger, whatever is sent.
      ...(docs.rentalRightConfirmedNow
        ? {
            rental_right_confirmed_at: new Date().toISOString(),
            rental_right_confirmed_by: user.id,
            rental_right_source: "owner_edit" as const,
          }
        : {}),
    };
  }

  const wasApproved = car.status === "approved" || car.status === "paused";
  const writePrivate = () =>
    writer
      .from("car_private")
      // The plate is kept out of the public listing row (see 0037).
      .upsert({ car_id: carId, registration_number: registrationNumber || null, ...documentUpdate });
  const writeCar = () =>
    writer
      .from("cars")
      .update({ ...fields })
      .eq("id", carId)
      .select("status, rejection_reason")
      .single();

  // The order differs. An owner's edit writes the listing FIRST: a change of
  // its content takes the car out of the catalogue right there, before new
  // dates land (and the car_private write sends it back on its own when
  // only the plate or the dates change). An admin's edit (their own car
  // included) keeps the status, so the expired-documents invariant (0051)
  // fires on it and must already see the dates entered in this save:
  // car_private goes first, and is put back if the car update fails.
  if (!isAdmin) {
    // For the mail to auto@gomambo.pl only: what the listing was before.
    const { data: before } = wasApproved
      ? await admin.from("cars").select("*").eq("id", carId).single()
      : { data: null };
    const { error } = await writeCar();
    if (error) return { error: carWriteErrorMessage(error, SAVE_FAILED, "updateCarDetails: cars update failed") };
    const { error: privateError } = await writePrivate();
    if (privateError) {
      return { error: carWriteErrorMessage(privateError, SAVE_FAILED, "updateCarDetails: car_private upsert failed") };
    }

    const backToReview = await wentBackToReview(carId, car.status);
    if (backToReview) {
      await emailCarBackToReview(
        carId,
        user,
        describeReviewedChanges(before, fields, currentPrivate, registrationNumber, documentUpdate)
      );
    }

    revalidatePath("/dashboard");
    revalidatePath(`/dashboard/cars/${carId}/edit`);
    revalidatePath(`/auta/${carId}`);
    revalidatePath("/admin/cars");
    return { error: null, success: true, backToReview, stayedApproved: wasApproved && !backToReview };
  }

  const { error: privateError } = await writePrivate();
  if (privateError) {
    return { error: carWriteErrorMessage(privateError, SAVE_FAILED, "updateCarDetails: car_private upsert failed") };
  }
  const { data: saved, error } = await writeCar();
  if (error) {
    if (currentPrivate) {
      // Back as it was, through the same writer. The statement is written
      // back only when this save made it (an admin's own car, null before):
      // an admin session changing any of its columns is recorded by the
      // database as a new statement by that admin (0054), so the statement
      // is never touched when it was not part of the save.
      await writer
        .from("car_private")
        .update({
          registration_number: currentPrivate.registration_number,
          insurance_valid_until: currentPrivate.insurance_valid_until,
          inspection_valid_until: currentPrivate.inspection_valid_until,
          ...(documentUpdate.rental_right_confirmed_at !== undefined
            ? {
                rental_right_confirmed_at: currentPrivate.rental_right_confirmed_at,
                rental_right_confirmed_by: currentPrivate.rental_right_confirmed_by,
                rental_right_source: currentPrivate.rental_right_source,
              }
            : {}),
        })
        .eq("car_id", carId);
    }
    return { error: carWriteErrorMessage(error, SAVE_FAILED, "updateCarDetails: cars update failed") };
  }
  if (wasApproved && saved?.status === "paused" && saved.rejection_reason === DOCUMENTS_EXPIRED_REASON) {
    revalidatePath(`/dashboard/cars/${carId}/edit`);
    if (await carDocumentsExpired(supabase, carId)) {
      return {
        error:
          "Zapisano, ale auto zostało wstrzymane: data ważności OC lub przeglądu już minęła. Wpisz aktualną datę, żeby je przywrócić.",
      };
    }
    // The dates on record are valid now, but nothing lifts GoMambo's marker
    // by itself: an admin's session never sends a car back to review
    // (OWN-12), the owner cannot resume past the marker (0051) and approveCar
    // takes only a car in review. So the car goes to the review queue here,
    // through the admin's session (enforce_car_update_rules lets an admin
    // send any car to 'pending', and the reason goes with the move).
    const { data: moved, error: moveError } = await supabase
      .from("cars")
      .update({ status: "pending", rejection_reason: null })
      .eq("id", carId)
      .eq("status", "paused")
      .eq("rejection_reason", DOCUMENTS_EXPIRED_REASON)
      .select("status")
      .maybeSingle();
    if (moveError || moved?.status !== "pending") {
      if (moveError) console.error("updateCarDetails: could not move the car to review", moveError);
      return {
        error:
          "Zapisano. Daty dokumentów są już aktualne, ale auto nadal jest wstrzymane — cofnij je do oczekujących w panelu aut i zatwierdź.",
      };
    }
    revalidatePath("/dashboard");
    revalidatePath("/admin/cars");
    revalidatePath(`/auta/${carId}`);
    return {
      error: null,
      success: true,
      notice:
        "Zapisano. Daty dokumentów są już aktualne, więc auto przeszło do oczekujących na weryfikację — zatwierdź je w panelu aut.",
    };
  }

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/cars/${carId}/edit`);
  revalidatePath(`/auta/${carId}`);
  return { error: null, success: true };
}

export async function setCarInsuranceDocument(
  carId: string,
  path: string
): Promise<{ error: string | null; backToReview?: boolean; path?: string }> {
  const { supabase, user, car, isAdmin } = await requireOwnedCar(carId);
  if (!user) redirect("/login");
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }

  // The path comes from the browser, and an owner's save is written with
  // the service role: only a file uploaded for this car into the uploader's
  // own folder (insurance-manager.tsx) — the only folder the storage INSERT
  // policy lets a session write to — never somebody else's. That is the
  // owner's folder, or for an admin editing someone else's car the admin's.
  // Read before the checks below narrow `path` (a type guard).
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const inOwnerFolder = isCarUploadPath(path, car.owner_id, carId);
  const inAdminFolder = !inOwnerFolder && isAdmin && isCarUploadPath(path, user.id, carId);
  if (!inOwnerFolder && !inAdminFolder) {
    return { error: "Nieprawidłowa ścieżka pliku. Odśwież stronę i wgraj polisę ponownie." };
  }

  const admin = createAdminClient();

  // An admin's upload moves into the owner's folder before anything points
  // at it: reading a policy is folder-based too (0020), so a file left in
  // the admin's folder could never be opened by the owner. Same file name,
  // so the path keeps the shape car_file_path_allowed (0054) accepts.
  let storedPath = path;
  if (inAdminFolder) {
    storedPath = `${car.owner_id}/${carId}/${fileName}`;
    const { error: moveError } = await admin.storage.from("car-insurance").move(path, storedPath);
    if (moveError) {
      console.error("setCarInsuranceDocument: could not move the admin's upload", { carId, message: moveError.message });
      // The browser removes its upload after a refusal.
      return { error: "Nie udało się zapisać polisy. Spróbuj ponownie." };
    }
  }

  const { data: existing } = await admin
    .from("car_private")
    .select("insurance_document_path")
    .eq("car_id", carId)
    .maybeSingle();

  // The admin's session for an admin (the reviewer), the service role for an
  // owner — a new policy file sends a published car back to review (0054).
  const { error } = await (isAdmin ? supabase : admin)
    .from("car_private")
    .upsert({ car_id: carId, insurance_document_path: storedPath });

  if (error) {
    // A moved file is no longer where the browser would remove it from.
    if (storedPath !== path) await admin.storage.from("car-insurance").remove([storedPath]);
    return {
      error: carWriteErrorMessage(error, "Nie udało się zapisać polisy. Spróbuj ponownie.", "setCarInsuranceDocument failed"),
    };
  }

  if (
    existing?.insurance_document_path &&
    existing.insurance_document_path !== storedPath &&
    isDeletableCarFilePath(existing.insurance_document_path, carId)
  ) {
    await supabase.storage.from("car-insurance").remove([existing.insurance_document_path]);
  }

  const backToReview = !isAdmin && (await wentBackToReview(carId, car.status));
  if (backToReview) await emailCarBackToReview(carId, user, "polisa OC (nowy plik)");

  revalidatePath(`/dashboard/cars/${carId}/edit`);
  revalidatePath("/dashboard");
  revalidatePath(`/auta/${carId}`);
  return { error: null, backToReview, path: storedPath };
}

export async function addCarPhoto(
  carId: string,
  path: string,
  position: number
): Promise<{ error: string | null; imageId?: string; backToReview?: boolean }> {
  const { supabase, user, car, isAdmin } = await requireOwnedCar(carId);
  if (!user) redirect("/login");
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }

  // The path comes from the browser: only a file uploaded for this car into
  // the caller's own folder (photo-manager.tsx uploads to `${user.id}/${carId}/`,
  // an admin's too). Deleting the car or the account deletes the files its
  // rows name, so a foreign path here would let anyone remove another
  // owner's photo. The database checks the same (0054, car_file_path_allowed).
  if (!isCarUploadPath(path, user.id, carId)) {
    return { error: "Nieprawidłowa ścieżka zdjęcia. Odśwież stronę i dodaj zdjęcie ponownie." };
  }

  // The new row's id goes back to the photo manager: removing a photo added
  // in the same visit used to send its storage path as the id, which deleted
  // the file and left the row — a broken image on the listing. Written with
  // the session: an owner's new photo sends a published car back to review
  // (0054), an admin's does not.
  const { data: inserted, error } = await supabase
    .from("car_images")
    .insert({ car_id: carId, storage_path: path, position })
    .select("id")
    .single();

  if (error || !inserted) {
    return {
      error: carWriteErrorMessage(error, "Nie udało się zapisać zdjęcia. Spróbuj ponownie.", "addCarPhoto failed"),
    };
  }

  // Several photos are added one call after another: only the first finds
  // the car still published, so the mail goes once.
  const backToReview = !isAdmin && (await wentBackToReview(carId, car.status));
  if (backToReview) await emailCarBackToReview(carId, user, "zdjęcia (dodane)");

  revalidatePath(`/dashboard/cars/${carId}/edit`);
  revalidatePath(`/auta/${carId}`);
  revalidatePath("/dashboard");
  return { error: null, imageId: inserted.id, backToReview };
}

/**
 * Removes one photo row and then its file: the file the deleted row named,
 * never a path the browser sends (it used to delete whatever path came with
 * the call).
 */
export async function removeCarPhoto(
  carId: string,
  imageId: string
): Promise<{ error: string | null; backToReview?: boolean }> {
  const { supabase, user, car, isAdmin } = await requireOwnedCar(carId);
  if (!user) redirect("/login");
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }

  // The row first, then the file: a failed delete must not leave the
  // listing pointing at a file that is already gone.
  const { data: deleted, error } = await supabase
    .from("car_images")
    .delete()
    .eq("id", imageId)
    .eq("car_id", carId)
    .select("storage_path");
  if (error) {
    return {
      error: carWriteErrorMessage(error, "Nie udało się usunąć zdjęcia. Spróbuj ponownie.", "removeCarPhoto failed"),
    };
  }
  const paths = (deleted ?? []).map((row) => row.storage_path).filter((p) => isDeletableCarFilePath(p, carId));
  if (paths.length > 0) {
    await supabase.storage.from("car-images").remove(paths);
  }

  const backToReview = !isAdmin && (await wentBackToReview(carId, car.status));
  if (backToReview) await emailCarBackToReview(carId, user, "zdjęcia (usunięte)");

  revalidatePath(`/dashboard/cars/${carId}/edit`);
  revalidatePath(`/auta/${carId}`);
  revalidatePath("/dashboard");
  return { error: null, backToReview };
}

/** An admin's removal of someone else's listing: the statement of reasons (DSA art. 17). */
type CarRemovalModeration = { reason: string; ground: string; contentReportId?: string | null };

// Shared by the single-car delete button (which redirects afterward) and
// bulkDeleteCars (which doesn't — redirecting mid-loop makes no sense for
// a multi-car operation, so that caller just aggregates results instead).
async function deleteCarCore(carId: string, moderation?: CarRemovalModeration): Promise<{ error: string | null }> {
  const { supabase, user, car, isAdmin } = await requireOwnedCar(carId);
  if (!user) redirect("/login");
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }

  // An admin deleting someone else's listing is a moderation decision: the
  // owner gets the reason, the ground and how to appeal, even with e-mail
  // notifications off, and it goes to the register. Without a reason it is
  // refused — bulkDeleteCars passes none, so it never removes others' cars.
  const adminRemoval = isAdmin && car.owner_id !== user.id;
  const removalReason = moderation?.reason?.trim() ?? "";
  let removal: { ground: ModerationGround; brand: string; model: string; label: string } | null = null;
  if (adminRemoval) {
    if (!removalReason) return { error: "Napisz powód usunięcia — właściciel dostanie go w e-mailu." };
    const ground = moderation?.ground ?? "";
    if (!groundAllowed("car_deleted", ground)) return { error: "Wybierz podstawę decyzji." };
    const { data: details } = await supabase.from("cars").select("brand, model, year").eq("id", carId).maybeSingle();
    removal = {
      ground,
      brand: details?.brand ?? "",
      model: details?.model ?? "",
      label: details ? `${details.brand} ${details.model} (${details.year})` : "auto",
    };
  }

  // Deleting the car deletes its bookings, and the database refuses that
  // while a deposit is still held or owed back (0052). Asked first, so a
  // refused delete does not leave the listing without its photos. Service
  // role: the deposits are the renters' as much as the owner's.
  const { data: openDeposits } = await createAdminClient()
    .from("booking_deposits")
    .select("booking_id, bookings!inner(car_id)")
    .eq("bookings.car_id", carId)
    .or(`status.in.(processing,${DEPOSIT_HELD_STATES.join(",")}),refund_status.in.(pending,failed)`)
    .limit(1);
  if ((openDeposits ?? []).length > 0) {
    return {
      error:
        "To auto ma rezerwację z kaucją, która nie jest jeszcze rozliczona. Usuniesz je po rozliczeniu kaucji.",
    };
  }

  const { data: images } = await supabase
    .from("car_images")
    .select("storage_path")
    .eq("car_id", carId);
  // The OC policy file: car_private goes with the car (cascade), so its path
  // is read first. Service role: the row is the owner's and the admin's only.
  const { data: carPrivate } = await createAdminClient()
    .from("car_private")
    .select("insurance_document_path")
    .eq("car_id", carId)
    .maybeSingle();

  // Only this car's own files (<folder>/<car id>/<file>): a row that names
  // another car's photo must not get it deleted.
  const imagePaths = (images ?? []).map((i) => i.storage_path).filter((p) => isDeletableCarFilePath(p, carId));
  if (imagePaths.length > 0) {
    await supabase.storage.from("car-images").remove(imagePaths);
  }

  const { error } = await supabase.from("cars").delete().eq("id", carId);
  if (error) {
    return {
      error: carWriteErrorMessage(error, "Nie udało się usunąć auta. Spróbuj ponownie.", "deleteCar failed"),
    };
  }

  // After the delete, so a refused one keeps its policy. The same check as
  // the photos: only this car's own file. Service role: an owner's session
  // could not remove a policy an admin uploaded into another folder.
  const insurancePath = carPrivate?.insurance_document_path;
  if (isDeletableCarFilePath(insurancePath, carId)) {
    const { error: removeError } = await createAdminClient().storage.from("car-insurance").remove([insurancePath]);
    if (removeError) {
      console.error("deleteCar: could not remove the policy file", { carId, message: removeError.message });
    }
  }

  if (removal) {
    const reportId = await existingContentReportId(moderation?.contentReportId);
    await notifyUser({
      userId: car.owner_id,
      type: "car_unpublished",
      fallbackType: "car_rejected",
      alwaysEmail: true,
      subject: `Usunęliśmy ogłoszenie: ${removal.brand} ${removal.model}`.trim(),
      body: `Usunęliśmy ogłoszenie ${removal.label}. Powód: ${withPeriod(removalReason)}${moderationBodySuffix(removal.ground)}`,
      emailHtml: `
        <p>Usunęliśmy Twoje ogłoszenie z GoMambo.</p>
        <ul>
          <li><strong>Auto:</strong> ${escapeHtml(removal.label)}</li>
        </ul>
        ${moderationStatementHtml({
          kind: "car_deleted",
          facts: removalReason,
          ground: removal.ground,
          automation: { kind: "human" },
          afterNotice: !!reportId,
        })}
      `,
      link: "/dashboard",
    });
    await recordModerationDecision({
      kind: "car_deleted",
      targetId: carId,
      targetLabel: removal.label,
      affectedUserId: car.owner_id,
      ground: removal.ground,
      facts: removalReason,
      automation: "human",
      contentReportId: reportId,
      decidedBy: user.id,
    });
  }
  return { error: null };
}

export async function deleteCar(
  carId: string,
  redirectTo: string = "/dashboard",
  moderation?: CarRemovalModeration
): Promise<{ error: string | null }> {
  const result = await deleteCarCore(carId, moderation);
  if (result.error) {
    return result;
  }

  revalidatePath("/dashboard");
  revalidatePath("/admin");
  revalidatePath("/admin/cars");
  revalidatePath("/admin/naruszenia");
  revalidatePath(`/auta/${carId}`);
  redirect(redirectTo);
}

export async function bulkDeleteCars(
  carIds: string[]
): Promise<{ succeeded: string[]; failed: { carId: string; error: string }[] }> {
  const succeeded: string[] = [];
  const failed: { carId: string; error: string }[] = [];

  for (const carId of carIds) {
    const result = await deleteCarCore(carId);
    if (result.error) {
      failed.push({ carId, error: result.error });
    } else {
      succeeded.push(carId);
    }
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/kalendarz");
  return { succeeded, failed };
}

// Neutral on purpose: the marker is on cars an admin added for the owner and
// on the owner's own cars without the statement alike.
const RESUME_NEEDS_STATEMENT =
  "To auto czeka na Twoje oświadczenie o prawie do wynajmu — potwierdź je w ramce „Potwierdź oświadczenie o prawie do wynajmu” w panelu Moje auta, żeby auto wróciło do katalogu.";

/**
 * Why "Wznów" did not put a car back in the catalogue, read from the marker
 * the database keeps on it — the database alone decides (enforce_car_update_rules),
 * this only explains. The order is the critique's: the statement (N3), the
 * identity, the expired documents, then the company, then anything else.
 */
function resumeRefusalMessage(reason: string | null, o: { datesValid?: boolean } = {}): string {
  if (reason === RENTAL_RIGHT_PENDING_REASON) return RESUME_NEEDS_STATEMENT;
  if (isIdentityWithdrawalPause(reason)) return identityResumeBlockedMessage(reason);
  if (reason === DOCUMENTS_EXPIRED_REASON) {
    // The marker outlives the dates: once they are valid again, only a new
    // review lifts it (enforce_car_update_rules, 0051), so saying "expired"
    // would send the owner looking for a problem that is gone.
    return o.datesValid
      ? "Nie można wznowić: auto wstrzymaliśmy, gdy wygasła polisa OC lub badanie techniczne, a daty są już aktualne — GoMambo musi jeszcze raz sprawdzić dokumenty. Napisz do nas przez czat, a auto wróci do weryfikacji."
      : "Nie można wznowić: polisa OC lub badanie techniczne wygasło. Dodaj aktualny dokument i datę w edycji auta — ogłoszenie wróci wtedy do weryfikacji.";
  }
  if (reason === PARTNER_INACTIVE_REASON) {
    return "Wypożyczalnia nie jest w tej chwili aktywna w GoMambo — auta wrócą do katalogu po jej weryfikacji.";
  }
  return "Nie udało się wznowić ogłoszenia — sprawdź dokumenty auta.";
}

/** The refusals "Wznów" can know before writing anything; null when the write may go ahead. */
async function resumePrecheck(
  supabase: Awaited<ReturnType<typeof createClient>>,
  carId: string,
  car: { status: string; rejection_reason: string | null; partner_id: string | null; partners: { status: string } | null }
): Promise<string | null> {
  // The statement first: the company and the documents may be fine, and
  // only the confirm box lifts this marker.
  if (isAwaitingOwnerStatement(car)) return resumeRefusalMessage(car.rejection_reason);
  // The database refuses to publish a car whose company is not active
  // (enforce_car_update_rules, 0042), so without this the resume would
  // silently do nothing.
  if (car.partner_id && car.partners?.status !== "active") return resumeRefusalMessage(PARTNER_INACTIVE_REASON);
  if (await carDocumentsExpired(supabase, carId)) return resumeRefusalMessage(DOCUMENTS_EXPIRED_REASON);
  return null;
}

export async function bulkSetCarStatus(
  carIds: string[],
  nextStatus: "approved" | "paused"
): Promise<{ succeeded: string[]; failed: { carId: string; error: string }[] }> {
  const succeeded: string[] = [];
  const failed: { carId: string; error: string }[] = [];

  for (const carId of carIds) {
    const { supabase, car } = await requireOwnedCar(carId);
    if (!car) {
      failed.push({ carId, error: "Nie masz dostępu do tego ogłoszenia." });
      continue;
    }
    if (car.status !== "approved" && car.status !== "paused") {
      failed.push({ carId, error: "Można wstrzymać lub wznowić tylko zatwierdzone ogłoszenie." });
      continue;
    }
    if (car.status === nextStatus) {
      succeeded.push(carId);
      continue;
    }
    if (nextStatus === "approved") {
      const refusal = await resumePrecheck(supabase, carId, car);
      if (refusal) {
        failed.push({ carId, error: refusal });
        continue;
      }
    }
    const { data: updated, error } = await supabase
      .from("cars")
      .update({ status: nextStatus })
      .eq("id", carId)
      .select("status, rejection_reason")
      .maybeSingle();
    if (error) {
      failed.push({
        carId,
        error: carWriteErrorMessage(error, "Nie udało się zmienić statusu ogłoszenia.", "bulkSetCarStatus failed"),
      });
    } else if (updated?.status !== nextStatus) {
      // A database invariant kept it paused; its marker says which.
      failed.push({
        carId,
        error:
          nextStatus === "approved"
            ? // resumePrecheck has just found the dates valid.
              resumeRefusalMessage(updated?.rejection_reason ?? null, { datesValid: true })
            : "Nie udało się wstrzymać ogłoszenia. Odśwież stronę i spróbuj ponownie.",
      });
    } else {
      succeeded.push(carId);
    }
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/kalendarz");
  return { succeeded, failed };
}

// Toggling between "approved" and "paused" is the status change the
// enforce_car_update_rules trigger lets an owner make directly, so this uses
// the owner's session; sending a car back to review is the triggers' job
// (0054), never this one's.
export async function toggleCarPause(carId: string): Promise<{ error: string | null }> {
  const { supabase, car } = await requireOwnedCar(carId);
  if (!car) {
    return { error: "Nie masz dostępu do tego ogłoszenia." };
  }
  if (car.status !== "approved" && car.status !== "paused") {
    return { error: "Można wstrzymać lub wznowić tylko zatwierdzone ogłoszenie." };
  }

  const nextStatus = car.status === "approved" ? "paused" : "approved";
  if (nextStatus === "approved") {
    const refusal = await resumePrecheck(supabase, carId, car);
    if (refusal) return { error: refusal };
  }
  const { data: updated, error } = await supabase
    .from("cars")
    .update({ status: nextStatus })
    .eq("id", carId)
    .select("status, rejection_reason")
    .maybeSingle();
  if (error) {
    return {
      error: carWriteErrorMessage(error, "Nie udało się zmienić statusu ogłoszenia. Spróbuj ponownie.", "toggleCarPause failed"),
    };
  }
  // Read back: the invariants in enforce_car_update_rules can keep the car
  // paused without an error — an old car without the statement, say, gets
  // the statement marker right here — and "resumed" must not be reported then.
  if (updated?.status !== nextStatus) {
    return {
      error:
        nextStatus === "approved"
          ? // resumePrecheck has just found the dates valid.
            resumeRefusalMessage(updated?.rejection_reason ?? null, { datesValid: true })
          : "Nie udało się wstrzymać ogłoszenia. Odśwież stronę i spróbuj ponownie.",
    };
  }

  revalidatePath("/dashboard");
  revalidatePath(`/auta/${carId}`);
  return { error: null };
}

/**
 * "Potwierdź oświadczenie i opublikuj": the owner's own rental-right
 * statement (N3) for cars the database keeps paused until they make it — a
 * car an admin added for them, or one without the statement that was on its
 * way back into the catalogue. The car was checked already, so it is
 * published straight away, without a second review; an edit before this
 * would have sent it to review instead (0054).
 *
 * held and failed are sentences ready to show, one per car.
 */
export async function confirmRentalRightAndPublish(
  carIds: string[],
  confirmed: boolean
): Promise<{ error: string | null; published: string[]; held: string[]; failed: string[]; catalogueOpen: boolean }> {
  const result = { published: [] as string[], held: [] as string[], failed: [] as string[], catalogueOpen: false };
  if (!confirmed) return { error: "Zaznacz oświadczenie, żeby opublikować auto.", ...result };
  if (
    !Array.isArray(carIds) ||
    carIds.length < 1 ||
    carIds.length > 50 ||
    !carIds.every((id) => typeof id === "string" && UUID_RE.test(id))
  ) {
    return { error: "Nieprawidłowe dane. Odśwież stronę i spróbuj ponownie.", ...result };
  }
  const ids = Array.from(new Set(carIds.map((id) => id.toLowerCase())));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // The middleware puts a new Regulamin in front of every /dashboard page,
  // but not in front of a POST to an action: the statement is made under the
  // Regulamin in force, so it is asked here too.
  const { data: profile } = await supabase.from("profiles").select("terms_version").eq("id", user.id).single();
  if (!hasAcceptedCurrentTerms(profile?.terms_version)) {
    return {
      error: "Najpierw zaakceptuj aktualny regulamin GoMambo — odśwież stronę, a pokażemy go od razu.",
      ...result,
    };
  }
  // The same gate as adding a car: a verified identity, or an active company.
  // TODO(P2B): require the company's P2B terms here once they exist.
  const gate = await ownerListingGate(supabase, user.id);
  if (gate.error) return { error: gate.error, ...result };

  // The owner's session: RLS shows only their own cars, and owner_id is
  // checked again on top.
  const { data: cars } = await supabase
    .from("cars")
    .select(
      "id, owner_id, status, rejection_reason, brand, model, year, car_private(registration_number, insurance_document_path, insurance_valid_until, inspection_valid_until, rental_right_confirmed_at)"
    )
    .in("id", ids)
    .eq("owner_id", user.id);
  const byId = new Map((cars ?? []).map((car) => [car.id, car]));

  // The service role writes the statement and publishes: an owner's session
  // can neither set the statement columns (pinned, 0054) nor lift this
  // marker. It records the owner it acts for, checked above.
  const admin = createAdminClient();
  const publishedLabels: string[] = [];
  for (const id of ids) {
    const car = byId.get(id);
    if (!car) {
      result.failed.push("Nie znaleziono auta — odśwież stronę.");
      continue;
    }
    const label = `${car.brand} ${car.model} (${car.year})`;
    if (!isAwaitingOwnerStatement(car)) {
      result.failed.push(`${label}: to auto nie czeka na Twoje potwierdzenie — odśwież stronę.`);
      continue;
    }
    const priv = ((Array.isArray(car.car_private) ? car.car_private[0] : car.car_private) ??
      null) as CarDocumentsRecord | null;
    // The same check as the box: the documents first, the statement after.
    const blocker = rentalRightConfirmBlocker(priv);
    if (blocker) {
      result.failed.push(`${label}: ${blocker} w edycji auta.`);
      continue;
    }

    if (!priv?.rental_right_confirmed_at) {
      const { error: statementError } = await admin
        .from("car_private")
        .update({
          rental_right_confirmed_at: new Date().toISOString(),
          rental_right_confirmed_by: user.id,
          rental_right_source: "owner_confirm",
        })
        .eq("car_id", id)
        .is("rental_right_confirmed_at", null);
      if (statementError) {
        result.failed.push(
          `${label}: ${carWriteErrorMessage(
            statementError,
            "Nie udało się zapisać oświadczenia. Spróbuj ponownie.",
            "confirmRentalRight: car_private update failed"
          )}`
        );
        continue;
      }
    }

    // Only a car still paused for exactly this reason: anything else that
    // happened meanwhile (an edit sent it to review, an admin acted) wins.
    const { data: published, error: publishError } = await admin
      .from("cars")
      .update({ status: "approved", rejection_reason: null })
      .eq("id", id)
      .eq("status", "paused")
      .eq("rejection_reason", RENTAL_RIGHT_PENDING_REASON)
      .select("status, rejection_reason")
      .maybeSingle();
    if (publishError) {
      console.error("confirmRentalRight: publish failed", { id, code: publishError.code, message: publishError.message });
      result.failed.push(`${label}: zapisaliśmy oświadczenie, ale nie udało się opublikować auta. Spróbuj ponownie za chwilę.`);
      continue;
    }
    if (!published) {
      result.failed.push(`${label}: to auto nie czeka już na Twoje potwierdzenie — odśwież stronę.`);
      continue;
    }
    if (published.status === "approved") {
      result.published.push(id);
      publishedLabels.push(label);
      continue;
    }
    // The database kept it paused under another marker.
    if (published.rejection_reason === DOCUMENTS_EXPIRED_REASON) {
      result.failed.push(
        `${label}: polisa OC lub badanie techniczne wygasło — dodaj aktualny dokument i datę w edycji auta.`
      );
    } else if (published.rejection_reason === PARTNER_INACTIVE_REASON) {
      result.held.push(
        `${label}: oświadczenie zapisane. Auto trafi do katalogu automatycznie, gdy wypożyczalnia będzie aktywna w GoMambo.`
      );
    } else if (isIdentityWithdrawalPause(published.rejection_reason)) {
      result.held.push(
        `${label}: oświadczenie zapisane. Auto trafi do katalogu automatycznie po ponownej weryfikacji Twojej tożsamości w profilu.`
      );
    } else {
      result.failed.push(
        `${label}: oświadczenie zapisane, ale auto nie trafiło do katalogu. Odśwież stronę — jeśli to się powtarza, napisz do nas na kontakt@gomambo.pl.`
      );
    }
  }

  if (publishedLabels.length > 0) {
    const ownerName = String(user.user_metadata?.full_name ?? user.email ?? "nieznany");
    await sendNotificationEmail({
      to: "auto@gomambo.pl",
      subject: `Oświadczenie potwierdzone — zatwierdzone auta: ${publishedLabels.length}`,
      html: `
        <p>Właściciel potwierdził w swoim panelu oświadczenie o prawie do wynajmu. Te auta czekały tylko na nie i są teraz zatwierdzone.</p>
        <ul>${publishedLabels.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
        <p><strong>Konto:</strong> ${escapeHtml(ownerName)} (${escapeHtml(user.email ?? "")})</p>
        <p><a href="${SITE_URL}/admin/cars?status=approved">Przejdź do panelu admina</a></p>
      `,
    });
  }

  result.catalogueOpen = !(await isMaintenanceMode());

  revalidatePath("/dashboard");
  revalidatePath("/admin/cars");
  revalidatePath("/admin");
  for (const id of ids) {
    revalidatePath(`/dashboard/cars/${id}/edit`);
    revalidatePath(`/auta/${id}`);
  }
  return { error: null, ...result };
}

// A rejected car used to be a dead end: the owner fixed what the e-mail asked
// for, the listing stayed "Odrzucone", and nobody at GoMambo knew anything
// had changed — the only way out was deleting it and starting over. This
// puts it back in the queue and tells the admin, the same way a new car does.
export async function resubmitRejectedCar(carId: string): Promise<{ error: string | null }> {
  const { supabase, user, car } = await requireOwnedCar(carId);
  if (!car || car.owner_id !== user.id) {
    return { error: "Nie znaleziono auta." };
  }
  if (car.status !== "rejected") {
    return { error: "To auto nie jest odrzucone — nie trzeba go wysyłać ponownie." };
  }

  const gate = await ownerListingGate(supabase, user.id);
  if (gate.error) return { error: gate.error };

  const [{ count: photoCount }, { data: carPrivate }, { data: details }] = await Promise.all([
    supabase.from("car_images").select("id", { count: "exact", head: true }).eq("car_id", carId),
    supabase
      .from("car_private")
      .select(
        "registration_number, insurance_document_path, insurance_valid_until, inspection_valid_until, rental_right_confirmed_at"
      )
      .eq("car_id", carId)
      .maybeSingle(),
    supabase.from("cars").select("brand, model, year, city").eq("id", carId).single(),
  ]);
  if (!photoCount) return { error: "Dodaj przynajmniej jedno zdjęcie auta." };
  // Everything a new car must have, not only the policy: a car listed before
  // 0051 went back to the queue with no plate, dates or statement, and the
  // reviewer could only reject it again.
  const missing = missingCarDocuments(carPrivate);
  if (missing.length > 0) {
    return { error: `Zanim wyślesz auto ponownie, uzupełnij ${joinPolishList(missing)}.` };
  }

  // Service role: owners cannot move their own car's status (see
  // enforce_car_update_rules), and that is what keeps moderation meaningful.
  const admin = createAdminClient();
  // Read back: only the call that actually moves the car out of 'rejected'
  // may tell the admin. Parallel clicks — or an admin approving it at the
  // same moment — would otherwise each send a notification and an e-mail.
  const { data: moved, error } = await admin
    .from("cars")
    .update({ status: "pending", rejection_reason: null })
    .eq("id", carId)
    .eq("status", "rejected")
    .select("id");
  if (error) {
    return {
      error: carWriteErrorMessage(error, "Nie udało się wysłać auta. Spróbuj ponownie.", "resubmitRejectedCar failed"),
    };
  }
  if (!moved?.length) return { error: "To auto nie jest już odrzucone — odśwież stronę." };

  const carLabel = details ? `${details.brand} ${details.model} (${details.year})` : "auto";
  const ownerName = String(user.user_metadata?.full_name ?? user.email ?? "nieznany");
  await admin.from("admin_notifications").insert({
    type: "new_car_pending",
    body: `Poprawione auto do ponownej weryfikacji: ${carLabel} — ${ownerName}`,
    link: "/admin/cars",
  });
  await sendNotificationEmail({
    to: "auto@gomambo.pl",
    subject: `Poprawione auto do weryfikacji: ${details?.brand ?? ""} ${details?.model ?? ""}`.trim(),
    html: `
      <p>Właściciel poprawił odrzucone auto i wysłał je do ponownej weryfikacji.</p>
      <ul>
        <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
        <li><strong>Miasto:</strong> ${escapeHtml(details?.city ?? "")}</li>
        <li><strong>Właściciel:</strong> ${escapeHtml(ownerName)} (${escapeHtml(user.email ?? "")})</li>
      </ul>
      <p><a href="https://www.gomambo.pl/admin/cars">Przejdź do panelu admina</a></p>
    `,
  });

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/cars/${carId}/edit`);
  revalidatePath("/admin/cars");
  return { error: null };
}
