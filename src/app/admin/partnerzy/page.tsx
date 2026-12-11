import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { BackButton } from "@/components/back-button";
import { buttonVariants } from "@/components/ui/button";
import { PARTNER_STATUS_LABELS, partnersByNip, nipDuplicatesOf } from "@/lib/partner";
import { hasVerifiedRegistrationExtract } from "@/lib/partner-verification";
import { adminFileUrl } from "../plik/url";
import { DecidePartner, VerifyDocumentButton } from "./decide-partner";
import type { PartnerMemberRole, PartnerStatus } from "@/types/database";
import { partnerDocumentLabel } from "@/app/dashboard/firma/document-kinds";

// Whose account a car added by the admin goes on: the company's owner-role
// member, else whoever is there. A company car carries the partner_id either
// way; owner_id is just the person who manages the listing.
function listerId(members: { profile_id: string; role: string }[]): string | null {
  return (members.find((m) => m.role === "owner") ?? members[0])?.profile_id ?? null;
}

// "Do poprawy" holds the companies asked for a correction ("Poproś o
// poprawki" puts them back to draft) — without the tab they would vanish from
// this page until they resubmitted.
const TABS: { value: PartnerStatus; label: string }[] = [
  { value: "pending", label: "Do weryfikacji" },
  { value: "draft", label: "Do poprawy" },
  { value: "active", label: "Zweryfikowane" },
  { value: "suspended", label: "Zawieszone" },
  { value: "terminated", label: "Zakończone" },
];

const ROLE_LABELS: Record<PartnerMemberRole, string> = {
  owner: "właściciel",
  manager: "menedżer",
  staff: "pracownik",
};

