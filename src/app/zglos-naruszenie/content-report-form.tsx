"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { submitContentReport, type ContentReportState } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getRecaptchaToken } from "@/lib/recaptcha-client";
import {
  EMAIL_MAX,
  EXPLANATION_MAX,
  EXPLANATION_MIN,
  NAME_MAX,
  REPORT_CATEGORIES,
  URL_MAX,
  type ReportCategory,
  type ReportTargetType,
} from "@/lib/content-report-rules";
import { OPERATOR_ADDRESS, OPERATOR_NAME } from "@/lib/site";

const initialState: ContentReportState = { error: null };

const RECEIPT_TEXT: Record<NonNullable<ContentReportState["receipt"]>, string> = {
  sent: "Potwierdzenie wysłaliśmy na podany adres e-mail. Na ten sam adres przyślemy informację o decyzji.",
  failed:
    "Nie udało się wysłać potwierdzenia na podany adres, ale zgłoszenie do nas dotarło. O decyzji spróbujemy poinformować Cię mailem.",
  none: "Nie podano adresu e-mail, więc nie wyślemy potwierdzenia ani informacji o decyzji — zgłoszenie i tak sprawdzimy.",
  duplicate: "To zgłoszenie już do nas dotarło i czeka na rozpatrzenie — nie trzeba wysyłać go ponownie.",
  skipped:
    "Zgłoszenie do nas dotarło i je sprawdzimy. Potwierdzenia mailem tym razem nie wysłaliśmy, bo na ten adres lub ogólnie poszło ostatnio wiele takich wiadomości — zapisz numer zgłoszenia powyżej. O decyzji poinformujemy na podany adres.",
};

export function ContentReportForm({
  targetType,
  targetId,
  targetLabel,
  defaultName,
  defaultEmail,
}: {
  targetType: ReportTargetType;
  targetId: string;
  /** Set when the page found the content: shown instead of the link field. */
  targetLabel: string | null;
  defaultName: string;
  defaultEmail: string;
}) {
  const [state, setState] = useState<ContentReportState>(initialState);
  const [isPending, startTransition] = useTransition();

  if (state.success) {
    return (
      <div className="space-y-2 rounded-lg border p-4 text-sm">
        <p className="font-medium">
          Dziękujemy — zgłoszenie dotarło do GoMambo{state.reference ? ` (nr ${state.reference})` : ""}.
        </p>
        <p className="text-muted-foreground">{RECEIPT_TEXT[state.receipt ?? "none"]}</p>
      </div>
    );
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      try {
        const token = await getRecaptchaToken("content_report");
        formData.set("recaptchaToken", token ?? "");
        setState(await submitContentReport(initialState, formData));
      } catch {
        setState({ error: "Nie udało się wysłać zgłoszenia — sprawdź połączenie i spróbuj ponownie." });
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <input type="hidden" name="typ" value={targetType} />
      <input type="hidden" name="id" value={targetId} />
      <input
        type="text"
        name="website"
        className="hidden"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
      />

      {targetLabel ? (
        <div className="rounded-lg border bg-muted/40 p-3 text-sm">
          Zgłaszasz: <strong>{targetLabel}</strong>
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="contentUrl">Link do treści (jeśli ma adres)</Label>
          <Input id="contentUrl" name="contentUrl" type="url" maxLength={URL_MAX} />
          <p className="text-xs text-muted-foreground">
            Np. https://www.gomambo.pl/auta/… albo adres rozmowy z panelu. Jeśli treść nie ma adresu,
            opisz w uzasadnieniu, gdzie ją widać.
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="category">Czego dotyczy zgłoszenie?</Label>
        <select
          id="category"
          name="category"
          required
          defaultValue=""
          className="h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <option value="">Wybierz…</option>
          {(Object.keys(REPORT_CATEGORIES) as ReportCategory[]).map((key) => (
            <option key={key} value={key}>
              {REPORT_CATEGORIES[key]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="explanation">Dlaczego ta treść narusza prawo lub Regulamin?</Label>
        <Textarea
          id="explanation"
          name="explanation"
          rows={6}
          required
          minLength={EXPLANATION_MIN}
          maxLength={EXPLANATION_MAX}
          placeholder="Opisz konkretnie, co jest nie tak — np. które zdjęcie lub zdanie, jaki przepis albo czyje prawa narusza."
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="reporterName">Imię i nazwisko (opcjonalnie)</Label>
        <Input
          id="reporterName"
          name="reporterName"
          defaultValue={defaultName}
          maxLength={NAME_MAX}
          autoComplete="name"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="reporterEmail">E-mail (opcjonalnie)</Label>
        <Input
          id="reporterEmail"
          name="reporterEmail"
          type="email"
          defaultValue={defaultEmail}
          maxLength={EMAIL_MAX}
          autoComplete="email"
        />
        <p className="text-xs text-muted-foreground">
          Na ten adres wyślemy potwierdzenie i informację o decyzji. Bez adresu e-mail nie będziemy
          mogli się z Tobą skontaktować.
        </p>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm">
        <input type="checkbox" name="goodFaith" required className="mt-0.5 size-4 shrink-0" />
        <span>
          Oświadczam w dobrej wierze, że informacje i zarzuty w tym zgłoszeniu są prawdziwe i
          kompletne.
        </span>
      </label>

      <p className="text-xs text-muted-foreground">
        Administratorem danych podanych w zgłoszeniu jest {OPERATOR_NAME}, {OPERATOR_ADDRESS}.
        Przetwarzamy je, żeby rozpatrzyć zgłoszenie i poinformować Cię o decyzji (obowiązek z art. 16
        rozporządzenia DSA), oraz przechowujemy na wypadek sporu. Nie przekażemy ich osobie, której
        dotyczy zgłoszenie, chyba że będzie to niezbędne do rozpatrzenia sprawy albo wymagane przez
        prawo. Więcej w{" "}
        <Link href="/polityka-prywatnosci" className="underline hover:text-foreground">
          Polityce prywatności
        </Link>
        .
      </p>

      {state.error && <p className="text-sm text-destructive">{state.error}</p>}

      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Wysyłanie…" : "Wyślij zgłoszenie"}
      </Button>
    </form>
  );
}
