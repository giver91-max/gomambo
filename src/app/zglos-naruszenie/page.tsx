import Link from "next/link";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { SiteFooter } from "@/components/site-footer";
import { BackButton } from "@/components/back-button";
import { REPORT_TARGET_TYPES, isUuid, type ReportTargetType } from "@/lib/content-report-rules";
import { resolveReportTarget, type ResolvedReportTarget } from "@/lib/content-reports";
import { ContentReportForm } from "./content-report-form";

export const metadata: Metadata = {
  title: "Zgłoś naruszenie",
  alternates: { canonical: "/zglos-naruszenie" },
  robots: { index: false, follow: true },
};

/**
 * The public report form (DSA art. 16), open to everyone — with or without an
 * account, and in maintenance mode too (middleware gates only /dashboard and
 * /admin). The "Zgłoś" links on a car's page fill in ?typ= and ?id=.
 */
export default async function ReportContentPage({
  searchParams,
}: {
  searchParams: { typ?: string; id?: string };
}) {
  const requestedType: ReportTargetType = (REPORT_TARGET_TYPES as readonly string[]).includes(
    searchParams.typ ?? ""
  )
    ? (searchParams.typ as ReportTargetType)
    : "other";
  const requestedId = searchParams.id && isUuid(searchParams.id) ? searchParams.id.toLowerCase() : null;

  let target: ResolvedReportTarget | null = null;
  let lookupFailed = false;
  if (requestedType !== "other" && requestedId) {
    const admin = tryCreateAdminClient();
    if (admin) {
      try {
        target = await resolveReportTarget(admin, requestedType, requestedId, null);
      } catch (error) {
        // Not "not found": the content may well be there. The form still
        // works as a report of "other" content with a link.
        console.error("[zglos-naruszenie] target lookup failed", error);
        lookupFailed = true;
      }
    } else {
      lookupFailed = true;
    }
  }
  const notFoundNotice = requestedType !== "other" && !target && !lookupFailed;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  let defaultName = "";
  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name")
      .eq("id", user.id)
      .maybeSingle();
    defaultName = profile?.full_name?.trim() ?? "";
  }

  return (
    <div className="min-h-screen">
      <header className="border-b px-4 py-4 sm:px-6">
        <Link href="/" className="text-lg font-black tracking-tight">
          Go<span className="text-primary">Mambo</span>
        </Link>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-6 py-10">
        <BackButton />

        <h1 className="text-2xl font-bold">Zgłoś naruszenie</h1>
        <p>
          Tutaj zgłosisz treść w GoMambo, która Twoim zdaniem narusza prawo albo Regulamin: ogłoszenie
          auta, opinię, profil właściciela lub wypożyczalni, wiadomość albo inną treść. Zgłoszenie może
          wysłać każdy, także bez konta w serwisie.
        </p>
        <p className="text-sm text-muted-foreground">
          Każde zgłoszenie sprawdza osoba z zespołu GoMambo. Jeśli podasz e-mail, potwierdzimy odbiór i
          poinformujemy Cię o decyzji. Możesz też napisać na{" "}
          <a href="mailto:kontakt@gomambo.pl" className="underline hover:text-foreground">
            kontakt@gomambo.pl
          </a>
          .
        </p>
        <p className="text-sm text-destructive">
          Jeśli komuś grozi niebezpieczeństwo, dzwoń pod numer alarmowy 112.
        </p>

        {notFoundNotice && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
            Nie znaleźliśmy wskazanej treści — mogła zostać już usunięta lub ukryta. Jeśli nadal ją
            widzisz, wklej poniżej link do niej.
          </div>
        )}

        <ContentReportForm
          targetType={target ? requestedType : "other"}
          targetId={target ? requestedId ?? "" : ""}
          targetLabel={target?.label ?? null}
          defaultName={defaultName}
          defaultEmail={user?.email ?? ""}
        />
      </main>

      <SiteFooter />
    </div>
  );
}
