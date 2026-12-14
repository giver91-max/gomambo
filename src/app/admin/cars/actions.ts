"use server";

import { revalidatePath } from "next/cache";
import { checkAdmin } from "@/lib/admin-guard";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import { isMaintenanceMode } from "@/lib/maintenance";
import { carDocumentsExpired, DOCUMENTS_EXPIRED_REASON } from "@/lib/car-form";
import { getVerificationStatus } from "@/lib/verification-gate";
import { PARTNER_STATUS_LABELS } from "@/lib/partner";
import { hasAcceptedCurrentTerms } from "@/lib/terms";
import { IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON, isIdentityWithdrawalPause } from "@/lib/identity-withdrawal";
import {
  groundAllowed,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
  type ModerationGround,
} from "@/lib/moderation-statement";
import { existingContentReportId, recordModerationDecision } from "@/lib/moderation-log";
import type { PartnerStatus } from "@/types/database";
import {
  missingForApproval,
  PARTNER_INACTIVE_REASON,
  RENTAL_RIGHT_PENDING_REASON,
  revertIsTakedown,
} from "./approval-gate";

// Every action here returns the problem instead of throwing it: in production
// Next replaces a thrown server-action message with a generic English one,
// and the admin would never learn WHY the car did not go live. Each one checks
// the admin itself first (see admin-guard.ts): an expired session is reported
// as such rather than reading as "the car is gone".

