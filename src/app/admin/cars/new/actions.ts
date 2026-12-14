"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin } from "@/lib/admin-guard";
import { getVerificationStatus } from "@/lib/verification-gate";
import { getPartnerContext, partnerCanList } from "@/lib/partner";
import { parseCarDocumentsForm, parseCarListingForm } from "@/lib/car-form";
import { CURRENT_TERMS_LABEL, hasAcceptedCurrentTerms } from "@/lib/terms";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { RENTAL_RIGHT_PENDING_REASON } from "@/app/admin/cars/approval-gate";
import type { CarDraftResult, CarFormState } from "@/app/dashboard/cars/actions";

// How the owner's in-app notice about a car this tool added begins; the
// e-mail throttle below looks for an unread one by it.
const ADMIN_ADDED_CAR_NOTICE_PREFIX = "GoMambo dodało do Twojego konta auto";

/**
 * An admin adding a car FOR someone — a rental company that sent its fleet
 * as a list, or an owner who asked for help. Rafał's call (2026-11-07): "if
 * someone has a fleet we add the cars for them, it encourages cooperation".
 *
 * The car belongs to the owner exactly as if they had added it themselves:
 * owner_id is theirs, a company's car carries its partner_id (and so never
 * auto-confirms), and the photos and policy end up in THEIR Storage folder,
 * so they can edit and delete them later like any of their own. What the
 * admin does not get is a way around the listing gates: a company must be
 * active, a private owner verified — the same rules as createCar (dashboard/cars/actions.ts) —
 * and the owner's account must have accepted the Regulamin in force.
 *
 * The admin checks the car here, but does NOT make the owner's rental-right
 * statement (N3): in a dispute (a leased car, say) it must be the owner's own
 * declaration. The car is saved as approved and the database (0054) turns it
 * straight into 'paused' with RENTAL_RIGHT_PENDING_REASON. It is published
 * only by confirmRentalRightAndPublish in the owner's panel, and the owner
 * gets one e-mail asking for it — none while an earlier one of these
 * notices is still unread.
 *
 * The browser uploads into the ADMIN's own folder (the only one Storage lets
 * it write to) and attach moves the files across with the service role.
 * Uploading through this action instead would hit Vercel's ~4.5MB body cap,
 * as explained in dashboard/cars/actions.ts.
 */

// Every action below starts with checkAdmin() itself instead of relying on
// /admin's middleware: a server action is a POST anyone can send to any
// page. Its error is returned rather than thrown — in production Next
// replaces a thrown message with a generic English one.

/** The same two gates createCar (dashboard/cars/actions.ts) applies, worded for the admin, plus the Regulamin. */
async function listingGate(
  admin: ReturnType<typeof createAdminClient>,
  ownerId: string
): Promise<{ partnerId: string | null; error: string | null }> {
  const { data: owner } = await admin.from("profiles").select("id, terms_version").eq("id", ownerId).maybeSingle();
  if (!owner) return { partnerId: null, error: "Nie ma takiego użytkownika." };
  // The account's own acceptance, so companies too: the car is listed under
  // the Regulamin in force, and the owner will make the statement under it.
  if (!hasAcceptedCurrentTerms(owner.terms_version)) {
    return {
      partnerId: null,
      error: `Właściciel musi najpierw zaakceptować regulamin (wersja z ${CURRENT_TERMS_LABEL}). Poproś o zalogowanie się do GoMambo — regulamin pokażemy od razu po zalogowaniu. Potem dodasz auto.`,
    };
  }

  const partner = await getPartnerContext(admin, ownerId);
  if (partner) {
    // TODO(P2B): require the company's acceptance of the P2B terms once they exist — not a gate yet.
    if (!partnerCanList(partner.status)) {
      return {
        partnerId: null,
        error: `Wypożyczalnia „${partner.tradeName}” nie jest aktywna — zweryfikuj ją najpierw w zakładce Wypożyczalnie.`,
      };
    }
    return { partnerId: partner.partnerId, error: null };
  }

  const { status } = await getVerificationStatus(admin, ownerId);
  if (status !== "approved") {
    return {
      partnerId: null,
      error:
        "Ten użytkownik nie ma zatwierdzonej weryfikacji tożsamości. Auto osoby prywatnej można dodać dopiero po niej — a firma musi najpierw założyć wypożyczalnię w panelu „Firma”.",
    };
  }
  return { partnerId: null, error: null };
}

