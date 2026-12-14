"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withdrawBiometricConsentAsAdmin } from "../actions";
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

/**
 * For a withdrawal the person asked for by e-mail (kontakt@gomambo.pl).
 * `identityConsentActive`: the identity verification was made with the
 * consent still in force; without it only pre-pickup comparisons are
 * touched (withdrawBiometricConsent), and the dialog says so.
 */
export function WithdrawBiometricButton({
  userId,
  identityConsentActive,
}: {
  userId: string;
  identityConsentActive: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await withdrawBiometricConsentAsAdmin(userId);
        if (result.error) {
          setError(result.error);
          return;
        }
        setOpen(false);
        toast.success("Zgoda wycofana — selfie i wyniki porównań usunięte, użytkownik dostał e-mail.");
      } catch (err) {
        console.error("[biometric-consent] admin withdrawal failed", err);
        setError("Nie udało się połączyć z GoMambo — spróbuj ponownie.");
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        Wycofaj zgodę biometryczną (na prośbę użytkownika)
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Wycofać zgodę biometryczną tej osoby?</AlertDialogTitle>
          <AlertDialogDescription>
            {identityConsentActive
              ? "Selfie i wyniki porównań zostaną usunięte. Weryfikacja zatwierdzona albo czekająca na sprawdzenie przejdzie w stan „do powtórzenia”, a opublikowane prywatne auta zostaną wstrzymane; odrzucona pozostanie odrzucona. Użytkownik dostanie e-mail z potwierdzeniem."
              : "Zgoda dotyczy tylko selfie sprzed odbioru auta: wyniki automatycznych porównań zostaną usunięte, a selfie już potwierdzone — także. Weryfikacja tożsamości i auta tej osoby zostaną bez zmian. Użytkownik dostanie e-mail z potwierdzeniem."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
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