// Service role: the joins reach partner_private and profiles, and profiles
// has no admin SELECT policy. /admin/* is gated by middleware and the layout.
export default async function AdminPartnersPage({
  searchParams,
}: {
  searchParams: { status?: string };
}) {
  const status = (TABS.find((t) => t.value === searchParams.status)?.value ??
    "pending") as PartnerStatus;
  const admin = createAdminClient();

  const { data: partners } = await admin
    .from("partners")
    .select(
      `id, trade_name, city, description, status, rejection_reason, created_at,
       partner_private(legal_name, nip, regon, krs, address_street,
                       address_postal_code, address_city, contact_email, contact_phone),
       partner_members(profile_id, role, profiles(full_name, phone)),
       partner_documents(id, kind, original_name, storage_path, verified_at)`
    )
    .eq("status", status)
    .order("created_at", { ascending: true });

  const rows = (partners ?? []) as unknown as {
    id: string;
    trade_name: string;
    city: string | null;
    description: string | null;
    status: PartnerStatus;
    rejection_reason: string | null;
    created_at: string;
    partner_private: {
      legal_name: string | null;
      nip: string | null;
      regon: string | null;
      krs: string | null;
      address_street: string | null;
      address_postal_code: string | null;
      address_city: string | null;
      contact_email: string | null;
      contact_phone: string | null;
    } | null;
    partner_members: {
      profile_id: string;
      role: string;
      profiles: { full_name: string; phone: string | null } | null;
    }[];
    partner_documents: {
      id: string;
      kind: string;
      original_name: string | null;
      storage_path: string;
      verified_at: string | null;
    }[];
  }[];

  // These documents sit in a private bucket and must never become durable
  // URLs, so the link signs a fresh one when it is clicked (../plik/route.ts).
  // A signed URL put in the page used to expire ten minutes after loading.
  const docUrls = new Map<string, string>();
  for (const partner of rows) {
    for (const doc of partner.partner_documents ?? []) {
      docUrls.set(doc.id, adminFileUrl("firma", doc.id, doc.storage_path));
    }
  }

  // OWN-7: one read for the whole tab; the same NIP under another company is
  // either the same company twice or somebody filing a real, publicly listed
  // company as their own. A failed read renders no warnings — decidePartner
  // reads again and refuses the activation rather than assume there are none.
  const nipHolders = (await partnersByNip(admin, rows.map((p) => p.partner_private?.nip ?? ""))) ?? [];

  const { data: carCounts } = await admin
    .from("cars")
    .select("partner_id")
    .not("partner_id", "is", null);
  const carsByPartner = new Map<string, number>();
  for (const car of carCounts ?? []) {
    if (!car.partner_id) continue;
    carsByPartner.set(car.partner_id, (carsByPartner.get(car.partner_id) ?? 0) + 1);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackButton />
      <div>
        <h1 className="text-2xl font-bold">Wypożyczalnie</h1>
        <p className="text-sm text-muted-foreground">
          Weryfikacja firmy jest jednorazowa — po niej Partner dodaje dowolną liczbę aut bez
          podpisywania czegokolwiek przy każdym z nich.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b">
        {TABS.map((tab) => (
          <Link
            key={tab.value}
            href={`/admin/partnerzy?status=${tab.value}`}
            className={`px-3 py-2 text-sm ${
              status === tab.value
                ? "border-b-2 border-primary font-medium"
                : "text-muted-foreground"
            }`}
          >
            {tab.label}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Brak wypożyczalni w tej kategorii.</p>
      ) : (
        <div className="space-y-4">
          {rows.map((partner) => {
            const priv = partner.partner_private;
            const hasVerifiedExtract = hasVerifiedRegistrationExtract(partner.partner_documents ?? []);
            const duplicateNipOf = nipDuplicatesOf(nipHolders, priv?.nip, partner.id);
            return (
              <Card key={partner.id}>
                <CardHeader className="flex flex-row items-start justify-between space-y-0">
                  <CardTitle className="text-base">{partner.trade_name}</CardTitle>
                  <Badge variant={partner.status === "active" ? "default" : "secondary"}>
                    {PARTNER_STATUS_LABELS[partner.status]}
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-3 text-sm text-muted-foreground">
                  {/* What GoMambo last told the company — the request for a
                      correction, or why it was suspended. */}
                  {partner.status !== "active" && partner.rejection_reason && (
                    <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-foreground">
                      {partner.status === "draft" ? "Poprosiliśmy o poprawki: " : "Powód: "}
                      {partner.rejection_reason}
                    </p>
                  )}
                  <div className="space-y-0.5">
                    <p className="text-foreground">{priv?.legal_name ?? "—"}</p>
                    <p className="text-xs">
                      NIP {priv?.nip ?? "—"}
                      {priv?.regon ? ` · REGON ${priv.regon}` : ""}
                      {priv?.krs ? ` · KRS ${priv.krs}` : ""}
                    </p>
                    <p className="text-xs">
                      {[priv?.address_street, priv?.address_postal_code, priv?.address_city]
                        .filter(Boolean)
                        .join(", ") || "brak adresu"}
                    </p>
                    <p className="text-xs">
                      {priv?.contact_email ?? "—"}
                      {priv?.contact_phone ? ` · ${priv.contact_phone}` : ""}
                    </p>
                  </div>

                  {duplicateNipOf && (
                    <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-xs text-foreground">
                      Uwaga: ten sam NIP ma w GoMambo także: {duplicateNipOf}. Sprawdź, czy to ta sama
                      firma, zanim ją zweryfikujesz.
                    </p>
                  )}

                  {priv?.nip && (
                    <p className="text-xs">
                      Sprawdź w rejestrach:{" "}
                      <a
                        className="text-primary hover:underline"
                        href={`https://wyszukiwarkaregon.stat.gov.pl/appBIR/index.aspx`}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        REGON
                      </a>
                      {" · "}
                      <a
                        className="text-primary hover:underline"
                        href={`https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka/`}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        biała lista VAT
                      </a>
                      {" · "}
                      <a
                        className="text-primary hover:underline"
                        href={`https://prod.ceidg.gov.pl/ceidg/ceidg.public.ui/search.aspx`}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        CEIDG
                      </a>
                    </p>
                  )}

                  {/* OWN-7, Rafał's part: the panel only reminds, it cannot check a phone call. */}
                  {partner.status !== "active" && (
                    <p className="text-xs">
                      Przed weryfikacją zadzwoń na numer firmy z rejestru albo z wizytówki Google — nie
                      z formularza — i sprawdź, czy domena e-maila kontaktowego pasuje do firmy.
                    </p>
                  )}

                  <p className="text-xs">
                    Osoby w firmie:{" "}
                    {(partner.partner_members ?? [])
                      .map(
                        (m) =>
                          `${m.profiles?.full_name ?? "—"} (${
                            ROLE_LABELS[m.role as PartnerMemberRole] ?? m.role
                          })`
                      )
                      .join(", ") || "—"}
                    {" · "}
                    aut w systemie: {carsByPartner.get(partner.id) ?? 0}
                  </p>

                  {(partner.partner_documents ?? []).length > 0 ? (
                    <ul className="space-y-1">
                      {partner.partner_documents.map((doc) => (
                        <li key={doc.id} className="flex flex-wrap items-center gap-2 border-t pt-1">
                          <span className="text-foreground">
                            {partnerDocumentLabel(doc.kind)}
                            {doc.original_name ? ` — ${doc.original_name}` : ""}
                          </span>
                          {docUrls.has(doc.id) && (
                            <a
                              className="text-primary hover:underline"
                              href={docUrls.get(doc.id)}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              otwórz
                            </a>
                          )}
                          {doc.verified_at ? (
                            <Badge>Sprawdzony</Badge>
                          ) : (
                            <VerifyDocumentButton documentId={doc.id} />
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-destructive">
                      Brak dokumentów — poproś o odpis z KRS albo wydruk z CEIDG przed weryfikacją.
                    </p>
                  )}
                  {partner.status !== "active" &&
                    (partner.partner_documents ?? []).length > 0 &&
                    !hasVerifiedExtract && (
                      <p className="text-xs text-destructive">
                        Weryfikacja zablokowana: żaden odpis z KRS ani wydruk z CEIDG nie jest oznaczony
                        jako sprawdzony. Otwórz dokument, porównaj nazwę, NIP i adres z rejestrem i
                        kliknij „Oznacz jako sprawdzony”.
                      </p>
                    )}

                  {partner.status === "active" && listerId(partner.partner_members) && (
                    <Link
                      href={`/admin/cars/new?owner=${listerId(partner.partner_members)}`}
                      className={buttonVariants({ variant: "outline", size: "sm" })}
                    >
                      Dodaj auto do floty
                    </Link>
                  )}

                  <DecidePartner
                    partnerId={partner.id}
                    status={partner.status}
                    canActivate={hasVerifiedExtract}
                    duplicateNipOf={duplicateNipOf}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
