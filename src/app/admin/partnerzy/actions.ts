"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/admin-guard";
import { notifyUser } from "@/lib/notify-user";
import { escapeHtml } from "@/lib/html";
import { SITE_URL } from "@/lib/site";
import type { Database, NotificationType, PartnerStatus } from "@/types/database";
import { PARTNER_STATUS_LABELS, partnersByNip, nipDuplicatesOf } from "@/lib/partner";
import {
  ACTIVATION_NEEDS_VERIFIED_EXTRACT,
  duplicateNipMessage,
  hasVerifiedRegistrationExtract,
} from "@/lib/partner-verification";
import {
  defaultGround,
  groundAllowed,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
  type ModerationDecisionKind,
  type ModerationGround,
} from "@/lib/moderation-statement";
import { recordModerationDecision } from "@/lib/moderation-log";

type Decision = Extract<PartnerStatus, "active" | "suspended" | "terminated" | "pending" | "draft">;

/**
 * What the company's members are told, per decision. Each has its own
 * notification type (0053) — they used to be filed as "Auto zatwierdzone" /
 * "Auto odrzucone". If 0053 is not applied yet, notifyUser stores the in-app
 * row under the legacy car_approved / car_rejected type instead (labelled by
 * its /dashboard/firma link), and the e-mail goes out either way.
 */
function decisionMessage(
  status: Decision,
  tradeName: string,
  reason: string,
  // The statement of reasons (DSA art. 17) for a decision that restricts the
  // company, with its one-line form for the in-app entry; null / "" otherwise.
  statementHtml: string | null,
  bodySuffix: string
): { type: NotificationType; subject: string; body: string; emailHtml: string } {
  const name = escapeHtml(tradeName);
  if (status === "active") {
    return {
      type: "partner_approved",
      subject: `Wypożyczalnia ${tradeName} zweryfikowana`,
      body: "Możecie dodawać auta do GoMambo. Każde ogłoszenie przechodzi jeszcze krótką moderację.",
      emailHtml: `
            <p>Zweryfikowaliśmy ${name} — możecie dodawać auta.</p>
            <p>Każde ogłoszenie przechodzi jeszcze krótką moderację, zanim trafi do katalogu.
            Rezerwacje w Waszych autach wymagają Waszego potwierdzenia — klient nie rezerwuje
            automatycznie.</p>
            <p><a href="${SITE_URL}/dashboard/cars/new">Dodaj pierwsze auto →</a></p>
          `,
    };
  }
  if (status === "draft") {
    // A correction, not a verdict: the company fixes the data or adds the
    // document, and the verification carries on. Worded so, because the only
    // option with a reason field used to be "Zakończ współpracę".
    return {
      type: "partner_changes_requested",
      subject: `Wypożyczalnia ${tradeName} — prosimy o uzupełnienie`,
      body: `Zanim zweryfikujemy wypożyczalnię, prosimy o poprawki: ${withPeriod(
        reason
      )} Uzupełnijcie je w panelu firmy — wtedy sprawdzimy firmę ponownie.${bodySuffix}`,
      emailHtml: `
            <p>Sprawdzamy ${name} i zanim zweryfikujemy firmę, prosimy o poprawki.</p>
            ${statementHtml ?? `<p><strong>${escapeHtml(reason)}</strong></p>`}
            <p>Uzupełnijcie dane albo dodajcie dokument w panelu firmy — wtedy sprawdzimy firmę ponownie.</p>
            <p><a href="${SITE_URL}/dashboard/firma">Przejdź do panelu firmy →</a></p>
          `,
    };
  }
  return {
    type: "partner_status_changed",
    subject: `Wypożyczalnia ${tradeName} — wymagane działanie`,
    body: `Status współpracy: ${PARTNER_STATUS_LABELS[status]}. ${withPeriod(reason)}${bodySuffix}`,
    emailHtml: `
            <p>Status współpracy z ${name}: <strong>${escapeHtml(PARTNER_STATUS_LABELS[status])}</strong>.</p>
            ${statementHtml ?? `<p>${escapeHtml(reason)}</p>`}
            <p><a href="${SITE_URL}/dashboard/firma">Przejdź do panelu firmy →</a></p>
          `,
  };
}

