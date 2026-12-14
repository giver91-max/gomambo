"use server";

import { revalidatePath } from "next/cache";
import { checkAdmin } from "@/lib/admin-guard";
import { notifyUser } from "@/lib/notify-user";
import { SITE_URL } from "@/lib/site";
import { VERIFICATION_PATH } from "@/lib/links";
import {
  groundAllowed,
  moderationBodySuffix,
  moderationStatementHtml,
  withPeriod,
  type ModerationAutomation,
} from "@/lib/moderation-statement";
import { recordModerationDecision } from "@/lib/moderation-log";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendHeldPickupInstructions } from "@/lib/pickup-instructions";

// Both return the problem instead of throwing it: in production Next replaces
// a thrown server-action message with a generic English one, so the admin
// never learnt why a decision did not go through.
//
// Both only touch a verification that is still pending. A double tap, or a
// second admin deciding the same one, would otherwise flip a decision that
// was already mailed to the person and mail them again.
//
// Both check the admin first (see admin-guard.ts): an expired session does
// not fail the update, RLS just matches no row, and that would read as
// "already decided".

export async function approveVerification(
  verificationId: string
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const supabase = guard.supabase;
  const { data: verification, error } = await supabase
    .from("identity_verifications")
    .update({ status: "approved", rejection_reason: null })
    .eq("id", verificationId)
    .eq("status", "pending")
    .select("user_id")
    .maybeSingle();

  if (error) return { error: `Nie udało się zapisać decyzji: ${error.message}` };
  if (!verification) {
    revalidatePath("/admin/verifications");
    return { error: "To zgłoszenie zostało już rozpatrzone albo usunięte — odśwież stronę." };
  }

  await notifyUser({
    userId: verification.user_id,
    type: "identity_verification_approved",
    subject: "Twoja tożsamość została zweryfikowana",
    body: "Twój dokument i selfie zostały zweryfikowane. Możesz teraz w pełni korzystać z GoMambo.",
    emailHtml: `
      <p>Dobra wiadomość — Twoja tożsamość została zweryfikowana na GoMambo.</p>
      <p><a href="${SITE_URL}/dashboard">Przejdź do panelu →</a></p>
    `,
  });

  // Pickup details held back while the identity was not approved (after a
  // consent withdrawal) go out now. Service role: they carry the owner's
  // phone, read from a profile the admin's session would also see, but the
  // sender is shared with the cron.
  await sendHeldPickupInstructions(createAdminClient(), verification.user_id);

  revalidatePath("/admin/verifications");
  return { error: null };
}

/**
 * A refusal is a moderation decision (DSA art. 17): the person gets the
 * statement of reasons — even with e-mail notifications turned off — and the
 * decision goes to the register. Only a human refuses; when the automatic
 * face comparison ran, the statement says the reviewer had its result.
 */
export async function rejectVerification(
  verificationId: string,
  reason: string,
  ground: string = "identity_verification"
): Promise<{ error: string | null }> {
  // The person has to know what to fix; "Brak podanego powodu." used to be
  // mailed when the field was left empty.
  const rejectionReason = reason.trim();
  if (!rejectionReason) {
    return { error: "Napisz powód — ta osoba musi wiedzieć, co poprawić." };
  }
  if (!groundAllowed("identity_rejected", ground)) {
    return { error: "Wybierz podstawę decyzji." };
  }

  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  const supabase = guard.supabase;
  const { data: verification, error } = await supabase
    .from("identity_verifications")
    // Clearing admin_alerted_at reopens the alert window (0046), so if this
    // person resubmits — the one case that must never pass quietly — the
    // admins hear about it straight away rather than after the cooldown.
    .update({ status: "rejected", rejection_reason: rejectionReason, admin_alerted_at: null })
    .eq("id", verificationId)
    .eq("status", "pending")
    .select("user_id, face_match_result")
    .maybeSingle();

  if (error) return { error: `Nie udało się zapisać decyzji: ${error.message}` };
  if (!verification) {
    revalidatePath("/admin/verifications");
    return { error: "To zgłoszenie zostało już rozpatrzone albo usunięte — odśwież stronę." };
  }

  // 'match' / 'no_match': the comparison ran (with the person's consent) and
  // its result was on the card; 'not_run' / 'error': the reviewer had none.
  const automation: ModerationAutomation =
    verification.face_match_result === "match" || verification.face_match_result === "no_match"
      ? {
          kind: "human_assisted",
          tool: "wyniku automatycznego porównania selfie ze zdjęciem w prawie jazdy (Amazon Rekognition)",
        }
      : { kind: "human" };

  await notifyUser({
    userId: verification.user_id,
    type: "identity_verification_rejected",
    alwaysEmail: true,
    subject: "Weryfikacja tożsamości wymaga poprawek",
    body: `Twoje zgłoszenie weryfikacji tożsamości zostało odrzucone. Powód: ${withPeriod(rejectionReason)}${moderationBodySuffix(ground)}`,
    // The reason is typed by the admin, but it is still free text going into
    // HTML — moderationStatementHtml escapes every value.
    emailHtml: `
      <p>Twoje zgłoszenie weryfikacji tożsamości na GoMambo nie zostało zaakceptowane.</p>
      ${moderationStatementHtml({ kind: "identity_rejected", facts: rejectionReason, ground, automation })}
      <p>Prześlij dokument i selfie ponownie w panelu.</p>
      <p><a href="${SITE_URL}${VERIFICATION_PATH}">Przejdź do weryfikacji →</a></p>
    `,
    // Straight to the verification card, the last one on a long profile page.
    link: VERIFICATION_PATH,
  });
  await recordModerationDecision({
    kind: "identity_rejected",
    targetId: verificationId,
    targetLabel: "Weryfikacja tożsamości",
    affectedUserId: verification.user_id,
    ground,
    facts: rejectionReason,
    automation: automation.kind,
    decidedBy: guard.user.id,
  });

  revalidatePath("/admin/verifications");
  revalidatePath("/admin/naruszenia");
  return { error: null };
}