export async function adminCreateCarDraft(
  ownerId: string,
  _prevState: CarFormState,
  formData: FormData
): Promise<CarDraftResult> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const admin = createAdminClient();

  const gate = await listingGate(admin, ownerId);
  if (gate.error) return { error: gate.error };

  const parsed = parseCarListingForm(formData);
  if (!parsed.ok) return { error: parsed.error };
  // The statement is not the admin's to make — the owner confirms it in
  // their panel; a posted rental_right field is ignored.
  const docs = parseCarDocumentsForm(formData, { rentalRightAlreadyConfirmed: true });
  if (!docs.ok) return { error: docs.error };

  // Service role: cars_insert_own only lets a session insert its OWN car.
  // Still a draft — it becomes approved in adminAttachCarImages, once it has
  // photos and a policy, so a failed upload never leaves an empty listing live.
  const { data: car, error: carError } = await admin
    .from("cars")
    .insert({
      owner_id: ownerId,
      ...(gate.partnerId ? { partner_id: gate.partnerId, instant_book: false } : {}),
      ...parsed.fields,
      status: "pending",
    })
    .select("id")
    .single();
  if (carError || !car) {
    return { error: carError?.message ?? "Nie udało się zapisać auta." };
  }

  const { error: privateError } = await admin
    .from("car_private")
    .upsert({
      car_id: car.id,
      registration_number: parsed.registrationNumber,
      ...docs.documents,
    });
  if (privateError) {
    await admin.from("cars").delete().eq("id", car.id);
    return { error: `Nie udało się zapisać numeru rejestracyjnego (${privateError.message}).` };
  }

  return { error: null, carId: car.id };
}

/** Undo a draft whose uploads failed. Only ever an unpublished one. */
export async function adminDeleteCarDraft(carId: string): Promise<void> {
  const guard = await checkAdmin();
  if (!guard.ok) return;
  await createAdminClient().from("cars").delete().eq("id", carId).eq("status", "pending");
}