export async function approveCar(carId: string): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const supabase = guard.supabase;

  const { data: current } = await supabase
    .from("cars")
    .select(
      "owner_id, partner_id, status, owner:profiles(terms_version), car_private(registration_number, insurance_document_path, insurance_valid_until, inspection_valid_until, rental_right_confirmed_at), partners(status)"
    )
    .eq("id", carId)
    .maybeSingle();
  if (!current) return { error: "Nie ma takiego auta — mogło zostać usunięte. Odśwież stronę." };
  // Only a car waiting for review: a double click would otherwise mail the
  // owner "approved" twice, and a paused car goes back through "Cofnij do
  // oczekujących" first.
  if (current.status !== "pending") {
    return { error: "To auto nie czeka już na zatwierdzenie — odśwież stronę." };
  }

  // A car whose OC or inspection has run out cannot be published (0051) — the
  // typical case is a paused car whose owner uploaded a new policy but kept
  // the old date. Tell the owner what is missing rather than letting the
  // approval bounce silently.
  if (await carDocumentsExpired(supabase, carId)) {
    const { data: expiredCar } = await supabase
      .from("cars")
      .select("owner_id, brand, model")
      .eq("id", carId)
      .single();
    // Claimed like the daily reminders, so clicking "Zatwierdź" again does
    // not mail the owner again the same day.
    const today = new Date().toISOString().slice(0, 10);
    const { data: claimed } = await supabase
      .from("car_private")
      .update({ documents_reminded_on: today })
      .eq("car_id", carId)
      .or(`documents_reminded_on.is.null,documents_reminded_on.neq.${today}`)
      .select("car_id");
    if (expiredCar && claimed?.length) {
      const label = `${expiredCar.brand} ${expiredCar.model}`;
      await notifyUser({
        userId: expiredCar.owner_id,
        type: "car_documents",
        subject: `Podaj aktualną datę ważności dokumentów: ${label}`,
        body: `Nie możemy zatwierdzić auta ${label}: zapisana data ważności polisy OC albo badania technicznego już minęła. Wpisz aktualną datę w edycji auta.`,
        emailHtml: `
          <p>Nie możemy zatwierdzić auta <strong>${escapeHtml(label)}</strong>: zapisana data ważności polisy OC albo badania technicznego już minęła.</p>
          <p>Wpisz w edycji auta aktualną datę (i dodaj nowy dokument, jeśli jeszcze go nie ma) — wtedy sprawdzimy auto jeszcze raz.</p>
          <p><a href="https://www.gomambo.pl/dashboard/cars/${carId}/edit">Przejdź do edycji auta →</a></p>
        `,
        link: `/dashboard/cars/${carId}/edit`,
      });
    }
    return {
      error:
        "Data ważności OC lub przeglądu tego auta już minęła — poprosiliśmy właściciela o aktualną. Zatwierdzisz auto, gdy ją poda.",
    };
  }

  // Everything a new car is asked for today, and a verified owner or company
  // (see approval-gate.ts). The card greys the button out; this is the rule.
  const priv = (Array.isArray(current.car_private) ? current.car_private[0] : current.car_private) as
    | {
        registration_number: string | null;
        insurance_document_path: string | null;
        insurance_valid_until: string | null;
        inspection_valid_until: string | null;
        rental_right_confirmed_at: string | null;
      }
    | null
    | undefined;
  const partner = current.partners as unknown as { status: PartnerStatus } | null;
  // The owner's account, read with the admin's session (profiles_select
  // admits the admin): the listing is published under the Regulamin in force.
  const ownerProfile = current.owner as unknown as { terms_version: string | null } | null;
  const missing = missingForApproval({
    registrationNumber: priv?.registration_number ?? null,
    insuranceDocumentPath: priv?.insurance_document_path ?? null,
    insuranceValidUntil: priv?.insurance_valid_until ?? null,
    inspectionValidUntil: priv?.inspection_valid_until ?? null,
    rentalRightConfirmedAt: priv?.rental_right_confirmed_at ?? null,
    partner:
      current.partner_id && partner
        ? { status: partner.status, statusLabel: PARTNER_STATUS_LABELS[partner.status] }
        : null,
    ownerVerification: current.partner_id
      ? null
      : (await getVerificationStatus(supabase, current.owner_id)).status,
    ownerAcceptedCurrentTerms: hasAcceptedCurrentTerms(ownerProfile?.terms_version),
  });
  if (missing.length > 0) {
    return {
      error: `Nie można jeszcze zatwierdzić — brakuje: ${missing.join(", ")}. Zatwierdzisz auto, gdy wszystko będzie uzupełnione.`,
    };
  }

  const { data: car, error } = await supabase
    .from("cars")
    .update({ status: "approved", rejection_reason: null })
    .eq("id", carId)
    .eq("status", "pending")
    // status is read BACK on purpose: the catalogue invariant in 0042 can
    // silently force this row to 'paused' when the car belongs to a company
    // that is not active. That is not an error, so without this the owner
    // would be emailed "your car is live" about a car nobody can see.
    .select("owner_id, brand, model, year, status, rejection_reason")
    .maybeSingle();

  if (error) return { error: `Nie udało się zatwierdzić auta: ${error.message}` };
  if (!car) return { error: "To auto nie czeka już na zatwierdzenie — odśwież stronę." };

  // The database marked the car instead of publishing it. Each marker means
  // something different — normally none is reachable, since the gate above
  // asks for the same things, but the gate reads a moment earlier.
  if (car.status !== "approved") {
    return { error: approvalHeldMessage(car.rejection_reason) };
  }

  // While the catalogue is closed, "visible to renters" would be false — and
  // it was the source of "is this working?" from owners who sent the link to
  // friends and got "coming soon". The car does go live by itself on launch.
  const catalogueOpen = !(await isMaintenanceMode());
  const carLabel = `${car.brand} ${car.model} (${car.year})`;
  await notifyUser({
    userId: car.owner_id,
    type: "car_approved",
    subject: `Twoje auto zostało zatwierdzone: ${car.brand} ${car.model}`,
    body: catalogueOpen
      ? `Twoje ogłoszenie ${carLabel} zostało zatwierdzone i jest teraz widoczne dla najemców.`
      : `Twoje ogłoszenie ${carLabel} zostało zatwierdzone. Katalog dla najemców otworzymy wkrótce — auto pojawi się w nim automatycznie. Ustaw już teraz dni dostępności.`,
    emailHtml: catalogueOpen
      ? `
      <p>Dobra wiadomość — Twoje ogłoszenie zostało zatwierdzone i jest teraz widoczne na GoMambo.</p>
      <ul>
        <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
      </ul>
      <p><a href="https://www.gomambo.pl/dashboard">Przejdź do panelu →</a></p>
    `
      : `
      <p>Dobra wiadomość — Twoje ogłoszenie zostało zatwierdzone.</p>
      <ul>
        <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
      </ul>
      <p>Zbieramy teraz auta przed startem, więc katalog dla najemców jest jeszcze zamknięty. Twoje auto pojawi się w nim automatycznie w dniu startu — damy Ci znać mailem.</p>
      <p>Już teraz ustaw w panelu dni, w które auto jest dostępne — wtedy pierwsze rezerwacje mogą przyjść od razu.</p>
      <p><a href="https://www.gomambo.pl/dashboard">Przejdź do panelu →</a></p>
    `,
  });

  revalidatePath("/admin/cars");
  revalidatePath("/admin");
  revalidatePath("/dashboard");
  return { error: null };
}

