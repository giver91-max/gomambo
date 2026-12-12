"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAdmin, requireAdmin } from "@/lib/admin-guard";
import { mfaChallengeHref } from "@/lib/admin-mfa";
import { getOrCreateAdminConversation } from "@/lib/admin-chat";
import { purgeUserDataAndDeleteAccount } from "@/lib/delete-account";
import { withdrawBiometricConsent } from "@/lib/biometric-consent";
import { sendNotificationEmail } from "@/lib/email";
import { escapeHtml } from "@/lib/html";
import { OPERATOR_ADDRESS, OPERATOR_NAME } from "@/lib/site";
import { groundAllowed, moderationStatementHtml } from "@/lib/moderation-statement";
import { existingContentReportId, recordModerationDecision } from "@/lib/moderation-log";

export async function startConversationWithUser(userId: string) {
  // A form action with no result to show: a non-admin is redirected away.
  const { supabase } = await requireAdmin(`/admin/users/${encodeURIComponent(userId)}`);
  const conversationId = await getOrCreateAdminConversation(supabase, userId);
  if (!conversationId) {
    // A form action: thrown, this became Next's generic English error page.
    // Back to the profile with a notice instead.
    redirect(`/admin/users/${encodeURIComponent(userId)}?wiadomosc=blad`);
  }
  redirect(`/admin/messages/${conversationId}`);
}

// Deletes the auth.users row, which cascades through profiles to every
// related table (cars, bookings, conversations, messages, reviews, trip
// photos, notifications, identity verifications...) per migration 0027.
// Storage objects aren't relationally enforced, so they're purged
// explicitly first — otherwise avatars, ID documents, car photos, and
// insurance/trip photos would leak in Storage after the DB rows are gone.
//
// A moderation decision (DSA art. 17): the person gets the statement of
// reasons by e-mail and the decision goes to the register. The address and
// the name are read BEFORE the purge — afterwards there is no account to
// read them from, and no panel to show a notification in.
export async function deleteUserAccount(
  userId: string,
  reason: string,
  ground: string = "account_data",
  contentReportId: string | null = null
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };
  if (guard.user.id === userId) {
    return { error: "Nie możesz usunąć własnego konta." };
  }
  const deleteReason = reason.trim();
  if (!deleteReason) {
    return { error: "Napisz powód — ta osoba dostanie go w e-mailu." };
  }
  if (!groundAllowed("account_deleted", ground)) {
    return { error: "Wybierz podstawę decyzji." };
  }

  const admin = createAdminClient();
  const [{ data: authUser }, { data: profile }] = await Promise.all([
    admin.auth.admin.getUserById(userId),
    admin.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
  ]);
  const email = authUser?.user?.email ?? null;
  const fullName = profile?.full_name?.trim() ?? "";

  const { error } = await purgeUserDataAndDeleteAccount(admin, userId);
  if (error) {
    return { error };
  }

  const reportId = await existingContentReportId(contentReportId);
  if (email) {
    await sendNotificationEmail({
      to: email,
      subject: "Usunęliśmy Twoje konto w GoMambo",
      html: `
        <p>Usunęliśmy Twoje konto w serwisie GoMambo.</p>
        ${moderationStatementHtml({
          kind: "account_deleted",
          facts: deleteReason,
          ground,
          automation: { kind: "human" },
          afterNotice: !!reportId,
        })}
        <p style="color:#888;font-size:12px">GoMambo · ${escapeHtml(OPERATOR_NAME)}, ${escapeHtml(OPERATOR_ADDRESS)} · kontakt@gomambo.pl</p>
      `,
    });
  } else {
    console.error("[admin-users] deleted account had no e-mail address, statement not sent", { userId });
  }
  await recordModerationDecision({
    kind: "account_deleted",
    targetId: userId,
    targetLabel: `Konto: ${fullName || "bez imienia"}`,
    affectedUserId: userId,
    ground,
    facts: deleteReason,
    automation: "human",
    contentReportId: reportId,
    decidedBy: guard.user.id,
  });

  revalidatePath("/admin/users");
  revalidatePath("/admin/naruszenia");
  redirect("/admin/users");
}

// Withdraws someone's biometric consent on their e-mailed request — the same
// thing their own profile button does (lib/biometric-consent.ts), confirmed
// to them by e-mail.
export async function withdrawBiometricConsentAsAdmin(
  userId: string
): Promise<{ error: string | null }> {
  const guard = await checkAdmin();
  if (!guard.ok) return { error: guard.error };

  const result = await withdrawBiometricConsent(createAdminClient(), userId, "admin_on_request");
  revalidatePath(`/admin/users/${userId}`);
  revalidatePath("/admin/verifications");
  return result;
}

// Percent in the form (0–100), fraction in the DB. An empty rate removes the
// override row (back to the platform default). The optional date means
// "through the end of that day" (stored as 23:59:59 UTC — an hour or two of
// slack on a months-long promo is irrelevant, and it avoids DST arithmetic).
// Written with the service-role client: owner_commission_overrides has no
// write policy for anyone else.
export async function setOwnerCommission(userId: string, formData: FormData): Promise<void> {
  const guard = await checkAdmin();
  if (!guard.ok) {
    redirect(
      guard.reason === "no_session"
        ? "/login"
        : guard.reason === "needs_code"
          ? mfaChallengeHref(`/admin/users/${userId}`)
          : `/admin/users/${userId}?commission=forbidden`
    );
  }

  const rateRaw = String(formData.get("ratePercent") ?? "").trim().replace(",", ".");
  const untilRaw = String(formData.get("until") ?? "").trim();
  const admin = createAdminClient();

  if (rateRaw === "") {
    const { error } = await admin.from("owner_commission_overrides").delete().eq("owner_id", userId);
    revalidatePath(`/admin/users/${userId}`);
    redirect(`/admin/users/${userId}?commission=${error ? "error" : "saved"}`);
  }

  const percent = Number(rateRaw);
  // Strictly below 100: Stripe requires the application fee to be less than
  // the charge amount, and a 100% rate would net the owner nothing anyway.
  if (!Number.isFinite(percent) || percent < 0 || percent >= 100) {
    redirect(`/admin/users/${userId}?commission=invalid`);
  }
  const commissionRate = Math.round(percent * 100) / 10000;

  let commissionRateUntil: string | null = null;
  if (untilRaw !== "") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(untilRaw)) {
      redirect(`/admin/users/${userId}?commission=invalid`);
    }
    const until = new Date(`${untilRaw}T23:59:59Z`);
    // V8 rolls impossible days over (2026-02-31 -> 03-03) instead of
    // returning Invalid Date, so require the parsed date to round-trip.
    if (Number.isNaN(until.getTime()) || until.toISOString().slice(0, 10) !== untilRaw) {
      redirect(`/admin/users/${userId}?commission=invalid`);
    }
    commissionRateUntil = until.toISOString();
  }

  const { error } = await admin.from("owner_commission_overrides").upsert(
    {
      owner_id: userId,
      commission_rate: commissionRate,
      commission_rate_until: commissionRateUntil,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "owner_id" }
  );

  revalidatePath(`/admin/users/${userId}`);
  redirect(`/admin/users/${userId}?commission=${error ? "error" : "saved"}`);
}
