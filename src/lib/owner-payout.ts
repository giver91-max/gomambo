import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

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
 * null means "payouts not set up" to the caller — exactly what the old embed
 * gave when it came back empty. A failed read is logged and treated the same:
 * no payment is started towards an account nobody could confirm.
 */
export async function getOwnerPayoutAccount(
  admin: SupabaseClient<Database>,
  ownerId: string
): Promise<OwnerPayoutAccount | null> {
  const { data, error } = await admin
    .from("profiles")
    .select("stripe_connect_account_id, stripe_connect_onboarded")
    .eq("id", ownerId)
    .maybeSingle();
  if (error) {
    console.error("[owner-payout] could not read the owner's payout account", { ownerId, code: error.code });
    return null;
  }
  return data;
}
