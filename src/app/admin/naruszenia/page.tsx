import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { BackButton } from "@/components/back-button";
import { formatDateTimePl } from "@/lib/calendar";
import {
  REPORT_CATEGORIES,
  REPORT_DECISIONS,
  REPORT_STATUS_LABELS,
  isGomamboUrl,
  reportReference,
  type ReportCategory,
} from "@/lib/content-report-rules";
import {
  AUTOMATION_LABELS,
  DECISION_TEXT,
  MODERATION_GROUNDS,
  isModerationGround,
  type ModerationDecisionKind,
} from "@/lib/moderation-statement";
import type { ContentReport, ModerationDecisionRow } from "@/types/database";
import { ReportDecisionForm } from "./report-decision-form";

// Service role, like /admin/zgloszenia: /admin/* is gated by the middleware
// and the admin layout, and the tables take no session writes at all (0054).
// The decisions about the reported content are made where that content is
// managed (cars, reviews, users, companies), with ?zgloszenie= in the link so
// the statement of reasons says it followed a report.

type View = "open" | "closed" | "decisions";

const TABS: { view: View; href: string; label: string }[] = [
  { view: "open", href: "/admin/naruszenia", label: "Otwarte" },
  { view: "closed", href: "/admin/naruszenia?widok=zamkniete", label: "Zamknięte" },
  { view: "decisions", href: "/admin/naruszenia?widok=decyzje", label: "Decyzje moderacyjne" },
];

function decisionTitle(decision: string): string {
  return decision in DECISION_TEXT ? DECISION_TEXT[decision as ModerationDecisionKind].decision : decision;
}

function categoryLabel(category: string): string {
  return category in REPORT_CATEGORIES ? REPORT_CATEGORIES[category as ReportCategory] : category;
}

