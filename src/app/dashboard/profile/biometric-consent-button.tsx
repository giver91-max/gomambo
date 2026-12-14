"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { withdrawMyBiometricConsent } from "./biometric-consent-actions";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import type { IdentityVerificationStatus } from "@/types/database";

export function BiometricConsentWithdrawButton({
  identityStatus,
  identityConsentActive,
  hasBookingBiometric,
  hasListedCars,
  hasUpcomingRentals,
}: {
  identityStatus: IdentityVerificationStatus | null;
  /** The identity verification was made with the consent, still in force (what withdrawBiometricConsent touches). */
  identityConsentActive: boolean;
  /** A pre-pickup selfie was compared automatically. */
  hasBookingBiometric: boolean;
  hasListedCars: boolean;
  /** Confirmed rentals not over yet whose pickup details have not been sent. */
  hasUpcomingRentals: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      try {
        const result = await withdrawMyBiometricConsent();
        if (result.error) {
          toast.error(result.error);
          return;
        }
        setOpen(false);
        toast.success(
          identityConsentActive
            ? "Zgoda wycofana — selfie i wyniki porównań usunęliśmy."
            : "Zgoda wycofana — wyniki porównań usunęliśmy."
        );
        router.refresh();
      } catch (err) {
        console.error("[biometric-consent] withdrawal failed", err);
        toast.error("Nie udało się połączyć z GoMambo — spróbuj ponownie.");
      }
    });
  }

  // Only what withdrawBiometricConsent will really do. The verification
  // becomes 'withdrawn' (and the database pauses the published private cars)
  // only when it was made with the consent and is approved or pending; a
  // rejection stays a rejection, and a consent given only at a pickup leaves
  // the verification and the cars as they are.
  const mustReverify =
    identityConsentActive && (identityStatus === "approved" || identityStatus === "pending");

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        Wycofaj zgodę biometryczną
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Wycofać zgodę na porównanie twarzy?</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <ul className="list-disc space-y-1 pl-5 text-left">
              {identityConsentActive ? (
                <li>
                  Usuniemy selfie z weryfikacji tożsamości i wyniki automatycznych porównań
                  {hasBookingBiometric ? " (także z potwierdzeń przed odbiorem auta)" : ""}. Zdjęcia
                  prawa jazdy zostaną na koncie.
                </li>
              ) : (
                <li>Usuniemy wyniki automatycznych porównań selfie sprzed odbioru auta.</li>
              )}
              {mustReverify && (
                <li>
                  Weryfikację tożsamości trzeba będzie powtórzyć — do tego czasu nie można dodawać
                  aut ani rezerwować. Możesz ją powtórzyć bez porównania twarzy (sprawdzi człowiek,
                  zwykle w ciągu 24 godzin).
                </li>
              )}
              {mustReverify && hasListedCars && (
                <li>
                  Twoje opublikowane auta zostaną wstrzymane i wrócą do katalogu po zatwierdzeniu
                  nowej weryfikacji, jeśli mają oświadczenie o prawie do wynajmu.
                </li>
              )}
              {/* What the code enforces: the host cannot confirm the renter
                  (decideBookingVerification) and the pickup details are held
                  (sendPickupInstructionsIfDue) until the identity is approved
                  again — also when the pickup check was confirmed earlier. */}
              {mustReverify && hasUpcomingRentals && (
                <li>
                  Masz potwierdzone rezerwacje — dane do odbioru auta (numer rejestracyjny, miejsce,
                  kontakt do właściciela) wyślemy dopiero po zatwierdzeniu nowej weryfikacji
                  tożsamości, także jeśli odbiór był już potwierdzony.
                </li>
              )}
              <li>Wycofanie nie wpływa na zgodność z prawem przetwarzania przed wycofaniem.</li>
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={handleConfirm} disabled={isPending}>
            {isPending ? "Wycofywanie…" : "Wycofaj zgodę"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
