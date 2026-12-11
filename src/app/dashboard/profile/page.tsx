import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BackButton } from "@/components/back-button";
import { AvatarManager } from "@/components/avatar-manager";
import { IdentityVerificationManager } from "@/components/identity-verification-manager";
import { ProfileForm } from "./profile-form";
import { EmailForm } from "./email-form";
import { PasswordForm } from "./password-form";
import { NotificationForm } from "./notification-form";
import { ReferralLink } from "@/components/referral-link";
import { StripeConnectManager } from "@/components/stripe-connect-manager";
import { DeleteAccountButton } from "./delete-account-button";
import { ScrollToVerification } from "./scroll-to-verification";
import { isConnectAccountOnboarded, stripeMode } from "@/lib/stripe";
import { SITE_URL } from "@/lib/site";
import { isSmsConfigured } from "@/lib/sms";

export default async function ProfilePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile) {
    redirect("/dashboard");
  }

  // Belt-and-suspenders alongside the account.updated webhook: Stripe
  // redirects back here (return_url) once the owner finishes onboarding,
  // so checking on load catches it immediately even if the webhook delivery
  // is delayed, fails, or — for this specific event — arrives in the "thin"
  // payload shape this app doesn't parse (see stripe-connect-actions.ts).
  let stripeConnectOnboarded = profile.stripe_connect_onboarded;
  if (profile.stripe_connect_account_id && !stripeConnectOnboarded) {
    stripeConnectOnboarded = await isConnectAccountOnboarded(profile.stripe_connect_account_id);
    if (stripeConnectOnboarded) {
      // Service role: 0036 pins stripe_connect_onboarded against session
      // writes, and PostgREST reports success either way — this page would
      // show payouts as configured while every checkout kept refusing.
      await createAdminClient()
        .from("profiles")
        .update({ stripe_connect_onboarded: true })
        .eq("id", user.id);
    }
  }

  const avatarUrl = profile.avatar_path
    ? supabase.storage.from("avatars").getPublicUrl(profile.avatar_path).data.publicUrl
    : null;
  const fallbackLabel = (profile.full_name || user.email || "?").slice(0, 1).toUpperCase();

  const { data: verification } = await supabase
    .from("identity_verifications")
    .select("status, rejection_reason, document_path, document_back_path, selfie_path, updated_at")
    .eq("user_id", user.id)
    .maybeSingle();

  const signOwn = async (path: string | null | undefined) => {
    if (!path) return null;
    const { data } = await supabase.storage.from("id-documents").createSignedUrl(path, 60 * 5);
    return data?.signedUrl ?? null;
  };
  const [documentUrl, documentBackUrl, selfieUrl] = await Promise.all([
    signOwn(verification?.document_path),
    signOwn(verification?.document_back_path),
    signOwn(verification?.selfie_path),
  ]);

  const { count: referralCount } = await supabase
    .from("referrals")
    .select("id", { count: "exact", head: true })
    .eq("referrer_id", user.id);
  const referralLink = `${SITE_URL}/register?ref=${user.id}`;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <BackButton />
      <h1 className="text-2xl font-bold">Mój profil</h1>

      <Card>
        <CardHeader>
          <CardTitle>Zdjęcie profilowe</CardTitle>
        </CardHeader>
        <CardContent>
          <AvatarManager userId={user.id} initialUrl={avatarUrl} fallbackLabel={fallbackLabel} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Dane osobowe</CardTitle>
        </CardHeader>
        <CardContent>
          <ProfileForm profile={profile} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Adres e-mail</CardTitle>
        </CardHeader>
        <CardContent>
          <EmailForm email={user.email ?? ""} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Hasło</CardTitle>
        </CardHeader>
        <CardContent>
          <PasswordForm />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Powiadomienia</CardTitle>
        </CardHeader>
        <CardContent>
          <NotificationForm
            initialEmailEnabled={profile.notify_email}
            initialSmsEnabled={profile.notify_sms}
            hasPhone={Boolean(profile.phone)}
            smsAvailable={isSmsConfigured()}
          />
        </CardContent>
      </Card>

      <Card id="wyplaty" className="scroll-mt-24">
        <CardHeader>
          <CardTitle>Konto do wypłat</CardTitle>
        </CardHeader>
        <CardContent>
          <StripeConnectManager
            onboarded={stripeConnectOnboarded}
            mode={stripeMode()}
            isAdmin={profile.role === "admin"}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Program poleceń</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Poleć GoMambo znajomym. Polecone osoby:{" "}
            <span className="font-semibold text-foreground">{referralCount ?? 0}</span>. Nagrody za polecenia ustalamy na razie
            ręcznie — napisz do nas na czacie po pierwszym poleceniu.
          </p>
          <ReferralLink link={referralLink} />
        </CardContent>
      </Card>

      {/* Anchored: the dashboard's "steps" card links straight here instead of
          to the top of a long page where this sits eighth. ScrollToVerification
          covers the visits whose #fragment was lost on the way (login, terms). */}
      <ScrollToVerification />
      <Card id="weryfikacja" className="scroll-mt-24">
        <CardHeader>
          <CardTitle>Weryfikacja tożsamości</CardTitle>
        </CardHeader>
        <CardContent>
          <IdentityVerificationManager
            userId={user.id}
            initialStatus={verification?.status ?? null}
            initialRejectionReason={verification?.rejection_reason ?? null}
            initialDocumentUrl={documentUrl}
            initialDocumentBackUrl={documentBackUrl}
            initialSelfieUrl={selfieUrl}
            verificationUpdatedAt={verification?.updated_at ?? null}
          />
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle>Usuń konto</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Trwale usuwa Twoje konto wraz z ogłoszeniami, rezerwacjami, wiadomościami i
            dokumentami. Tej operacji nie można cofnąć.
          </p>
          <DeleteAccountButton />
        </CardContent>
      </Card>
    </div>
  );
}
