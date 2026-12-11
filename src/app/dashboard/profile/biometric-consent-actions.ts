"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { withdrawBiometricConsent } from "@/lib/biometric-consent";

/**
 * "Wycofaj zgodę biometryczną" in the profile. The user id comes from the
 * session only — never from an argument — so nobody can withdraw (and delete
 * the selfie of) someone else.
 */
export async function withdrawMyBiometricConsent(): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return withdrawBiometricConsent(createAdminClient(), user.id, "profile");
}