/** What approveCar tells the admin when the database kept the car out of the catalogue. */
function approvalHeldMessage(reason: string | null): string {
  if (reason === DOCUMENTS_EXPIRED_REASON) {
    return "Polisa OC lub badanie techniczne tego auta wygasło — auto zostało wstrzymane. Zatwierdzisz je, gdy właściciel doda aktualny dokument.";
  }
  if (reason === RENTAL_RIGHT_PENDING_REASON) {
    return "Auto czeka na oświadczenie właściciela o prawie do wynajmu — trafi do katalogu, gdy właściciel potwierdzi je w swoim panelu.";
  }
  // The same conditions as the markers: a restored car without the
  // rental-right statement is paused again, and one the owner had paused
  // stays paused.
  if (reason === IDENTITY_WITHDRAWN_OWNER_PAUSED_REASON) {
    return "Po wycofaniu zgody biometrycznej właściciel musi ponownie zweryfikować tożsamość — auto zostało wstrzymane, a po zatwierdzeniu tej weryfikacji właściciel będzie mógł je wznowić.";
  }
  if (isIdentityWithdrawalPause(reason)) {
    return "Po wycofaniu zgody biometrycznej właściciel musi ponownie zweryfikować tożsamość — auto zostało wstrzymane i wróci do katalogu po zatwierdzeniu tej weryfikacji, jeśli ma oświadczenie o prawie do wynajmu.";
  }
  if (reason === PARTNER_INACTIVE_REASON) {
    return "Auto należy do wypożyczalni, która nie jest aktywna — zweryfikuj najpierw firmę w zakładce Wypożyczalnie. Ogłoszenie wróci do katalogu automatycznie.";
  }
  return reason
    ? `Baza danych wstrzymała auto zamiast je opublikować: ${reason}`
    : "Baza danych wstrzymała auto zamiast je opublikować. Odśwież stronę i sprawdź jego dane.";
}

/**
 * Rejecting a car in review. The owner gets the statement of reasons (DSA
 * art. 17) — the facts, the ground and how to appeal — even with e-mail
 * notifications turned off, and the decision goes to the register.
 */
export async function rejectCar(
  carId: string,
  reason: string,
  ground: string = "listing_rules",
  contentReportId: string | null = null
): Promise<{ error: string | null }> {
  // The owner has to know what to fix; "Brak podanego powodu." used to be
  // mailed when the field was left empty.
  const rejectionReason = reason.trim();
  if (!rejectionReason) {
    return { error: "Napisz powód — właściciel musi wiedzieć, co poprawić." };
  }
  if (!groundAllowed("car_rejected", ground)) {
    return { error: "Wybierz podstawę decyzji." };
  }

  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const supabase = guard.supabase;
  const { data: car, error } = await supabase
    .from("cars")
    .update({ status: "rejected", rejection_reason: rejectionReason })
    .eq("id", carId)
    // Only from review: a double click must not mail the owner twice.
    .eq("status", "pending")
    .select("owner_id, brand, model, year")
    .maybeSingle();

  if (error) return { error: `Nie udało się odrzucić auta: ${error.message}` };
  if (!car) return { error: "To auto nie czeka już na decyzję — odśwież stronę." };

  const reportId = await existingContentReportId(contentReportId);
  const carLabel = `${car.brand} ${car.model} (${car.year})`;
  await notifyUser({
    userId: car.owner_id,
    type: "car_rejected",
    alwaysEmail: true,
    subject: `Twoje auto wymaga poprawek: ${car.brand} ${car.model}`,
    body: `Twoje ogłoszenie ${carLabel} zostało odrzucone. Powód: ${withPeriod(rejectionReason)}${moderationBodySuffix(ground)}`,
    emailHtml: `
      <p>Twoje ogłoszenie na GoMambo nie zostało zatwierdzone.</p>
      <ul>
        <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
      </ul>
      ${moderationStatementHtml({
        kind: "car_rejected",
        facts: rejectionReason,
        ground,
        automation: { kind: "human" },
        afterNotice: !!reportId,
      })}
      <p>Popraw ogłoszenie w panelu i kliknij „Wyślij do ponownej weryfikacji”.</p>
      <p><a href="${SITE_URL}/dashboard">Przejdź do panelu →</a></p>
    `,
  });
  await recordModerationDecision({
    kind: "car_rejected",
    targetId: carId,
    targetLabel: carLabel,
    affectedUserId: car.owner_id,
    ground,
    facts: rejectionReason,
    automation: "human",
    contentReportId: reportId,
    decidedBy: guard.user.id,
  });

  revalidatePath("/admin/cars");
  revalidatePath("/admin");
  revalidatePath("/admin/naruszenia");
  revalidatePath("/dashboard");
  return { error: null };
}

