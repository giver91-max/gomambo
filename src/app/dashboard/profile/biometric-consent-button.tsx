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
  hasListedCars,
  hasUpcomingRentals,
}: {
  identityStatus: IdentityVerificationStatus | null;
  hasListedCars: boolean;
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
        toast.success("Zgoda wycofana — selfie i wyniki porównań usunęliśmy.");
        router.refresh();
      } catch (err) {
        console.error("[biometric-consent] withdrawal failed", err);
        toast.error("Nie udało się połączyć z GoMambo — spróbuj ponownie.");
      }
    });
  }

  const mustReverify = identityStatus === "approved" || identityStatus === "pending";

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
              <li>
                Usuniemy selfie z weryfikacji tożsamości i wyniki automatycznych porównań (także z
                potwierdzeń przed odbiorem auta). Zdjęcia prawa jazdy zostaną na koncie.
              </li>
              {mustReverify && (
                <li>
                  Weryfikację tożsamości trzeba będzie powtórzyć — do tego czasu nie można dodawać
                  aut ani rezerwować. Możesz ją powtórzyć bez porównania twarzy (sprawdzi człowiek,
                  zwykle w ciągu 24 godzin).
                </li>
              )}
              {hasListedCars && (
                <li>
                  Twoje opublikowane auta zostaną wstrzymane i wrócą do katalogu po zatwierdzeniu
                  nowej weryfikacji, jeśli mają oświadczenie o prawie do wynajmu.
                </li>
              )}
              {hasUpcomingRentals && (
                <li>
                  Masz potwierdzone rezerwacje — przed odbiorem auta weryfikacja musi być znów
                  zatwierdzona.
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
