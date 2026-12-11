import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { hasVerifiedFactor, mfaReturnPath, verifiedTotpDevices } from "@/lib/admin-mfa";
import { MfaChallengeForm } from "./mfa-challenge-form";
import { signOut } from "../actions";

export const metadata: Metadata = {
  title: "Weryfikacja dwuetapowa",
};

/**
 * The code step after logging in (SEC-V2). The middleware sends an account
 * with a confirmed second factor here from /admin and /dashboard until the
 * session has been confirmed with a code (aal2); `redirect` is where it goes
 * back afterwards.
 */
export default async function MfaChallengePage({
  searchParams,
}: {
  searchParams: { redirect?: string };
}) {
  const target = mfaReturnPath(searchParams.redirect);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?redirect=${encodeURIComponent(target)}`);
  }

  // Nothing to confirm, or confirmed already: straight on.
  if (!hasVerifiedFactor(user.factors)) redirect(target);
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === "aal2") redirect(target);

  const devices = verifiedTotpDevices(user.factors);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-muted/30 px-4">
      <Link href="/" className="text-lg font-black tracking-tight">
        Go<span className="text-primary">Mambo</span>
      </Link>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Weryfikacja dwuetapowa</CardTitle>
          <CardDescription>
            To konto ma włączoną weryfikację dwuetapową. Wpisz 6-cyfrowy kod z aplikacji
            uwierzytelniającej.
            {user.email ? (
              <>
                <br />
                Konto: <strong className="text-foreground">{user.email}</strong>
              </>
            ) : null}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {devices.length === 0 ? (
            // Only a factor of another kind (e.g. SMS added through the API).
            // No redirect from here: the middleware would send the browser
            // straight back, in a loop.
            <p className="text-sm">
              To konto ma metodę weryfikacji, której GoMambo nie obsługuje. Napisz do nas:
              kontakt@gomambo.pl.
            </p>
          ) : (
            <MfaChallengeForm devices={devices} redirectTo={target} />
          )}
          <p className="text-xs text-muted-foreground">
            Nie masz dostępu do aplikacji? Użyj zapasowego urządzenia albo klucza zapisanego przy
            włączaniu weryfikacji.
          </p>
          <form action={signOut} className="text-xs text-muted-foreground">
            To nie Twoje konto?{" "}
            <button type="submit" className="underline underline-offset-4">
              Wyloguj się
            </button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
