"use client";

import { useState } from "react";
import { useFormState } from "react-dom";
import { updateCarDetails, type EditCarState } from "./actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SubmitButton } from "@/components/submit-button";
import {
  CANCELLATION_POLICY_DESCRIPTIONS,
  CANCELLATION_POLICY_LABELS,
  FUEL_POLICY_DESCRIPTIONS,
  FUEL_POLICY_LABELS,
  FUEL_TYPE_LABELS,
  TRANSMISSION_LABELS,
  VEHICLE_TYPE_LABELS,
} from "@/lib/car-options";
import type {
  CancellationPolicy,
  Car,
  FuelPolicy,
  FuelType,
  Transmission,
  VehicleType,
} from "@/types/database";
import { DEPOSIT_REQUEST_LEAD_DAYS, DEPOSIT_REVIEW_DAYS } from "@/lib/deposit";

const initialState: EditCarState = { error: null };
const SAVE_FAILED: EditCarState = {
  error:
    "Nie udało się zapisać zmian — sprawdź połączenie z internetem i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.",
};
const selectClassName =
  "h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function EditCarForm({
  car,
  registrationNumber,
  documents,
  editingAsAdmin,
}: {
  car: Car;
  // Lives in car_private, not on the listing row (migration 0037).
  registrationNumber: string | null;
  // Also car_private (0051).
  documents: {
    insurance_valid_until: string | null;
    inspection_valid_until: string | null;
    rental_right_confirmed_at: string | null;
  };
  editingAsAdmin: boolean;
}) {
  // Wrapped, not passed straight in: a dropped connection or a page left
  // open across a deploy makes the action throw (React then swaps the page
  // for Next's bare "Application error") or come back empty. Either way the
  // owner gets a message and keeps the form.
  const [state, formAction] = useFormState(
    async (prevState: EditCarState, formData: FormData): Promise<EditCarState> => {
      try {
        return (await updateCarDetails(car.id, prevState, formData)) ?? SAVE_FAILED;
      } catch (err) {
        console.error("edit car form", err);
        return SAVE_FAILED;
      }
    },
    initialState
  );
  const [deliveryAvailable, setDeliveryAvailable] = useState(car.delivery_available);

  return (
    <form action={formAction} className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="brand">Marka</Label>
          <Input id="brand" name="brand" required defaultValue={car.brand} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="model">Model</Label>
          <Input id="model" name="model" required defaultValue={car.model} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="year">Rok produkcji</Label>
          <Input
            id="year"
            name="year"
            type="number"
            required
            min={1990}
            max={new Date().getFullYear() + 1}
            defaultValue={car.year}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="price_per_day">Cena / dzień (zł)</Label>
          <Input
            id="price_per_day"
            name="price_per_day"
            type="number"
            step="1"
            min={1}
            required
            defaultValue={car.price_per_day}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="city">Miasto</Label>
        <Input id="city" name="city" required defaultValue={car.city} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="vehicle_type">Typ pojazdu</Label>
          <select
            id="vehicle_type"
            name="vehicle_type"
            required
            defaultValue={car.vehicle_type ?? ""}
            className={selectClassName}
          >
            <option value="" disabled>
              Wybierz typ
            </option>
            {(Object.entries(VEHICLE_TYPE_LABELS) as [VehicleType, string][]).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              )
            )}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="fuel_type">Rodzaj paliwa</Label>
          <select
            id="fuel_type"
            name="fuel_type"
            required
            defaultValue={car.fuel_type ?? ""}
            className={selectClassName}
          >
            <option value="" disabled>
              Wybierz paliwo
            </option>
            {(Object.entries(FUEL_TYPE_LABELS) as [FuelType, string][]).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="transmission">Skrzynia biegów</Label>
          <select
            id="transmission"
            name="transmission"
            required
            defaultValue={car.transmission ?? ""}
            className={selectClassName}
          >
            <option value="" disabled>
              Wybierz skrzynię
            </option>
            {(Object.entries(TRANSMISSION_LABELS) as [Transmission, string][]).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              )
            )}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="seats">Liczba miejsc</Label>
          <Input
            id="seats"
            name="seats"
            type="number"
            min={1}
            max={9}
            required
            defaultValue={car.seats ?? ""}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mileage_limit_km">Limit km / dzień (opcjonalnie)</Label>
          <Input
            id="mileage_limit_km"
            name="mileage_limit_km"
            type="number"
            min={1}
            placeholder="bez limitu"
            defaultValue={car.mileage_limit_km ?? ""}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="mileage_overage_fee_per_km">Opłata za km ponad limit (zł, opcjonalnie)</Label>
          <Input
            id="mileage_overage_fee_per_km"
            name="mileage_overage_fee_per_km"
            type="number"
            step="0.01"
            min={0}
            placeholder="np. 1.50"
            defaultValue={car.mileage_overage_fee_per_km ?? ""}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="price_per_month">Cena / miesiąc (zł, opcjonalnie)</Label>
          <Input
            id="price_per_month"
            name="price_per_month"
            type="number"
            step="1"
            min={1}
            placeholder="np. 2400"
            defaultValue={car.price_per_month ?? ""}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="security_deposit_amount">Kaucja zabezpieczająca (zł, opcjonalnie)</Label>
          <Input
            id="security_deposit_amount"
            name="security_deposit_amount"
            type="number"
            step="1"
            min={0}
            placeholder="np. 500"
            defaultValue={car.security_deposit_amount ?? ""}
          />
          <p className="text-xs text-muted-foreground">
            Najemca wpłaca kaucję {DEPOSIT_REQUEST_LEAD_DAYS} dni przed odbiorem (karta lub BLIK).
            GoMambo przechowuje ją do rozliczenia. Zwracamy ją po Twoim potwierdzeniu albo
            automatycznie {DEPOSIT_REVIEW_DAYS} dni po zwrocie, chyba że wcześniej zatrzymasz część
            na szkodę. Opłatę za obsługę kaucji płaci najemca — nie pomniejsza ona kaucji.
          </p>
          <p className="text-xs text-muted-foreground">
            Zmiana kaucji dotyczy nowych rezerwacji — potwierdzone zostają przy kwocie, którą
            najemca widział przy rezerwacji.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="fuel_policy">Polityka paliwa</Label>
          <select
            id="fuel_policy"
            name="fuel_policy"
            required
            defaultValue={car.fuel_policy ?? "full_to_full"}
            className={selectClassName}
          >
            {(Object.entries(FUEL_POLICY_LABELS) as [FuelPolicy, string][]).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label} — {FUEL_POLICY_DESCRIPTIONS[value]}
                </option>
              )
            )}
          </select>
        </div>
      </div>

      <div className="space-y-2 rounded-lg border p-3">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            name="delivery_available"
            value="true"
            checked={deliveryAvailable}
            onChange={(e) => setDeliveryAvailable(e.target.checked)}
            className="size-4"
          />
          Oferuję dowóz auta
        </label>
        {deliveryAvailable && (
          <Input
            name="delivery_info"
            placeholder="np. Dowóz w promieniu 20 km za 50 zł, na lotnisko za 100 zł"
            defaultValue={car.delivery_info ?? ""}
          />
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="cancellation_policy">Polityka anulowania</Label>
        <select
          id="cancellation_policy"
          name="cancellation_policy"
          defaultValue={car.cancellation_policy}
          className={selectClassName}
        >
          {(Object.entries(CANCELLATION_POLICY_LABELS) as [CancellationPolicy, string][]).map(
            ([value, label]) => (
              <option key={value} value={value}>
                {label} — {CANCELLATION_POLICY_DESCRIPTIONS[value]}
              </option>
            )
          )}
        </select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="registration_number">Numer rejestracyjny</Label>
        <Input
          id="registration_number"
          name="registration_number"
          required
          defaultValue={registrationNumber ?? ""}
          placeholder="WX 12345"
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="insurance_valid_until">Polisa OC ważna do</Label>
          <Input
            id="insurance_valid_until"
            name="insurance_valid_until"
            type="date"
            required={!editingAsAdmin}
            defaultValue={documents.insurance_valid_until ?? ""}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="inspection_valid_until">Badanie techniczne ważne do</Label>
          <Input
            id="inspection_valid_until"
            name="inspection_valid_until"
            type="date"
            required={!editingAsAdmin}
            defaultValue={documents.inspection_valid_until ?? ""}
          />
        </div>
      </div>
      {!documents.insurance_valid_until && !editingAsAdmin && (
        <p className="-mt-2 text-xs text-muted-foreground">
          Uzupełnij daty z polisy i dowodu rejestracyjnego — przypomnimy przed ich końcem.
        </p>
      )}

      {!editingAsAdmin && !documents.rental_right_confirmed_at && (
        <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
          <input type="checkbox" name="rental_right" required className="mt-0.5 size-4 shrink-0" />
          <span>
            Potwierdzam, że mogę wynajmować to auto — auto jest moje albo mam zgodę właściciela
            lub leasingodawcy na odpłatny wynajem.
          </span>
        </label>
      )}

      <div className="space-y-2">
        <Label htmlFor="description">Opis (opcjonalnie)</Label>
        <Textarea
          id="description"
          name="description"
          rows={4}
          defaultValue={car.description ?? ""}
        />
      </div>

      {state.error && <p className="text-sm text-destructive">{state.error}</p>}
      {/* Whether the save sent the car back to review is the database's call
          (0054): content does, prices and the other terms do not. */}
      {state.success && !state.error && (
        <p
          className={
            state.backToReview || state.notice
              ? "rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-400"
              : "text-sm text-muted-foreground"
          }
        >
          {state.notice
            ? state.notice
            : state.backToReview
              ? "Zapisano zmiany. Auto wróciło do sprawdzenia przez GoMambo, bo zmieniły się dane, które sprawdzamy przed publikacją. Do czasu ponownego zatwierdzenia nie będzie widoczne w katalogu — damy znać mailem."
              : state.stayedApproved
                ? "Zapisano zmiany. Ogłoszenie nie wymaga ponownego sprawdzenia."
                : "Zapisano zmiany."}
        </p>
      )}

      <SubmitButton>Zapisz zmiany</SubmitButton>
    </form>
  );
}
