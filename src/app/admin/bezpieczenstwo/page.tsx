import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent } from "@/components/ui/card";
import { hasVerifiedFactor, verifiedTotpDevices } from "@/lib/admin-mfa";
import { MfaEnroll } from "./mfa-enroll";
import { MfaDevices } from "./mfa-devices";

export const metadata = { title: "Bezpieczeństwo konta" };

/**
 * Two-step verification for the admin's own account (SEC-V2). Without a
 * factor the page works on a plain login; once one is confirmed, the
 * middleware lets nobody in here without the code.
 */
export default async function AdminSecurityPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const devices = verifiedTotpDevices(user.factors);
  const enabled = hasVerifiedFactor(user.factors);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Bezpieczeństwo konta</h1>

      <Card>
        <CardContent className="space-y-4 py-4">
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">Weryfikacja dwuetapowa (2FA)</h2>
            <p className="text-sm">
              {enabled
                ? "Włączona. Po każdym logowaniu na to konto trzeba wpisać 6-cyfrowy kod z aplikacji uwierzytelniającej."
                : "Wyłączona. Do panelu admina wystarcza dziś samo hasło albo kod z e-maila, a panel pokazuje dokumenty tożsamości i zdjęcia twarzy użytkowników."}
            </p>
            <p className="text-sm text-muted-foreground">
              Kody generuje aplikacja w telefonie, np. Google Authenticator, Microsoft Authenticator
              albo menedżer haseł z obsługą kodów. Kod zmienia się co 30 sekund i działa bez
              internetu.
            </p>
          </div>

          {devices.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-medium">Urządzenia z kodami</h3>
              <MfaDevices devices={devices} />
            </div>
          )}

          <MfaEnroll hasFactor={enabled} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-2 py-4">
          <h2 className="text-lg font-semibold">Na wypadek zgubienia telefonu</h2>
          <p className="text-sm text-muted-foreground">
            Dodaj drugie urządzenie albo zapisz klucz tekstowy (pokazany przy włączaniu) na kartce i
            schowaj go w bezpiecznym miejscu, osobno od hasła. Bez nich wyłączenie weryfikacji
            wymaga usunięcia wpisu w bazie danych (Supabase → SQL Editor, tabela auth.mfa_factors).
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
