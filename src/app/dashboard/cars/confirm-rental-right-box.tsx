"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { confirmRentalRightAndPublish } from "./[id]/edit/actions";

const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

export type AwaitingStatementCar = {
  id: string;
  label: string;
  /**
   * What stops the confirmation for this car, worded to follow the label
   * ("uzupełnij numer rejestracyjny…", "polisa OC … wygasła…"); null when
   * only the statement is missing.
   */
  fix: string | null;
};

/**
 * The owner's rental-right statement for cars the database keeps paused
 * until they make it (N3, RENTAL_RIGHT_PENDING_REASON): a car GoMambo added
 * for them, or one of their own without the statement that was on its way
 * back into the catalogue. Neutral on purpose — it does not say who prepared
 * the listing. A car that still lacks documents gets the list and a link to
 * the edit form instead of the checkbox: confirming would only be refused.
 */
export function ConfirmRentalRightBox({
  cars,
  onEditPage = false,
}: {
  cars: AwaitingStatementCar[];
  /** Shown above the car's own edit form: no links back to it. */
  onEditPage?: boolean;
}) {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<{ text: string; failed: boolean }[]>([]);

  const ready = cars.filter((car) => !car.fix);
  const blocked = cars.filter((car) => car.fix);
  const one = cars.length === 1;
  const readyOne = ready.length === 1;

  function handleConfirm() {
    setError(null);
    setMessages([]);
    startTransition(async () => {
      try {
        const r = await confirmRentalRightAndPublish(
          ready.map((car) => car.id),
          checked
        );
        if (!r) {
          setError(CONNECTION_FAILED);
          return;
        }
        if (r.error) {
          setError(r.error);
          return;
        }
        const lines: { text: string; failed: boolean }[] = [];
        if (r.published.length > 0) {
          lines.push({
            text: r.catalogueOpen
              ? `Gotowe — opublikowano: ${r.published.length}. Auta są już widoczne dla najemców.`
              : `Gotowe — zatwierdzono: ${r.published.length}. Katalog dla najemców otworzymy wkrótce, auta pojawią się w nim automatycznie. Ustaw już teraz dni dostępności.`,
            failed: false,
          });
        }
        for (const text of r.held) lines.push({ text, failed: false });
        for (const text of r.failed) lines.push({ text, failed: true });
        setMessages(lines);
        setChecked(false);
        router.refresh();
      } catch (err) {
        console.error("confirm rental right", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  return (
    <div
      id="potwierdz-oswiadczenie"
      className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4 text-sm"
    >
      <p className="font-medium">Potwierdź oświadczenie o prawie do wynajmu</p>
      <p className="text-muted-foreground">
        {one
          ? "To auto trafi do katalogu dopiero po Twoim oświadczeniu, że możesz je wynajmować."
          : `Te auta (${cars.length}) trafią do katalogu dopiero po Twoim oświadczeniu, że możesz je wynajmować.`}
      </p>

      {ready.length > 0 && (
        <ul className="list-disc space-y-1 pl-5">
          {ready.map((car) => (
            <li key={car.id}>
              {onEditPage ? (
                car.label
              ) : (
                <Link href={`/dashboard/cars/${car.id}/edit`} className="text-primary hover:underline">
                  {car.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      {blocked.length > 0 && (
        <div className="space-y-1">
          <p className="text-amber-600 dark:text-amber-500">
            {blocked.length === 1
              ? "Zanim potwierdzisz oświadczenie, uzupełnij dane auta:"
              : "Zanim potwierdzisz oświadczenie, uzupełnij dane tych aut:"}
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {blocked.map((car) => (
              <li key={car.id}>
                {car.label} — {car.fix}.
                {!onEditPage && (
                  <>
                    {" "}
                    <Link href={`/dashboard/cars/${car.id}/edit`} className="text-primary hover:underline">
                      Przejdź do edycji →
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            {onEditPage
              ? "Uzupełnij dane w formularzu poniżej i zaznacz w nim oświadczenie — po zapisaniu auto trafi do weryfikacji GoMambo."
              : "Uzupełnij dane w edycji auta i zaznacz tam oświadczenie — po zapisaniu auto trafi do weryfikacji GoMambo."}
          </p>
        </div>
      )}

      {ready.length > 0 && (
        <>
          <p className="text-muted-foreground">
            Sprawdź zdjęcia, cenę i dane. Jeśli wszystko się zgadza, potwierdź oświadczenie —{" "}
            {readyOne ? "auto trafi" : "auta trafią"} do katalogu bez ponownego sprawdzania. Jeśli
            zmienisz w edycji zdjęcia, opis albo dokumenty, auto wróci do weryfikacji GoMambo (zmiana
            ceny tego nie robi).
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              disabled={isPending}
            />
            <span>
              {readyOne
                ? "Potwierdzam, że mogę wynajmować to auto — auto jest moje albo mam zgodę właściciela lub leasingodawcy na odpłatny wynajem."
                : "Potwierdzam, że mogę wynajmować te auta — są moje albo mam zgodę właściciela lub leasingodawcy na ich odpłatny wynajem."}
            </span>
          </label>
          <Button type="button" onClick={handleConfirm} disabled={!checked || isPending}>
            {isPending
              ? "Chwileczkę…"
              : readyOne
                ? "Potwierdź oświadczenie i opublikuj"
                : `Potwierdź oświadczenie i opublikuj (${ready.length})`}
          </Button>
        </>
      )}

      {error && <p className="text-destructive">{error}</p>}
      {messages.map((m, i) => (
        <p key={i} className={m.failed ? "text-destructive" : undefined}>
          {m.text}
        </p>
      ))}
    </div>
  );
}
