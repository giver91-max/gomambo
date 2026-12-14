import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { notifyUser } from "@/lib/notify-user";
import { SITE_URL } from "@/lib/site";

/**
 * The owner's Stripe Connect account, for a payment the RENTER starts.
 *
 * Service role only: since 0054 a session sees just its own profiles row, and
 * the payout account must never travel to the other side of a booking. Call
 * it only after the booking was read with the renter's session and checked
 * (renter_id === user.id) — that read is what authorises this one.
 * bookings.owner_id is pinned for sessions (0036) and cars.owner_id for
 * non-admins (0051), so it names the same person the old cars→profiles
 * embed did.
 */
export type OwnerPayoutAccount = {
  stripe_connect_account_id: string | null;
  stripe_connect_onboarded: boolean;
};

/**
 * "ready" carries the account a payment may go to; "missing" means the owner
 * really has not finished payouts; "unavailable" means the read itself failed
 * — no payment is started then either, but the renter is asked to retry
 * instead of being told the owner's setup is incomplete.
 */
export type OwnerPayoutLookup =
  | { kind: "ready"; accountId: string }
  | { kind: "missing" }
  | { kind: "unavailable" };

export async function getOwnerPayoutAccount(
  admin: SupabaseClient<Database>,
  ownerId: string
): Promise<OwnerPayoutLookup> {
  const { data, error } = await admin
    .from("profiles")
    .select("stripe_connect_account_id, stripe_connect_onboarded")
    .eq("id", ownerId)
    .maybeSingle();
  if (error) {
    console.error("[owner-payout] could not read the owner's payout account", { ownerId, code: error.code });
    return { kind: "unavailable" };
  }
  if (!data?.stripe_connect_account_id || !data.stripe_connect_onboarded) return { kind: "missing" };
  return { kind: "ready", accountId: data.stripe_connect_account_id };
}

/** Shown to the renter when the owner's payout account could not be read. */
export const OWNER_PAYOUT_UNAVAILABLE =
  "Nie udało się sprawdzić konfiguracji płatności. Spróbuj ponownie za chwilę.";

// The in-app body starts with this, which is what the 24-hour throttle
// below looks for. Changing it resets the throttle once, nothing more.
export const PAYOUT_SETUP_NOTICE_PREFIX = "Najemca czeka na możliwość zapłaty";

const PAYOUT_SETUP_NOTICE_HOURS = 24;

/**
 * Tells the owner that a renter could not pay because their payouts are not
 * set up — at most once per owner per PAYOUT_SETUP_NOTICE_HOURS, however many
 * times renters click. Service role (notifications are written by the server
 * only). Returns whether the owner has been told within that window: by this
 * call, or by an earlier one. Only then may the renter be told that the owner
 * was asked; a read error counts as "not told", so nothing untrue is promised.
 */
export async function requestOwnerPayoutSetup(
  admin: SupabaseClient<Database>,
  ownerId: string
): Promise<boolean> {
  const since = new Date(Date.now() - PAYOUT_SETUP_NOTICE_HOURS * 60 * 60 * 1000).toISOString();
  const { count, error } = await admin
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", ownerId)
    .eq("type", "payment_failed")
    .like("body", `${PAYOUT_SETUP_NOTICE_PREFIX}%`)
    .gte("created_at", since);
  if (error) {
    console.error("[owner-payout] could not check earlier payout notices", { ownerId, code: error.code });
    return false;
  }
  if ((count ?? 0) > 0) return true;

  await notifyUser({
    userId: ownerId,
    // An existing type: "Płatność nie powiodła się" in the notification list.
    type: "payment_failed",
    subject: "Najemca nie może zapłacić — dokończ konfigurację wypłat",
    body: `${PAYOUT_SETUP_NOTICE_PREFIX} za rezerwację Twojego auta, ale konfiguracja wypłat na Twoim koncie nie jest jeszcze ukończona. Dokończ ją w profilu w GoMambo — bez tego nie przyjmiemy płatności.`,
    emailHtml: `
      <p>Najemca chce zapłacić za rezerwację Twojego auta w GoMambo, ale konfiguracja wypłat na Twoim koncie nie jest jeszcze ukończona — dlatego nie możemy przyjąć tej płatności.</p>
      <p>Dokończ konfigurację wypłat w profilu. Zajmie to kilka minut, a płatność będzie możliwa od razu po jej ukończeniu.</p>
      <p><a href="${SITE_URL}/dashboard/profile">Przejdź do profilu →</a></p>
    `,
    link: "/dashboard/profile",
  });

  // notifyUser never throws and does not report the insert; read it back so
  // the renter is told "we asked" only when the notice really exists.
  const { count: after } = await admin
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", ownerId)
    .eq("type", "payment_failed")
    .like("body", `${PAYOUT_SETUP_NOTICE_PREFIX}%`)
    .gte("created_at", since);
  return (after ?? 0) > 0;
}