export default async function AdminContentReportsPage({
  searchParams,
}: {
  searchParams: { widok?: string };
}) {
  const view: View =
    searchParams.widok === "zamkniete" ? "closed" : searchParams.widok === "decyzje" ? "decisions" : "open";
  const admin = createAdminClient();

  let reports: ContentReport[] = [];
  let decisions: ModerationDecisionRow[] = [];
  let loadFailed = false;

  if (view === "decisions") {
    const { data, error } = await admin
      .from("moderation_decisions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    loadFailed = !!error;
    decisions = data ?? [];
  } else {
    const { data, error } =
      view === "open"
        ? await admin
            .from("content_reports")
            .select("*")
            .in("status", ["new", "in_review"])
            .order("created_at", { ascending: true })
        : await admin
            .from("content_reports")
            .select("*")
            .eq("status", "closed")
            .order("decided_at", { ascending: false })
            .limit(200);
    loadFailed = !!error;
    reports = data ?? [];
  }

  // Decisions about the content taken after each report (…&zgloszenie=…).
  const followUps = new Map<string, ModerationDecisionRow[]>();
  if (reports.length > 0) {
    const { data } = await admin
      .from("moderation_decisions")
      .select("*")
      .in(
        "content_report_id",
        reports.map((r) => r.id)
      )
      .order("created_at", { ascending: true });
    for (const d of data ?? []) {
      if (!d.content_report_id) continue;
      followUps.set(d.content_report_id, [...(followUps.get(d.content_report_id) ?? []), d]);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackButton />
      <div className="space-y-1">
        <h1 className="text-2xl font-bold">Zgłoszenia naruszeń (DSA)</h1>
        <p className="text-sm text-muted-foreground">
          Zgłoszenia z formularza /zglos-naruszenie. Rozpatrz je bez zbędnej zwłoki: najpierw decyzja
          wobec treści (autor dostaje uzasadnienie), potem zamknięcie zgłoszenia (osoba zgłaszająca
          dostaje e-mail z decyzją).
        </p>
      </div>

      <div className="flex gap-2 border-b">
        {TABS.map((tab) => (
          <Link
            key={tab.view}
            href={tab.href}
            className={`px-3 py-2 text-sm ${view === tab.view ? "border-b-2 border-primary font-medium" : "text-muted-foreground"}`}
          >
            {tab.label}
          </Link>
        ))}
      </div>

      {loadFailed && (
        <p className="text-sm text-destructive">
          Nie udało się wczytać listy. Odśwież stronę za chwilę.
        </p>
      )}

      {view === "decisions" ? (
        decisions.length === 0 ? (
          !loadFailed && <p className="text-sm text-muted-foreground">Brak zapisanych decyzji.</p>
        ) : (
          <div className="space-y-3">
            {decisions.map((d) => (
              <DecisionCard key={d.id} decision={d} />
            ))}
          </div>
        )
      ) : reports.length === 0 ? (
        !loadFailed && (
          <p className="text-sm text-muted-foreground">
            {view === "closed" ? "Brak zamkniętych zgłoszeń." : "Brak otwartych zgłoszeń."}
          </p>
        )
      ) : (
        <div className="space-y-4">
          {reports.map((report) => (
            <ReportCard key={report.id} report={report} followUps={followUps.get(report.id) ?? []} />
          ))}
        </div>
      )}
    </div>
  );
}

function ReportCard({ report, followUps }: { report: ContentReport; followUps: ModerationDecisionRow[] }) {
  const reference = reportReference(report.id);
  // The report number travels with the link, so a decision taken there is
  // recorded as following this report and says so in its statement.
  const actions: { href: string; label: string }[] = [];
  if (report.target_id) {
    if (report.target_type === "car") {
      actions.push({
        href: `/admin/cars?id=${report.target_id}&zgloszenie=${report.id}`,
        label: "Otwórz auto (odrzuć, zdejmij z katalogu, usuń) →",
      });
    } else if (report.target_type === "review") {
      actions.push({
        href: `/admin/reviews?id=${report.target_id}&zgloszenie=${report.id}`,
        label: "Otwórz opinię (ukryj) →",
      });
    } else if (report.target_type === "profile") {
      actions.push({ href: `/admin/users/${report.target_id}?zgloszenie=${report.id}`, label: "Otwórz konto →" });
    } else if (report.target_type === "partner") {
      actions.push({ href: "/admin/partnerzy", label: "Otwórz wypożyczalnie →" });
    }
  }
  if (report.target_owner_id && !(report.target_type === "profile" && report.target_owner_id === report.target_id)) {
    actions.push({
      href: `/admin/users/${report.target_owner_id}?zgloszenie=${report.id}`,
      label: "Konto autora treści →",
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{report.target_label}</CardTitle>
        <div className="flex flex-wrap justify-end gap-1">
          <Badge variant={report.status === "new" ? "default" : "secondary"}>
            {REPORT_STATUS_LABELS[report.status]}
          </Badge>
          <Badge variant="outline">{categoryLabel(report.category)}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>
          Zgłoszono {formatDateTimePl(report.created_at)} · nr {reference}
        </p>
        <p>
          Osoba zgłaszająca: {report.reporter_name || "bez imienia"} ·{" "}
          {report.reporter_email || "bez e-maila (nie wyślemy decyzji)"}
          {report.reporter_id && (
            <>
              {" "}
              ·{" "}
              <Link href={`/admin/users/${report.reporter_id}`} className="text-primary hover:underline">
                konto →
              </Link>
            </>
          )}
        </p>
        <p>
          Potwierdzenie odbioru:{" "}
          {report.receipt_sent_at
            ? `wysłane ${formatDateTimePl(report.receipt_sent_at)}`
            : report.receipt_skipped_at
              ? `wstrzymane przez limit wysyłki (${formatDateTimePl(report.receipt_skipped_at)}) — w razie potrzeby odpowiedz ręcznie`
              : "nie wysłano"}
        </p>
        {report.target_url && (
          <p className="break-all">
            Link:{" "}
            {/* Only links into GoMambo are clickable: "other" reports carry a URL typed by anyone. */}
            {isGomamboUrl(report.target_url) ? (
              <a href={report.target_url} className="text-primary hover:underline" rel="noreferrer">
                {report.target_url}
              </a>
            ) : (
              report.target_url
            )}
          </p>
        )}
        {report.target_snapshot && (
          <div className="space-y-1">
            <p className="font-medium text-foreground">Treść w chwili zgłoszenia:</p>
            <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-foreground">
              {report.target_snapshot}
            </p>
          </div>
        )}
        <div className="space-y-1">
          <p className="font-medium text-foreground">Uzasadnienie osoby zgłaszającej:</p>
          <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-foreground">
            {report.explanation}
          </p>
        </div>

        {actions.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {actions.map((a) => (
              <Link key={a.href} href={a.href} className="text-primary hover:underline">
                {a.label}
              </Link>
            ))}
          </div>
        )}

        {followUps.length > 0 && (
          <ul className="space-y-0.5">
            {followUps.map((d) => (
              <li key={d.id}>
                Decyzje po tym zgłoszeniu: {decisionTitle(d.decision)} ({formatDateTimePl(d.created_at)})
              </li>
            ))}
          </ul>
        )}

        {report.status === "closed" ? (
          <div className="space-y-1 border-t pt-3">
            <p className="text-foreground">
              Decyzja: {report.decision ? REPORT_DECISIONS[report.decision].admin : "—"}
              {report.decided_at ? ` · ${formatDateTimePl(report.decided_at)}` : ""}
            </p>
            {report.decision_reason && <p className="whitespace-pre-wrap">{report.decision_reason}</p>}
            {report.admin_note && (
              <p className="text-xs">
                <strong className="text-foreground">Notatka (tylko dla nas):</strong> {report.admin_note}
              </p>
            )}
            <p className="text-xs">
              E-mail z decyzją:{" "}
              {report.decision_sent_at ? `wysłany ${formatDateTimePl(report.decision_sent_at)}` : "nie wysłano"}
            </p>
          </div>
        ) : (
          <ReportDecisionForm reportId={report.id} status={report.status} hasEmail={!!report.reporter_email} />
        )}
      </CardContent>
    </Card>
  );
}

function DecisionCard({ decision: d }: { decision: ModerationDecisionRow }) {
  return (
    <Card>
      <CardContent className="space-y-1 py-4 text-sm text-muted-foreground">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-medium text-foreground">{decisionTitle(d.decision)}</p>
          <p className="text-xs">{formatDateTimePl(d.created_at)}</p>
        </div>
        <p className="text-foreground">{d.target_label}</p>
        <p>Podstawa: {isModerationGround(d.ground) ? MODERATION_GROUNDS[d.ground].label : d.ground}</p>
        <p>Sposób: {AUTOMATION_LABELS[d.automation]}</p>
        <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-foreground">{d.facts}</p>
        {d.content_report_id && <p>Po zgłoszeniu nr {reportReference(d.content_report_id)}</p>}
        {d.affected_user_id && d.decision !== "account_deleted" && (
          <Link href={`/admin/users/${d.affected_user_id}`} className="text-primary hover:underline">
            Konto →
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
