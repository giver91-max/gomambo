"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PauseToggleButton } from "./cars/pause-toggle-button";
import { bulkDeleteCars, bulkSetCarStatus } from "./cars/[id]/edit/actions";
import { summarizeAvailableRanges } from "@/lib/availability-summary";
import { formatPriceZl } from "@/lib/money-format";
import { isIdentityWithdrawalPause } from "@/lib/identity-withdrawal";
import { VERIFICATION_PATH } from "@/lib/links";
import { isAwaitingOwnerStatement } from "@/app/admin/cars/approval-gate";
import type { CarStatus } from "@/types/database";

const AVAILABILITY_WINDOW_DAYS = 60;
const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

const statusLabel: Record<CarStatus, string> = {
  pending: "Oczekuje na zatwierdzenie",
  approved: "Zatwierdzone",
  rejected: "Odrzucone",
  paused: "Wstrzymane",
};

const statusVariant: Record<CarStatus, "secondary" | "default" | "destructive"> = {
  pending: "secondary",
  approved: "default",
  rejected: "destructive",
  paused: "secondary",
};

type FleetCar = {
  id: string;
  brand: string;
  model: string;
  year: number;
  city: string;
  price_per_day: number;
  status: CarStatus;
  rejection_reason: string | null;
};

/**
 * Why a car is paused (or was taken down), from the marker the database
 * keeps on it — one place, so a reason is never shown twice. The statement
 * (N3) first: that car only needs the owner's confirmation in the box at the
 * top. Rejections have their own line in the card.
 */
function StatusNote({ car }: { car: FleetCar }) {
  if (isAwaitingOwnerStatement(car)) {
    return (
      <p className="text-amber-600 dark:text-amber-500">
        Czeka na Twoje oświadczenie o prawie do wynajmu — potwierdź je w ramce „Potwierdź oświadczenie o
        prawie do wynajmu” na górze strony.
      </p>
    );
  }
  if (car.status === "paused" && isIdentityWithdrawalPause(car.rejection_reason)) {
    return (
      <p className="text-amber-600 dark:text-amber-500">
        {car.rejection_reason}{" "}
        <Link href={VERIFICATION_PATH} className="text-primary hover:underline">
          Zweryfikuj tożsamość →
        </Link>
      </p>
    );
  }
  if (car.status === "paused" && car.rejection_reason?.startsWith("Wstrzymane:")) {
    return <p className="text-amber-600 dark:text-amber-500">{car.rejection_reason}</p>;
  }
  if (car.status === "pending" && car.rejection_reason) {
    // Only GoMambo's takedown leaves a reason on a pending car (DSA).
    return (
      <p className="text-destructive">Zdjęte z katalogu do ponownej weryfikacji. Powód: {car.rejection_reason}</p>
    );
  }
  return null;
}

