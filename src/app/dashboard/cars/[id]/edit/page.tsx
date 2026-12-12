import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { sessionPassesMfa } from "@/lib/admin-guard";
import { EditCarForm } from "./edit-car-form";
import { PhotoManager } from "./photo-manager";
import { InsuranceManager } from "./insurance-manager";
import { DeleteCarButton } from "./delete-car-button";
import { ResubmitCarButton } from "./resubmit-car-button";
import { joinPolishList, missingCarDocuments, rentalRightConfirmBlocker } from "@/lib/car-form";
import { getVerificationStatus } from "@/lib/verification-gate";
import { countPartnerDocuments, getPartnerContext } from "@/lib/partner";
import { isAwaitingOwnerStatement, ownerSideReadyForReview } from "@/app/admin/cars/approval-gate";
import { VERIFICATION_PATH } from "@/lib/links";
import { ConfirmRentalRightBox } from "../../confirm-rental-right-box";

export default async function EditCarPage({
  params,
}: {
  params: { id: string };
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const [{ data: car }, { data: profile }] = await Promise.all([
    supabase
      .from("cars")
      .select(
        "*, car_images(id, storage_path, position), car_private(registration_number, insurance_document_path, insurance_valid_until, inspection_valid_until, rental_right_confirmed_at)"
      )
      .eq("id", params.id)
      .single(),
    supabase.from("profiles").select("role").eq("id", user.id).single(),
  ]);

  if (!car) {
    notFound();
  }
  // As in the actions: admin powers only with two-step verification passed.
  const isAdmin = profile?.role === "admin" && (await sessionPassesMfa(supabase, user));
  const isOwner = car.owner_id === user.id;
  if (!isOwner && !isAdmin) {
    redirect("/dashboard");
  }
  const viewingAsAdmin = isAdmin && !isOwner;

  const images = (car.car_images ?? [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((img) => ({
      id: img.id,
      storagePath: img.storage_path,
      url: supabase.storage.from("car-images").getPublicUrl(img.storage_path).data.publicUrl,
    }));

  let insuranceUrl: string | null = null;
  // registration_number / insurance_document_path moved off the public
  // listing row into car_private (0037) — readable here only because RLS on
  // that table admits the owner and an admin.
  const carPrivate = (car.car_private ?? null) as unknown as {
    registration_number: string | null;
    insurance_document_path: string | null;
    insurance_valid_until: string | null;
    inspection_valid_until: string | null;
    rental_right_confirmed_at: string | null;
  } | null;

  if (carPrivate?.insurance_document_path) {
    const { data: signed } = await supabase.storage
      .from("car-insurance")
      .createSignedUrl(carPrivate.insurance_document_path, 60 * 5);
    insuranceUrl = signed?.signedUrl ?? null;
  }
  const insuranceIsPdf =
    carPrivate?.insurance_document_path?.toLowerCase().endsWith(".pdf") ?? false;
  // The car waits for its owner's rental-right statement (N3): the confirm
  // box asks for it, so the "Uzupełnij" banner leaves it out.
  const awaitingStatement = isOwner && isAwaitingOwnerStatement(car);
  // Cars listed before 0051 have none of this; their owners used to be told
  // only "Auto czeka na weryfikację" while GoMambo waited for the documents.
  const missingDocuments = missingCarDocuments(carPrivate, { statementAwaitedInPanel: awaitingStatement });

  // A pending car with every document is GoMambo's to review only if its
  // owner side is ready too (approval-gate.ts): until then "Zatwierdź" stays
  // greyed out and the promised mail would never come. Only asked when that
  // banner is about to be shown.
  let ownerReady = true;
  let partnerForCar: Awaited<ReturnType<typeof getPartnerContext>> = null;
  if (car.status === "pending" && isOwner && missingDocuments.length === 0) {
    if (car.partner_id) {
      partnerForCar = await getPartnerContext(supabase, user.id);
      ownerReady = ownerSideReadyForReview({
        carPartnerId: car.partner_id,
        partner: partnerForCar,
        partnerDocumentCount: partnerForCar
          ? await countPartnerDocuments(supabase, partnerForCar.partnerId)
          : 0,
        ownerVerification: null,
      });
    } else {
      const { status } = await getVerificationStatus(supabase, user.id);
      ownerReady = ownerSideReadyForReview({
        carPartnerId: null,
        partner: null,
        partnerDocumentCount: 0,
        ownerVerification: status,
      });
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link
            href={viewingAsAdmin ? "/admin/cars" : "/dashboard"}
            className="text-sm text-muted-foreground hover:underline"
          >
            {viewingAsAdmin ? "← Samochody" : "← Moje auta"}
          </Link>
          <h1 className="mt-1 text-2xl font-bold">
            Edytuj auto — {car.brand} {car.model}
          </h1>
        </div>
        <DeleteCarButton
          carId={car.id}
          redirectTo={viewingAsAdmin ? "/admin/cars" : undefined}
          moderation={viewingAsAdmin ? { contentReportId: null } : undefined}
        />
      </div>

      {awaitingStatement && (
        <ConfirmRentalRightBox
          cars={[
            {
              id: car.id,
              label: `${car.brand} ${car.model} (${car.year})`,
              fix: rentalRightConfirmBlocker(carPrivate),
            },
          ]}
          onEditPage
        />
      )}

      {car.status === "rejected" && isOwner && (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="font-medium">To ogłoszenie zostało odrzucone.</p>
          {car.rejection_reason && (
            <p className="text-muted-foreground">Powód: {car.rejection_reason}</p>
          )}
          <p className="text-muted-foreground">
            Popraw zdjęcia, polisę albo dane poniżej, a potem wyślij auto do ponownej weryfikacji.
          </p>
          <ResubmitCarButton carId={car.id} />
        </div>
      )}

      {/* A reason on a pending car is only ever GoMambo's takedown (DSA): the
          database clears it on every other way into review. */}
      {car.status === "pending" && isOwner && car.rejection_reason && (
        <div className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="font-medium">GoMambo zdjęło to ogłoszenie z katalogu do ponownej weryfikacji.</p>
          <p className="text-muted-foreground">Powód: {car.rejection_reason}</p>
          <p className="text-muted-foreground">
            Szczegóły i informację, jak się odwołać, wysłaliśmy e-mailem. Po poprawkach sprawdzimy
            ogłoszenie ponownie.
          </p>
        </div>
      )}

      {car.status === "pending" && isOwner && missingDocuments.length === 0 && ownerReady && (
        <p className="rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
          Auto czeka na weryfikację GoMambo — damy znać mailem, gdy je sprawdzimy.
        </p>
      )}

      {car.status === "pending" && isOwner && missingDocuments.length === 0 && !ownerReady && (
        <div className="space-y-2 rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-400">
          {car.partner_id ? (
            <>
              <p>
                {partnerForCar?.status === "draft"
                  ? "Auto sprawdzimy po weryfikacji wypożyczalni — prosimy o poprawki danych firmy."
                  : partnerForCar?.status === "pending"
                    ? "Auto sprawdzimy po weryfikacji wypożyczalni — dodaj odpis z CEIDG lub KRS w panelu firmy, bez niego nie zaczniemy weryfikacji."
                    : "Auto sprawdzimy, gdy wypożyczalnia będzie aktywna w GoMambo — szczegóły w panelu firmy."}
              </p>
              <Link href="/dashboard/firma" className="font-medium underline underline-offset-4">
                Przejdź do panelu firmy →
              </Link>
            </>
          ) : (
            <>
              <p>
                Dane auta są kompletne. Auto sprawdzimy, gdy zweryfikujesz tożsamość — prawo jazdy
                i selfie, kilka minut.
              </p>
              <Link href={VERIFICATION_PATH} className="font-medium underline underline-offset-4">
                Zweryfikuj tożsamość →
              </Link>
            </>
          )}
        </div>
      )}

      {isOwner && missingDocuments.length > 0 && (
        <p className="rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-400">
          Uzupełnij {joinPolishList(missingDocuments)} — bez tego nie możemy dopuścić auta do
          wynajmu. Polisę dodasz w sekcji „Polisa OC”, a numer, daty i oświadczenie w sekcji „Dane
          auta” poniżej.
        </p>
      )}

      {/* What sends a car back to review is the database's rule (OWN-12, 0054):
          this lists the same columns. */}
      {(car.status === "approved" || car.status === "paused") && !isAdmin && !awaitingStatement && (
        <p className="rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-400">
          To auto jest zatwierdzone. Cenę za dzień i za miesiąc, kaucję, limit kilometrów, opłatę za
          kilometr ponad limit, politykę paliwa i anulowania oraz dostępność zmienisz bez ponownego
          sprawdzenia. Zmiana zdjęć, polisy OC, numeru rejestracyjnego, dat ważności OC lub przeglądu
          albo pozostałych danych auta (np. marki, modelu, miasta, opisu, dowozu) cofnie ogłoszenie do
          sprawdzenia przez GoMambo — do czasu ponownego zatwierdzenia nie będzie widoczne w katalogu.
        </p>
      )}

      <div className="space-y-3">
        <h2 className="font-semibold">Zdjęcia</h2>
        <PhotoManager carId={car.id} images={images} />
      </div>

      <div className="space-y-3">
        <h2 className="font-semibold">Polisa OC</h2>
        <InsuranceManager
          carId={car.id}
          ownerId={car.owner_id}
          initialUrl={insuranceUrl}
          initialIsPdf={insuranceIsPdf}
        />
      </div>

      <div className="space-y-3">
        <h2 className="font-semibold">Dane auta</h2>
        <EditCarForm
          car={car}
          registrationNumber={carPrivate?.registration_number ?? null}
          documents={{
            insurance_valid_until: carPrivate?.insurance_valid_until ?? null,
            inspection_valid_until: carPrivate?.inspection_valid_until ?? null,
            rental_right_confirmed_at: carPrivate?.rental_right_confirmed_at ?? null,
          }}
          editingAsAdmin={viewingAsAdmin}
        />
      </div>

      <div className="border-t pt-4">
        <Link
          href={`/dashboard/cars/${car.id}/availability`}
          className="text-sm text-primary hover:underline"
        >
          Zarządzaj dostępnością →
        </Link>
      </div>
    </div>
  );
}
