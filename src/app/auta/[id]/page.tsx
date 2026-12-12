import { cache } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { AvailabilityAndInquiry } from "./availability-and-inquiry";
import { formatDatePl, toISODate } from "@/lib/calendar";
import { BackButton } from "@/components/back-button";
import { FavoriteButton } from "@/components/favorite-button";
import { MaintenanceNotice } from "@/components/maintenance-notice";
import { RentalLiabilityNotice } from "@/components/rental-liability-notice";
import { firstNameOnly } from "@/lib/utils";
import { getVerificationStatus } from "@/lib/verification-gate";
import { getOwnerCommissionRate } from "@/lib/commission";
import { isMaintenanceMode } from "@/lib/maintenance";
import { applyCommission, formatHintPriceZl } from "@/lib/pricing";
import { formatPriceZl } from "@/lib/money-format";
import { DEPOSIT_REQUEST_LEAD_DAYS, DEPOSIT_REVIEW_DAYS, depositFee, formatZl } from "@/lib/deposit";
import type { IdentityVerificationStatus } from "@/types/database";
import {
  CANCELLATION_POLICY_DESCRIPTIONS,
  CANCELLATION_POLICY_LABELS,
  FUEL_POLICY_DESCRIPTIONS,
  FUEL_POLICY_LABELS,
  FUEL_TYPE_LABELS,
  TRANSMISSION_LABELS,
  VEHICLE_TYPE_LABELS,
  seatsLabel,
} from "@/lib/car-options";

const getCar = cache(async (id: string) => {
  const supabase = await createClient();
  const { data: car } = await supabase
    .from("cars")
    .select("*, car_images(storage_path, position), partners(trade_name, city, description, logo_path)")
    .eq("id", id)
    // No status filter: RLS (cars_select_own_or_admin_or_approved) already
    // limits everyone else to approved cars, and this is how an owner gets to
    // preview their own listing before it is approved — or while the whole
    // catalogue is hidden. The page itself refuses a non-approved car to
    // anyone but its owner and an admin.
    .order("position", { referencedTable: "car_images", ascending: true })
    .maybeSingle();

  const images = (car?.car_images ?? []) as {
    storage_path: string;
    position: number;
  }[];
  const imageUrls = images.map(
    (img) =>
      supabase.storage.from("car-images").getPublicUrl(img.storage_path).data
        .publicUrl
  );

  let availableDates: string[] = [];
  if (car) {
    const { data: availability } = await supabase
      .from("car_availability")
      .select("date")
      .eq("car_id", car.id)
      .gte("date", toISODate(new Date()))
      .order("date");
    availableDates = (availability ?? []).map((row) => row.date);
  }

  return { car, imageUrls, availableDates };
});

export async function generateMetadata({
  params,
}: {
  params: { id: string };
}): Promise<Metadata> {
  const { car, imageUrls } = await getCar(params.id);

  if (!car) {
    return { title: "Auto nie znalezione" };
  }
  // The maintenance gate below only swaps the page BODY. Without this, the
  // title, description, price and og:image still describe the real listing
  // in every response, in every link preview and to every crawler. A
  // not-yet-approved car is only ever its owner's or an admin's preview.
  if (car.status !== "approved" || (await isMaintenanceMode())) {
    return { title: "GoMambo", robots: { index: false, follow: false } };
  }

  const title = `${car.brand} ${car.model} (${car.year}) — ${car.city}`;
  const description =
    car.description ??
    `Wynajmij ${car.brand} ${car.model} z ${car.year} roku w ${car.city} za ${formatPriceZl(car.price_per_day)}/dzień na GoMambo.`;

  return {
    title,
    description,
    alternates: { canonical: `/auta/${car.id}` },
    openGraph: {
      title,
      description,
      images: imageUrls.length > 0 ? [imageUrls[0]] : undefined,
    },
  };
}