export function FleetCarList({
  cars,
  availabilityByCarId,
  missingDocumentsByCarId,
}: {
  cars: FleetCar[];
  availabilityByCarId: Record<string, string[]>;
  /** What each car still lacks, worded to follow "Uzupełnij" (see missingCarDocuments). */
  missingDocumentsByCarId: Record<string, string>;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function toggle(carId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(carId)) next.delete(carId);
      else next.add(carId);
      return next;
    });
  }

  function reportFailures(label: string, failed: { carId: string; error: string }[]) {
    if (failed.length === 0) {
      setError(null);
      setSelected(new Set());
      return;
    }
    setError(`${label}: nie udało się dla ${failed.length} aut — ${failed[0].error}`);
  }

  function handleBulkStatus(nextStatus: "approved" | "paused") {
    setError(null);
    startTransition(async () => {
      // Caught here: a dropped connection would otherwise rethrow into
      // Next's bare "Application error" screen.
      try {
        const result = await bulkSetCarStatus(Array.from(selected), nextStatus);
        if (!result) setError(CONNECTION_FAILED);
        else reportFailures(nextStatus === "paused" ? "Wstrzymanie" : "Wznowienie", result.failed);
      } catch (err) {
        console.error("bulk status", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  function handleBulkDelete() {
    if (!confirm(`Usunąć ${selected.size} zaznaczonych aut? Tej operacji nie można cofnąć.`)) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await bulkDeleteCars(Array.from(selected));
        if (!result) setError(CONNECTION_FAILED);
        else reportFailures("Usuwanie", result.failed);
      } catch (err) {
        console.error("bulk delete", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  return (
    <div className="space-y-4">
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
          <span className="text-sm font-medium">Zaznaczono: {selected.size}</span>
          <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={() => handleBulkStatus("paused")}>
            Wstrzymaj zaznaczone
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={() => handleBulkStatus("approved")}>
            Wznów zaznaczone
          </Button>
          <Button type="button" size="sm" variant="outline" className="text-destructive" disabled={isPending} onClick={handleBulkDelete}>
            Usuń zaznaczone
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={isPending} onClick={() => setSelected(new Set())}>
            Odznacz wszystko
          </Button>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="grid gap-4 sm:grid-cols-2">
        {cars.map((car) => (
          <Card key={car.id} className={selected.has(car.id) ? "border-primary" : undefined}>
            <CardHeader className="flex flex-row items-start justify-between space-y-0">
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={selected.has(car.id)}
                  onChange={() => toggle(car.id)}
                  aria-label={`Zaznacz ${car.brand} ${car.model}`}
                />
                <CardTitle className="text-base">
                  {car.brand} {car.model} ({car.year})
                </CardTitle>
              </div>
              {isAwaitingOwnerStatement(car) ? (
                <Badge variant="secondary">Czeka na Twoje potwierdzenie</Badge>
              ) : (
                <Badge variant={statusVariant[car.status]}>{statusLabel[car.status]}</Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>{car.city}</p>
              <p>{formatPriceZl(car.price_per_day)} / dzień</p>
              {missingDocumentsByCarId[car.id] && (
                // A car listed before the documents were required (0051)
                // waits for them, not for GoMambo — so say what to add.
                <p className="text-amber-600 dark:text-amber-500">
                  Uzupełnij {missingDocumentsByCarId[car.id]} — bez tego nie możemy dopuścić auta
                  do wynajmu.{" "}
                  <Link href={`/dashboard/cars/${car.id}/edit`} className="text-primary hover:underline">
                    Uzupełnij dane auta →
                  </Link>
                </p>
              )}
              {car.status === "rejected" && car.rejection_reason && (
                <p className="text-destructive">
                  Powód odrzucenia: {car.rejection_reason} — popraw auto w edycji i wyślij je
                  ponownie.
                </p>
              )}
              <StatusNote car={car} />
              {(car.status === "approved" || car.status === "paused") &&
                (() => {
                  const dates = availabilityByCarId[car.id] ?? [];
                  const { ranges, extraCount } = summarizeAvailableRanges(dates);
                  return ranges.length > 0 ? (
                    <p>
                      Dostępne: {ranges.join(", ")}
                      {extraCount > 0 ? ` +${extraCount} innych` : ""}
                    </p>
                  ) : (
                    <p className="text-amber-600 dark:text-amber-500">
                      Brak ustawionej dostępności w najbliższych {AVAILABILITY_WINDOW_DAYS} dniach
                    </p>
                  );
                })()}
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <Link href={`/dashboard/cars/${car.id}/edit`} className="inline-block text-sm text-primary hover:underline">
                  Edytuj →
                </Link>
                <Link href={`/auta/${car.id}`} className="inline-block text-sm text-primary hover:underline">
                  Podgląd ogłoszenia →
                </Link>
                <Link href={`/dashboard/cars/${car.id}/availability`} className="inline-block text-sm text-primary hover:underline">
                  {(availabilityByCarId[car.id]?.length ?? 0) > 0 ? "Zarządzaj dostępnością →" : "Ustaw dostępność →"}
                </Link>
                <Link href={`/dashboard/cars/new?duplicateFrom=${car.id}`} className="inline-block text-sm text-primary hover:underline">
                  Duplikuj to auto →
                </Link>
              </div>
              {/* "Wznów" cannot lift the statement marker — the box does. */}
              {(car.status === "approved" || car.status === "paused") && !isAwaitingOwnerStatement(car) && (
                <PauseToggleButton carId={car.id} status={car.status} />
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
