import "server-only";
import { redirect } from "next/navigation";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  ADMIN_NEEDS_CODE_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  mfaChallengeHref,
  sessionNeedsMfaCode,
} from "@/lib/admin-mfa";

/**
 * The one admin check for server actions and admin route handlers. It
 * replaces the copies of requireAdmin and the hand-written role checks the
 * admin actions used to carry (SEC-12), some of which checked nothing at all.
 *
 * A server action is a POST anyone can send to any address, so neither the
 * middleware nor the /admin layout protects it: every admin action has to
 * call one of these itself, before its first query.
 *
 * An admin counts as one only with the code entered when the account has
 * two-step verification on (SEC-V2) — the same rule is_admin() applies in the
 * database. An expired session is reported as such: it does not fail an
 * update, RLS just matches no row, which would read as "already decided" or
 * "the car is gone".
 */

/**
 * Whether this session has passed two-step verification, or does not need to.
 * Call ONLY after getUser() on the same client: `user.factors` comes from the
 * Auth server and the level from the token getUser() has just validated. Only
 * currentLevel is used, never nextLevel (that one reads the cookie's copy of
 * the user).
 */
export async function sessionPassesMfa(
  supabase: SupabaseClient<Database>,
  user: User
): Promise<boolean> {
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  return !sessionNeedsMfaCode(user.factors, data?.currentLevel ?? null);
}

export type AdminGuard =
  | { ok: true; supabase: SupabaseClient<Database>; user: User }
  | { ok: false; reason: "no_session" | "not_admin" | "needs_code"; error: string };

/** For actions that return `{ error }`: says what is wrong instead of redirecting. */
export async function checkAdmin(): Promise<AdminGuard> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, reason: "no_session", error: SESSION_EXPIRED_MESSAGE };

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profile?.role !== "admin") return { ok: false, reason: "not_admin", error: "Brak uprawnień." };

  if (!(await sessionPassesMfa(supabase, user))) {
    return { ok: false, reason: "needs_code", error: ADMIN_NEEDS_CODE_MESSAGE };
  }
  return { ok: true, supabase, user };
}

/**
 * For actions with no result to show: redirects instead — to /login, to
 * /dashboard for a non-admin, or to the code page. `supabase` is the admin's
 * own session (RLS and triggers see the admin), `admin` the service role.
 */
export async function requireAdmin(returnTo = "/admin"): Promise<{
  supabase: SupabaseClient<Database>;
  admin: ReturnType<typeof createAdminClient>;
  user: User;
  userId: string;
}> {
  const guard = await checkAdmin();
  if (guard.ok) {
    return {
      supabase: guard.supabase,
      admin: createAdminClient(),
      user: guard.user,
      userId: guard.user.id,
    };
  }
  if (guard.reason === "no_session") redirect("/login");
  if (guard.reason === "not_admin") redirect("/dashboard");
  redirect(mfaChallengeHref(returnTo));
}