/**
 * Which decisions restrict the company and so carry a statement of reasons
 * (DSA art. 17) and an entry in the register. Going back to review counts only
 * from 'active' — it takes a live company's fleet off sale; from 'draft',
 * 'suspended' or 'terminated' it only reopens the review. Activation is not a
 * restriction.
 */
function moderationKind(next: Decision, previous: PartnerStatus): ModerationDecisionKind | null {
  if (next === "draft") return "partner_changes_requested";
  if (next === "suspended") return "partner_suspended";
  if (next === "terminated") return "partner_terminated";
  if (next === "pending" && previous === "active") return "partner_back_to_review";
  return null;
}

/**
 * Why this company may not be activated yet, or null (OWN-7). Checked before
 * the database refuses the same activation (enforce_partner_column_rules,
 * 0054), so the admin gets the reason in words — and the duplicate-NIP
 * warning, which the database does not make. Fails closed. Deliberately NOT
 * required: an identity check of the person who filed the company — companies
 * do not go through the selfie/licence path; the company verification is
 * their gate.
 */
async function activationGateError(
  admin: SupabaseClient<Database>,
  partnerId: string,
  acceptDuplicateNip: boolean
): Promise<string | null> {
  const [{ data: documents, error: documentsError }, { data: registration, error: registrationError }] =
    await Promise.all([
      admin.from("partner_documents").select("kind, verified_at").eq("partner_id", partnerId),
      admin.from("partner_private").select("nip").eq("partner_id", partnerId).maybeSingle(),
    ]);
  if (documentsError || registrationError) {
    console.error("[partner] activation gate read failed", documentsError ?? registrationError);
    return "Nie udało się sprawdzić dokumentów firmy. Spróbuj ponownie za chwilę.";
  }
  if (!hasVerifiedRegistrationExtract(documents ?? [])) return ACTIVATION_NEEDS_VERIFIED_EXTRACT;
  if (!registration?.nip) {
    return "Firma nie ma zapisanego NIP. Poproś o poprawki — bez NIP nie da się jej zweryfikować.";
  }
  if (acceptDuplicateNip) return null;
  const holders = await partnersByNip(admin, [registration.nip]);
  if (!holders) {
    return "Nie udało się sprawdzić, czy NIP nie powtarza się w GoMambo. Spróbuj ponownie za chwilę.";
  }
  const duplicates = nipDuplicatesOf(holders, registration.nip, partnerId);
  return duplicates ? duplicateNipMessage(duplicates) : null;
}

/**
 * GoMambo's decision on a company. Activating it is what lets the Partner
 * list cars at all — the status is pinned against the Partner's own writes
 * by enforce_partner_column_rules, so this is the only way in.
 *
 * Order: the admin guard; the company's current status (what the decision
 * means depends on it); for an activation, the document and NIP gate; for a
 * restricting decision, its ground; then the write, the members' notices and
 * the register entry.
 */
