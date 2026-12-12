"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { closeContentReport, startContentReportReview } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { REPORT_DECISIONS, type ReportDecision } from "@/lib/content-report-rules";
import type { ContentReportStatus } from "@/types/database";

const CONNECTION_FAILED = "Nie udało się zapisać — sprawdź połączenie i spróbuj ponownie.";

export function ReportDecisionForm({
  reportId,
  status,
  hasEmail,
}: {
  reportId: string;
  status: ContentReportStatus;
  /** The reporter left an address: closing mails them the decision. */
  hasEmail: boolean;
}) {
  const [decision, setDecision] = useState<ReportDecision | "">("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const trimmedReason = reason.trim();

  // On an error the card is not refreshed, so the message stays next to it.
  function run(action: () => Promise<{ error: string | null }>) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.error) setError(result.error);
        else router.refresh();
      } catch {
        setError(CONNECTION_FAILED);
      }
    });
  }

  function handleClose() {
    if (!decision) {
      setError("Wybierz decyzję.");
      return;
    }
    if (!trimmedReason) {
      setError("Napisz uzasadnienie — zostanie w historii, a osoba zgłaszająca dostanie je w e-mailu.");
      return;
    }
    if (!confirm(`Zamknąć zgłoszenie?${hasEmail ? " Osoba zgłaszająca dostanie e-mail z decyzją." : ""}`)) {
      return;
    }
    run(() => closeContentReport(reportId, decision, trimmedReason, note));
  }

  return (
    <div className="space-y-3 border-t pt-3">
      {status === "new" && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isPending}
          onClick={() => run(() => startContentReportReview(reportId))}
        >
          Biorę do sprawdzenia
        </Button>
      )}

      <fieldset className="space-y-1.5" disabled={isPending}>
        <legend className="mb-1 text-sm font-medium text-foreground">Decyzja w sprawie zgłoszenia</legend>
        {(Object.keys(REPORT_DECISIONS) as ReportDecision[]).map((key) => (
          <label key={key} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name={`decision-${reportId}`}
              value={key}
              checked={decision === key}
              onChange={() => setDecision(key)}
              className="size-4"
            />
            {REPORT_DECISIONS[key].admin}
          </label>
        ))}
      </fieldset>

      <Textarea
        rows={3}
        value={reason}
        disabled={isPending}
        onChange={(e) => setReason(e.target.value)}
        placeholder={
          hasEmail
            ? "Uzasadnienie dla osoby zgłaszającej (wymagane) — dostanie je w e-mailu"
            : "Uzasadnienie decyzji (wymagane) — zostanie w historii; osoba zgłaszająca nie podała e-maila"
        }
      />
      <Input
        value={note}
        disabled={isPending}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notatka wewnętrzna (opcjonalnie, tylko dla nas)"
      />

      {error && <p className="text-sm text-destructive">{error}</p>}

      <Button
        type="button"
        size="sm"
        disabled={isPending || !decision || !trimmedReason}
        onClick={handleClose}
      >
        {isPending ? "Zapisywanie…" : `Zamknij zgłoszenie${hasEmail ? " i powiadom osobę zgłaszającą" : ""}`}
      </Button>
    </div>
  );
}