export default async function CarDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const { car, imageUrls, availableDates } = await getCar(params.id);

  if (!car) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let isAdmin = false;
  let isRealAdmin = false;
  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role, maintenance_bypass")
      .eq("id", user.id)
      .single();
    // maintenance_bypass lets a test account browse and book while
    // the listings stay hidden from everyone else.
    isRealAdmin = profile?.role === "admin";
    isAdmin = isRealAdmin || profile?.maintenance_bypass === true;
  }
  const isOwner = !!user && user.id === car.owner_id;

  if (car.status !== "approved" && !isOwner && !isRealAdmin) {
    notFound();
  }

  const maintenance = await isMaintenanceMode();
  // The owner passes too: someone told "your car is approved" while the
  // catalogue is closed should be able to see what renters will see.
  if (maintenance && !isAdmin && !isOwner) {
    return (
      <div className="space-y-6">
        <BackButton />
        <MaintenanceNotice />
      </div>
    );
  }

  const previewNote = !isOwner && !isRealAdmin
    ? null
    : car.status === "pending"
      ? "Auto czeka na zatwierdzenie przez GoMambo — klienci jeszcze go nie widzą."
      : car.status === "rejected"
        ? "Ogłoszenie zostało odrzucone — popraw je w panelu i wyślij do ponownej weryfikacji."
        : car.status === "paused"
          ? "Ogłoszenie jest wstrzymane — klienci go nie widzą."
          : maintenance
            ? "Auto jest zatwierdzone. Katalog dla najemców otworzymy wkrótce — Twoje auto pojawi się w nim automatycznie, damy znać mailem."
            : null;

  let isFavorited = false;
  let verificationStatus: IdentityVerificationStatus | null = null;
  let verificationRejectionReason: string | null = null;
  if (user) {
    const { data: favorite } = await supabase
      .from("favorites")
      .select("id")
      .eq("user_id", user.id)
      .eq("car_id", car.id)
      .maybeSingle();
    isFavorited = !!favorite;

    const verification = await getVerificationStatus(supabase, user.id);
    verificationStatus = verification.status;
    verificationRejectionReason = verification.rejectionReason;
  }

  // Reviews left ABOUT the owner (as a host) — not reviews the owner left
  // about their renters, which also carry this car's car_id.
  const { data: rawReviews } = await supabase
    .from("reviews")
    .select("id, rating, comment, created_at, reviewer:profile_cards!reviews_reviewer_id_fkey(full_name)")
    .eq("reviewee_id", car.owner_id)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  const reviews = (rawReviews ?? []) as unknown as {
    id: string;
    rating: number;
    comment: string | null;
    created_at: string;
    reviewer: { full_name: string } | null;
  }[];
  const avgRating =
    reviews.length > 0 ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length : null;

  const [{ data: ownerProfile }, { data: ownerVerification }] = await Promise.all([
    supabase.from("profile_cards").select("full_name, avatar_path").eq("id", car.owner_id).single(),
    supabase
      .from("identity_verifications")
      .select("status")
      .eq("user_id", car.owner_id)
      .eq("status", "approved")
      .maybeSingle(),
  ]);
  const isOwnerVerified = !!ownerVerification;
  const ownerAvatarUrl = ownerProfile?.avatar_path
    ? supabase.storage.from("avatars").getPublicUrl(ownerProfile.avatar_path).data.publicUrl
    : null;
  const ownerName = firstNameOnly(ownerProfile?.full_name || "Właściciel");
  const partner = car.partners as unknown as {
    trade_name: string;
    city: string | null;
    description: string | null;
    logo_path: string | null;
  } | null;
  // The embed returns null when the company is not 'active' (its RLS policy
  // admits only active partners to the public). Falling through to the
  // private-owner block would then present a suspended rental company's car
  // as an individual's — the opposite of the disclosure this section exists
  // for. A car that names a company we cannot vouch for is not shown at all.
  if (car.partner_id && !partner) {
    notFound();
  }

  const commissionRate = await getOwnerCommissionRate(car.owner_id);
  const ownerDayPrice = applyCommission(Number(car.price_per_day), commissionRate);

  return (
    <div className="space-y-6">
      <BackButton />

      {previewNote && (
        <div className="space-y-1 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
          <p className="font-medium">
            {isOwner ? "Podgląd Twojego ogłoszenia — tak zobaczą je najemcy" : "Podgląd admina"}
          </p>
          <p className="text-muted-foreground">{previewNote}</p>
        </div>
      )}

      <div className="relative">
        <FavoriteButton carId={car.id} initialFavorited={isFavorited} isLoggedIn={!!user} />
        {imageUrls.length > 0 ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {imageUrls.map((src, i) => (
              <div key={i} className="relative aspect-square w-full overflow-hidden rounded-lg">
                <Image
                  src={src}
                  alt={`${car.brand} ${car.model} - zdjęcie ${i + 1}`}
                  fill
                  sizes="(min-width: 640px) 33vw, 50vw"
                  className="object-cover"
                  priority={i === 0}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="aspect-video w-full rounded-lg bg-muted" />
        )}
      </div>

      <div>
        <h1 className="text-2xl font-bold">
          {car.brand} {car.model} ({car.year})
        </h1>
        <p className="text-muted-foreground">{car.city}</p>
      </div>

      {(car.vehicle_type || car.fuel_type || car.transmission || car.seats) && (
        <div className="flex flex-wrap gap-2">
          {car.vehicle_type && (
            <Badge variant="secondary">{VEHICLE_TYPE_LABELS[car.vehicle_type]}</Badge>
          )}
          {car.fuel_type && <Badge variant="secondary">{FUEL_TYPE_LABELS[car.fuel_type]}</Badge>}
          {car.transmission && (
            <Badge variant="secondary">{TRANSMISSION_LABELS[car.transmission]}</Badge>
          )}
          {car.seats && <Badge variant="secondary">{seatsLabel(car.seats)}</Badge>}
          <Badge variant="secondary">
            {car.mileage_limit_km ? `${car.mileage_limit_km} km / dzień` : "Bez limitu km"}
          </Badge>
        </div>
      )}

      {car.mileage_limit_km && car.mileage_overage_fee_per_km && (
        <p className="text-xs text-muted-foreground">
          Po przekroczeniu limitu: {Number(car.mileage_overage_fee_per_km).toFixed(2)} zł / km.
        </p>
      )}

      {car.description && (
        <div>
          <h2 className="mb-2 font-semibold">Opis</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {car.description}
          </p>
        </div>
      )}

      <Card>
        <CardContent className="space-y-3 py-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Dostępność i zapytanie</h2>
            <div className="text-right text-sm text-muted-foreground">
              <p>
                <span className="font-semibold text-foreground">
                  {formatPriceZl(car.price_per_day)}
                </span>{" "}
                / dzień
              </p>
              {car.price_per_month && (
                <p>
                  <span className="font-semibold text-foreground">
                    {formatPriceZl(car.price_per_month)}
                  </span>{" "}
                  / miesiąc (28+ dni)
                </p>
              )}
            </div>
          </div>
          {car.delivery_available && (
            <p className="text-sm text-muted-foreground">
              🚗 Właściciel oferuje dowóz auta.
              {car.delivery_info ? ` ${car.delivery_info}` : ""}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Anulowanie: {CANCELLATION_POLICY_LABELS[car.cancellation_policy]} —{" "}
            {CANCELLATION_POLICY_DESCRIPTIONS[car.cancellation_policy]}
          </p>
          {car.fuel_policy && (
            <p className="text-sm text-muted-foreground">
              Paliwo: {FUEL_POLICY_LABELS[car.fuel_policy]} —{" "}
              {FUEL_POLICY_DESCRIPTIONS[car.fuel_policy]}
            </p>
          )}
          {/* Shown before booking on purpose: the fee is pinned on the
              booking when it is made, so the renter must see it here. */}
          {car.security_deposit_amount !== null && Number(car.security_deposit_amount) > 0 && (
            <p className="text-sm text-muted-foreground">
              Kaucja: {formatZl(Number(car.security_deposit_amount))} (zwrotna) +{" "}
              {formatZl(depositFee(Number(car.security_deposit_amount)))} opłaty za obsługę kaucji.
              Płacisz ją kartą lub BLIK-iem {DEPOSIT_REQUEST_LEAD_DAYS} dni przed odbiorem.{" "}
              {formatZl(Number(car.security_deposit_amount))} wraca do Ciebie w całości po zwrocie
              auta: zwrot zlecamy od razu, gdy właściciel potwierdzi, że auto jest w porządku, a
              najpóźniej {DEPOSIT_REVIEW_DAYS + 1} dni po zakończeniu wynajmu, jeśli nie zgłosi
              szkody (BLIK zwykle do 2 godzin, karta do 10 dni roboczych). Opłata za obsługę kaucji
              jest bezzwrotna — oddajemy ją tylko wtedy, gdy rezerwację odwoła właściciel albo
              GoMambo.
            </p>
          )}
          {isOwner ? (
            // An owner cannot rent their own car (the conversation policy
            // refuses it), so they get what the booking box means instead.
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              <p>
                Tutaj najemcy wybierają termin i wysyłają zapytanie. W ogłoszeniu widzą Twoją cenę{" "}
                {formatPriceZl(ownerDayPrice.rental)}/dzień
                {ownerDayPrice.commission > 0
                  ? `; przy rezerwacji doliczamy im opłatę serwisową GoMambo (${formatHintPriceZl(ownerDayPrice.commission)} za dzień), więc zapłacą ${formatHintPriceZl(ownerDayPrice.gross)} za dzień`
                  : ""}
                . Ty dostajesz całą swoją cenę.
              </p>
              <Link href={`/dashboard/cars/${car.id}/availability`} className="text-primary hover:underline">
                Ustaw dni dostępności →
              </Link>
            </div>
          ) : (
            <AvailabilityAndInquiry
              carId={car.id}
              availableDates={availableDates}
              isLoggedIn={!!user}
              verificationStatus={verificationStatus}
              verificationRejectionReason={verificationRejectionReason}
              pricePerDay={Number(car.price_per_day)}
              pricePerMonth={car.price_per_month ? Number(car.price_per_month) : null}
              commissionRate={commissionRate}
              depositAmount={
                car.security_deposit_amount !== null ? Number(car.security_deposit_amount) : null
              }
              party={{ partnerName: partner?.trade_name ?? null, ownerName }}
            />
          )}
        </CardContent>
      </Card>

      <RentalLiabilityNotice
        party={{ partnerName: partner?.trade_name ?? null, ownerName }}
        rules={{
          depositAmount:
            car.security_deposit_amount !== null ? Number(car.security_deposit_amount) : null,
          mileageLimitKm: car.mileage_limit_km,
          mileageOverageFeePerKm:
            car.mileage_overage_fee_per_km !== null
              ? Number(car.mileage_overage_fee_per_km)
              : null,
        }}
      />

      {/* Who the customer is actually renting from. A platform has to say
          whether the other side is a trader (art. 12a ustawy o prawach
          konsumenta), and showing a company's fleet under a private
          individual's first name would say the opposite. */}
      <div className="space-y-4">
        <h2 className="font-semibold">{partner ? "Wynajmujący" : "O właścicielu"}</h2>
        {partner ? (
          <div className="space-y-2 rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">{partner.trade_name}</p>
              <Badge>Wypożyczalnia</Badge>
            </div>
            {partner.city && <p className="text-sm text-muted-foreground">{partner.city}</p>}
            {partner.description && (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {partner.description}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Auto wynajmuje i wydaje {partner.trade_name} — to ta firma odpowiada za stan
              techniczny pojazdu, dokumenty i ubezpieczenie. GoMambo prowadzi platformę,
              obsługuje rezerwację i płatność.
            </p>
            <p className="text-xs text-muted-foreground">
              Rezerwacja wymaga potwierdzenia przez wypożyczalnię — zapłacisz dopiero po
              potwierdzeniu.
            </p>
            {!isOwner && (
              <Link
                href={`/zglos-naruszenie?typ=partner&id=${car.id}`}
                className="text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                Zgłoś wypożyczalnię
              </Link>
            )}
          </div>
        ) : (
        <div className="flex items-center gap-3">
          <Avatar size="lg" className="size-14">
            <AvatarImage src={ownerAvatarUrl ?? undefined} alt={ownerName} />
            <AvatarFallback className="text-base">
              {ownerName.slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">{ownerName}</p>
              {isOwnerVerified && <Badge>Zweryfikowany właściciel</Badge>}
            </div>
            {avgRating !== null ? (
              <p className="text-sm text-muted-foreground">
                <span className="text-primary">★</span> {avgRating.toFixed(1)} ({reviews.length}{" "}
                {reviews.length === 1 ? "opinia" : "opinii"})
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Brak opinii jeszcze.</p>
            )}
            {!isOwner && (
              <Link
                href={`/zglos-naruszenie?typ=profile&id=${car.id}`}
                className="block text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                Zgłoś profil właściciela
              </Link>
            )}
          </div>
        </div>
        )}

        {reviews.map((review) => (
          <div key={review.id} className="rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between">
              <p className="font-medium">{review.reviewer?.full_name || "Użytkownik"}</p>
              <p className="text-primary">
                {"★".repeat(review.rating)}
                <span className="text-muted-foreground/40">
                  {"★".repeat(5 - review.rating)}
                </span>
              </p>
            </div>
            {review.comment && (
              <p className="mt-1 text-muted-foreground">{review.comment}</p>
            )}
            {/* Visible to the owner too: the review is about them. */}
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{formatDatePl(review.created_at)}</span>
              <Link
                href={`/zglos-naruszenie?typ=review&id=${review.id}`}
                className="hover:text-foreground hover:underline"
              >
                Zgłoś opinię
              </Link>
            </div>
          </div>
        ))}
      </div>

      {/* DSA art. 16: anyone can report a listing, without an account. */}
      {!isOwner && (
        <p className="border-t pt-4 text-xs text-muted-foreground">
          Uważasz, że to ogłoszenie narusza prawo lub Regulamin?{" "}
          <Link href={`/zglos-naruszenie?typ=car&id=${car.id}`} className="underline hover:text-foreground">
            Zgłoś ogłoszenie
          </Link>
        </p>
      )}
    </div>
  );
}