export async function adminAttachCarImages(
  ownerId: string,
  carId: string,
  images: { path: string; position: number }[],
  insuranceDocumentPath: string
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const adminId = guard.user.id;
  const admin = createAdminClient();

  if (images.length === 0) return { error: "Dodaj przynajmniej jedno zdjęcie auta." };
  if (images.length > 8) return { error: "Maksymalnie 8 zdjęć." };
  if (!insuranceDocumentPath) return { error: "Dodaj polisę OC." };

  const { data: car } = await admin
    .from("cars")
    .select("owner_id, status, brand, model")
    .eq("id", carId)
    .maybeSingle();
  if (!car || car.owner_id !== ownerId || car.status !== "pending") {
    return { error: "Nie znaleziono szkicu tego auta." };
  }

  // Only files this admin just uploaded for THIS car may be moved — the
  // paths come from the browser, and the service role could otherwise be
  // pointed at anyone's photos.
  const fromPrefix = `${adminId}/${carId}/`;
  const allPaths = [...images.map((i) => i.path), insuranceDocumentPath];
  if (allPaths.some((p) => !p.startsWith(fromPrefix) || p.includes("..") || p.slice(fromPrefix.length).includes("/"))) {
    return { error: "Nieprawidłowa ścieżka pliku. Odśwież stronę i spróbuj ponownie." };
  }
  const moveTarget = (path: string) => `${ownerId}/${carId}/${path.slice(fromPrefix.length)}`;

  const moved: { bucket: string; path: string }[] = [];
  const moveAll = async (bucket: string, paths: string[]): Promise<string | null> => {
    for (const path of paths) {
      const to = moveTarget(path);
      if (to === path) continue; // the admin adding a car on their own account
      const { error } = await admin.storage.from(bucket).move(path, to);
      if (error) return error.message;
      moved.push({ bucket, path: to });
    }
    return null;
  };

  const moveError =
    (await moveAll("car-images", images.map((i) => i.path))) ??
    (await moveAll("car-insurance", [insuranceDocumentPath]));

  const rollback = async (message: string) => {
    for (const bucket of ["car-images", "car-insurance"]) {
      const paths = moved.filter((m) => m.bucket === bucket).map((m) => m.path);
      if (paths.length > 0) await admin.storage.from(bucket).remove(paths);
    }
    await admin.storage.from("car-images").remove(images.map((i) => i.path));
    await admin.storage.from("car-insurance").remove([insuranceDocumentPath]);
    await admin.from("cars").delete().eq("id", carId).eq("status", "pending");
    return { error: message };
  };

  if (moveError) return rollback(`Nie udało się przenieść plików (${moveError}). Dodaj auto jeszcze raz.`);

  const { error: imagesError } = await admin.from("car_images").insert(
    images.map(({ path, position }) => ({
      car_id: carId,
      storage_path: moveTarget(path),
      position,
    }))
  );
  if (imagesError) return rollback(`Nie udało się zapisać zdjęć (${imagesError.message}).`);

  const { error: insuranceError } = await admin
    .from("car_private")
    .upsert({ car_id: carId, insurance_document_path: moveTarget(insuranceDocumentPath) });
  if (insuranceError) return rollback(`Nie udało się zapisać polisy (${insuranceError.message}).`);

  // Read back: the database never publishes this car itself. Without the
  // owner's statement (N3, 0054) it comes back 'paused' with
  // RENTAL_RIGHT_PENDING_REASON — the expected answer — and a company that is
  // not active (0042) pauses it with its own marker instead.
  const { data: published, error: approveError } = await admin
    .from("cars")
    .update({ status: "approved", rejection_reason: null })
    .eq("id", carId)
    .select("status, rejection_reason")
    .single();
  let status = published?.status ?? null;
  let reason = published?.rejection_reason ?? null;
  if (approveError) {
    // A failed response is not proof the update failed — the write may have
    // landed and only the answer been lost. Ask again before deciding, or a
    // retry by the admin would list the same car twice.
    const { data: recheck } = await admin
      .from("cars")
      .select("status, rejection_reason")
      .eq("id", carId)
      .maybeSingle();
    status = recheck?.status ?? null;
    reason = recheck?.rejection_reason ?? null;
    if (status === "pending") {
      return rollback(`Nie udało się zatwierdzić auta (${approveError.message}). Nic nie zostało zapisane — dodaj je jeszcze raz.`);
    }
    if (status === null) {
      return {
        error: `Nie udało się potwierdzić zapisu auta (${approveError.message}). Zanim dodasz je ponownie, sprawdź listę aut właściciela.`,
      };
    }
  }
  const awaitingOwner = status === "paused" && reason === RENTAL_RIGHT_PENDING_REASON;
  if (status !== "approved" && !awaitingOwner) {
    return {
      error:
        "Auto zapisane, ale wypożyczalnia nie jest aktywna, więc zostało wstrzymane. Wróci do katalogu po aktywacji firmy.",
    };
  }

  if (awaitingOwner) {
    // One e-mail per series: none while an earlier notice from this tool is
    // still unread (the next cars show up in the same box in the panel). The
    // count of cars waiting for the statement could not tell: a car gets the
    // same marker from the owner's "Wznów" or a fleet restore, and the series
    // then never got its e-mail. A failed read sends it anyway — one mail too
    // many beats an owner who never hears about the car.
    const { count: unreadNotices, error: noticeError } = await admin
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", ownerId)
      .eq("type", "car_documents")
      .like("body", `${ADMIN_ADDED_CAR_NOTICE_PREFIX}%`)
      .is("read_at", null)
      .is("deleted_at", null);
    if (noticeError) console.error("[admin-add-car] could not check earlier notices", noticeError);
    if (noticeError || (unreadNotices ?? 0) === 0) {
      const carLabel = `${car.brand} ${car.model}`;
      await notifyUser({
        userId: ownerId,
        type: "car_documents",
        link: "/dashboard",
        subject: "GoMambo przygotowało ogłoszenie Twojego auta — potwierdź je w panelu",
        body: `${ADMIN_ADDED_CAR_NOTICE_PREFIX} ${carLabel}. Sprawdź dane i potwierdź oświadczenie o prawie do wynajmu w panelu „Moje auta” — wtedy auto trafi do katalogu.`,
        emailHtml: `
          <p>Na Twoją prośbę dodaliśmy do Twojego konta w GoMambo auto <strong>${escapeHtml(carLabel)}</strong>.</p>
          <p>Zanim pojawi się w katalogu, potrzebujemy Twojego oświadczenia, że możesz wynajmować to auto — jest Twoje albo masz zgodę właściciela lub leasingodawcy na odpłatny wynajem. Tego oświadczenia nie możemy złożyć za Ciebie.</p>
          <p>Zaloguj się, sprawdź zdjęcia i dane auta, a potem kliknij „Potwierdź oświadczenie i opublikuj”. Jeśli dodamy kolejne auta, znajdziesz je w tym samym miejscu.</p>
          <p><a href="${SITE_URL}/dashboard">Przejdź do panelu →</a></p>
        `,
      });
    }
  }

  revalidatePath("/admin/cars");
  revalidatePath("/admin");
  revalidatePath(`/admin/users/${ownerId}`);
  redirect(`/admin/cars/new?owner=${ownerId}&added=${carId}`);
}
