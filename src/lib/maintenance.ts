import "server-only";
import { createClient } from "@/lib/supabase/server";
import { sessionPassesMfa } from "@/lib/admin-guard";
import {
  MAINTENANCE_ADMIN_NEEDS_CODE,
  MAINTENANCE_BOOKING_BLOCKED,
  MAINTENANCE_CHECK_FAILED,
  maintenanceAllows,
  rentalAlreadyPaid,
} from "@/lib/maintenance-rule";

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Whether the public catalogue is hidden right now. Read with whatever
 * client the caller has — site_settings is world-readable by design, and
 * this must work for anonymous visitors and crawlers too.
 *
 * Anything that serves listing data to the open internet has to consult
 * this: the page body is not the only surface. <head> metadata, link
 * previews and the sitemap all leak the fleet just as effectively.
 */
export async function isMaintenanceMode(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("site_settings")
    .select("maintenance_mode")
    .eq("id", 1)
    .single();
  return data?.maintenance_mode === true;
}

/**
 * The server-side half of maintenance mode (N1, SEC-V3). Hiding the
 * catalogue only changes what the pages render; a server action can still be
 * called directly once its id is known from the JS bundle. Every action that
 * starts a rental or its first payment asks this first.
 *
 * Same rule as the catalogue pages and as public.maintenance_allows_caller()
 * (migration 0054): while maintenance_mode is on only an admin or an account
 * with profiles.maintenance_bypass may go ahead — an admin, as in
 * public.is_admin(), with the two-step code entered if the account has it on.
 *
 * `supabase` must be the caller's own session client and `userId` the user
 * getUser() returned on it.
 *
 * Returns null when the caller may go ahead, otherwise the message to show.
 * Fails closed: if the setting cannot be read, nothing is started (unlike
 * isMaintenanceMode, which only decides what a page shows).
 */
export async function maintenanceBlocksBooking(
  supabase: ServerClient,
  userId: string
): Promise<string | null> {
  const { data: settings, error } = await supabase
    .from("site_settings")
    .select("maintenance_mode")
    .eq("id", 1)
    .single();
  if (error || !settings) return MAINTENANCE_CHECK_FAILED;
  if (!settings.maintenance_mode) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, maintenance_bypass")
    .eq("id", userId)
    .maybeSingle();
  // Only an admin without the bypass depends on the session's two-step
  // level, so only they pay for the extra round trip to Auth.
  const asAdmin = profile?.role === "admin" && profile.maintenance_bypass !== true;
  const adminPassedMfa = asAdmin && (await callerPassesMfa(supabase, userId));
  if (maintenanceAllows(true, profile, adminPassedMfa)) return null;
  return asAdmin ? MAINTENANCE_ADMIN_NEEDS_CODE : MAINTENANCE_BOOKING_BLOCKED;
}

/**
 * For money that settles a booking rather than starting one: its deposit and
 * the owner's extra charges. A booking whose rental is already paid passed
 * maintenanceBlocksBooking when it was paid (or before maintenance was
 * switched on), so it goes through — blocking it would leave a renter unable
 * to pay a deposit the daily job is already reporting as overdue.
 */
export async function maintenanceBlocksSettlement(
  supabase: ServerClient,
  userId: string,
  paymentStatus: string | null | undefined
): Promise<string | null> {
  if (rentalAlreadyPaid(paymentStatus)) return null;
  return maintenanceBlocksBooking(supabase, userId);
}

/**
 * sessionPassesMfa needs the user as the Auth server returns it (its factors),
 * which the gate's callers do not hand over; read again, and only for an
 * admin. A session that is not `userId`'s any more does not pass.
 */
async function callerPassesMfa(supabase: ServerClient, userId: string): Promise<boolean> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== userId) return false;
  return sessionPassesMfa(supabase, user);
}