export async function decidePartner(
  partnerId: string,
  status: Decision,
  reason: string,
  options: { ground?: string; acceptDuplicateNip?: boolean } = {}
): Promise<{ error: string | null }> {
  const { admin, userId } = await requireAdmin("/admin/partnerzy");
  const trimmed = reason.trim();

  if (status !== "active" && !trimmed) {
    return { error: "Napisz powód — wypożyczalnia musi wiedzieć, co poprawić." };
  }

  const { data: previous, error: previousError } = await admin
    .from("partners")
    .select("status")
    .eq("id", partnerId)
    .maybeSingle();
  if (previousError) {
    console.error("[partner] could not read the company before a decision", previousError);
    return { error: "Nie udało się zapisać decyzji. Spróbuj ponownie za chwilę." };
  }
  if (!previous) return { error: "Tej wypożyczalni już nie ma — odśwież stronę." };

  if (status === "active") {
    const gateError = await activationGateError(admin, partnerId, options.acceptDuplicateNip === true);
    if (gateError) {
      // Re-render the card: a duplicate that appeared after the page loaded brings its checkbox with it.
      revalidatePath("/admin/partnerzy");
      return { error: gateError };
    }
  }

  let statement: { kind: ModerationDecisionKind; ground: ModerationGround } | null = null;
  const kind = moderationKind(status, previous.status);
  if (kind) {
    const ground = options.ground ?? defaultGround(kind);
    if (!groundAllowed(kind, ground)) return { error: "Wybierz podstawę decyzji." };
    statement = { kind, ground };
  }

  // Guarded on the status read above: the statement sent below describes the
  // change from that status, so a decision made meanwhile in another tab must
  // not be overwritten under the wrong description.
  const { data: partner, error } = await admin
    .from("partners")
    .update({ status, rejection_reason: status === "active" ? null : trimmed })
    .eq("id", partnerId)
    .eq("status", previous.status)
    .select("trade_name")
    .maybeSingle();

  if (error) {
    console.error("[partner] could not save the decision", { partnerId, status, code: error.code, message: error.message });
    // The database's own refusal of an activation without a checked extract
    // (enforce_partner_column_rules, 0054) — e.g. the company changed its NIP
    // between the check above and this write, which clears the mark.
    if (status === "active" && error.code === "23514") {
      revalidatePath("/admin/partnerzy");
      return { error: ACTIVATION_NEEDS_VERIFIED_EXTRACT };
    }
    return { error: "Nie udało się zapisać decyzji. Spróbuj ponownie za chwilę." };
  }
  if (!partner) {
    revalidatePath("/admin/partnerzy");
    return { error: "Status wypożyczalni zmienił się w międzyczasie — odśwież stronę." };
  }

  // Pausing and restoring this partner's fleet is done by the
  // sync_partner_fleet_status trigger (0042), in the same transaction as the
  // status change above. Doing it here as a second statement meant a
  // suspension could half-apply and still report success.

  const { data: members } = await admin
    .from("partner_members")
    .select("profile_id")
    .eq("partner_id", partnerId);

  const statementHtml = statement
    ? moderationStatementHtml({
        kind: statement.kind,
        facts: trimmed,
        ground: statement.ground,
        automation: { kind: "human" },
      })
    : null;
  const message = decisionMessage(
    status,
    partner.trade_name,
    trimmed,
    statementHtml,
    statement ? moderationBodySuffix(statement.ground) : ""
  );
  for (const member of members ?? []) {
    await notifyUser({
      userId: member.profile_id,
      ...message,
      link: "/dashboard/firma",
      // Until 0053 is applied the partner_* types are refused by the CHECK;
      // the notifications page labels these legacy types by their
      // /dashboard/firma link as company decisions.
      fallbackType: message.type === "partner_approved" ? "car_approved" : "car_rejected",
      // The statement of reasons has to reach the company even with e-mail
      // notifications turned off.
      alwaysEmail: statement !== null,
    });
  }

  if (statement) {
    await recordModerationDecision({
      kind: statement.kind,
      targetId: partnerId,
      targetLabel: `Wypożyczalnia ${partner.trade_name}`,
      affectedUserId: null,
      ground: statement.ground,
      facts: trimmed,
      automation: "human",
      decidedBy: userId,
    });
  }

  revalidatePath("/admin/partnerzy");
  return { error: null };
}

export async function verifyPartnerDocument(documentId: string): Promise<{ error: string | null }> {
  const { admin, userId } = await requireAdmin("/admin/partnerzy");

  const { error } = await admin
    .from("partner_documents")
    .update({ verified_at: new Date().toISOString(), verified_by: userId })
    .eq("id", documentId)
    .is("verified_at", null);

  if (error) return { error: `Nie udało się oznaczyć dokumentu: ${error.message}` };

  revalidatePath("/admin/partnerzy");
  return { error: null };
}