/**
 * Back to the review queue. From the catalogue (approved), or from a pause
 * the owner could lift, this takes a published listing down — a moderation
 * decision (DSA art. 17): a reason and a ground are required, the owner gets
 * the statement of reasons and the reason stays on the car (the database
 * keeps an admin's explicit reason on the way into review, 0054). A rejected
 * car, or one the database paused (any "Wstrzymane: …" marker), was not in
 * the catalogue: it just goes back to review with no reason and no mail
 * (revertIsTakedown). The admin's session moves it; enforce_car_update_rules
 * lets an admin send any car to 'pending' and keeps a null reason null.
 */
export async function revertCarToPending(
  carId: string,
  reason: string = "",
  ground: string = "listing_rules",
  contentReportId: string | null = null
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const supabase = guard.supabase;

  const { data: current } = await supabase
    .from("cars")
    .select("status, rejection_reason, owner_id, brand, model, year")
    .eq("id", carId)
    .maybeSingle();
  if (!current) return { error: "Nie ma takiego auta — mogło zostać usunięte. Odśwież stronę." };
  if (current.status === "pending") return { error: "To auto już czeka na weryfikację." };

  const takedown = revertIsTakedown(current);
  const takedownReason = reason.trim();
  let takedownGround: ModerationGround | null = null;
  if (takedown) {
    if (!takedownReason) {
      return { error: "Napisz powód — właściciel dostanie go w e-mailu razem z podstawą decyzji." };
    }
    if (!groundAllowed("car_unpublished", ground)) {
      return { error: "Wybierz podstawę decyzji." };
    }
    takedownGround = ground;
  }

  const { data: moved, error } = await supabase
    .from("cars")
    .update({ status: "pending", rejection_reason: takedown ? takedownReason : null })
    .eq("id", carId)
    // The status the decision was made on: a car that changed meanwhile
    // (the owner paused it, the cron did) is not taken down blind.
    .eq("status", current.status)
    .select("id")
    .maybeSingle();

  if (error) return { error: `Nie udało się cofnąć auta do oczekujących: ${error.message}` };
  if (!moved) return { error: "Status auta zmienił się w międzyczasie — odśwież stronę." };

  if (takedownGround) {
    const reportId = await existingContentReportId(contentReportId);
    const carLabel = `${current.brand} ${current.model} (${current.year})`;
    await notifyUser({
      userId: current.owner_id,
      type: "car_unpublished",
      fallbackType: "car_rejected",
      alwaysEmail: true,
      subject: `Ogłoszenie zdjęte z katalogu: ${current.brand} ${current.model}`,
      body: `Zdjęliśmy z katalogu ogłoszenie ${carLabel} do ponownej weryfikacji. Powód: ${withPeriod(takedownReason)}${moderationBodySuffix(takedownGround)}`,
      emailHtml: `
        <p>Zdjęliśmy Twoje ogłoszenie z katalogu GoMambo do ponownej weryfikacji.</p>
        <ul>
          <li><strong>Auto:</strong> ${escapeHtml(carLabel)}</li>
        </ul>
        ${moderationStatementHtml({
          kind: "car_unpublished",
          facts: takedownReason,
          ground: takedownGround,
          automation: { kind: "human" },
          afterNotice: !!reportId,
        })}
        <p>Jeśli możesz usunąć problem, popraw ogłoszenie w panelu — po zmianach sprawdzimy je ponownie.</p>
        <p><a href="${SITE_URL}/dashboard/cars/${carId}/edit">Przejdź do edycji auta →</a></p>
      `,
      link: `/dashboard/cars/${carId}/edit`,
    });
    await recordModerationDecision({
      kind: "car_unpublished",
      targetId: carId,
      targetLabel: carLabel,
      affectedUserId: current.owner_id,
      ground: takedownGround,
      facts: takedownReason,
      automation: "human",
      contentReportId: reportId,
      decidedBy: guard.user.id,
    });
  }

  revalidatePath("/admin/cars");
  revalidatePath("/admin");
  revalidatePath("/admin/naruszenia");
  revalidatePath("/dashboard");
  revalidatePath(`/auta/${carId}`);
  return { error: null };
}
