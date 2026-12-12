"use client";

import { useState, useTransition } from "react";
import { deleteUserAccount } from "../actions";
import { Button } from "@/components/ui/button";
import { ModerationReasonFields } from "@/components/moderation-reason-fields";
import { defaultGround, type ModerationGround } from "@/lib/moderation-statement";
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

export function DeleteUserButton({
  userId,
  userName,
  contentReportId = null,
}: {
  userId: string;
  userName: string;
  /** The report this decision follows, from /admin/naruszenia (?zgloszenie=). */
  contentReportId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [ground, setGround] = useState<ModerationGround>(defaultGround("account_deleted"));
  const [isPending, startTransition] = useTransition();
  const trimmedReason = reason.trim();

  function handleConfirm() {
    setError(null);
    if (!trimmedReason) {
      setError("Napisz powód — ta osoba dostanie go w e-mailu.");
      return;
    }
    startTransition(async () => {
      // Redirects on success, so only a returned error is a failure; a thrown
      // one (dropped connection) is caught so it cannot become Next's bare
      // "Application error" screen.
      try {
        const result = await deleteUserAccount(userId, trimmedReason, ground, contentReportId);
        if (result?.error) {
          setError(result.error);
        }
      } catch {
        setError("Nie udało się zapisać — sprawdź połączenie i spróbuj ponownie.");
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button variant="destructive" size="sm" />}>Usuń konto</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Usunąć konto {userName}?</AlertDialogTitle>
          <AlertDialogDescription>
            Tej operacji nie można cofnąć. Zostaną trwale usunięte: profil, ogłoszenia aut,
            rezerwacje, wiadomości i opinie tego użytkownika — również te widoczne po drugiej
            stronie (np. opinia wystawiona przez najemcę zniknie razem z kontem właściciela). Ta
            osoba dostanie e-mail z powodem i podstawą decyzji.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ModerationReasonFields
          kind="account_deleted"
          reason={reason}
          onReasonChange={setReason}
          ground={ground}
          onGroundChange={setGround}
          disabled={isPending}
          placeholder="Powód usunięcia konta (wymagany) — ta osoba dostanie go w e-mailu"
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={handleConfirm}
            disabled={isPending || !trimmedReason}
          >
            {isPending ? "Usuwanie…" : "Usuń konto"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
