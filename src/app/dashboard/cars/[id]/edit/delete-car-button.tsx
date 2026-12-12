"use client";

import { useState, useTransition } from "react";
import { deleteCar } from "./actions";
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

const CONNECTION_FAILED =
  "Nie udało się połączyć z GoMambo — sprawdź internet i spróbuj ponownie. Jeśli błąd się powtarza, odśwież stronę.";

export function DeleteCarButton({
  carId,
  redirectTo,
  moderation,
}: {
  carId: string;
  redirectTo?: string;
  /**
   * An admin removing someone else's listing: a moderation decision (DSA
   * art. 17), so a reason and a ground go to the owner in the e-mail.
   */
  moderation?: { contentReportId: string | null };
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [ground, setGround] = useState<ModerationGround>(defaultGround("car_deleted"));
  const [isPending, startTransition] = useTransition();
  const trimmedReason = reason.trim();

  function handleConfirm() {
    setError(null);
    if (moderation && !trimmedReason) {
      setError("Napisz powód usunięcia — właściciel dostanie go w e-mailu.");
      return;
    }
    startTransition(async () => {
      // deleteCar redirects on success, so only a returned error is a
      // failure; a thrown one (dropped connection) is caught so it cannot
      // rethrow into Next's bare "Application error" screen.
      try {
        const result = await deleteCar(
          carId,
          redirectTo,
          moderation ? { reason: trimmedReason, ground, contentReportId: moderation.contentReportId } : undefined
        );
        if (result?.error) {
          setError(result.error);
        }
      } catch (err) {
        console.error("delete car", err);
        setError(CONNECTION_FAILED);
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button variant="destructive" size="sm" />}>
        Usuń auto
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Usunąć to auto?</AlertDialogTitle>
          <AlertDialogDescription>
            {moderation
              ? "Tej operacji nie można cofnąć. Ogłoszenie oraz wszystkie jego zdjęcia zostaną trwale usunięte, a właściciel dostanie e-mail z powodem i podstawą decyzji."
              : "Tej operacji nie można cofnąć. Ogłoszenie oraz wszystkie jego zdjęcia zostaną trwale usunięte."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {moderation && (
          <ModerationReasonFields
            kind="car_deleted"
            reason={reason}
            onReasonChange={setReason}
            ground={ground}
            onGroundChange={setGround}
            disabled={isPending}
            placeholder="Powód usunięcia (wymagany) — właściciel dostanie go w e-mailu"
          />
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={handleConfirm}
            disabled={isPending || (!!moderation && !trimmedReason)}
          >
            {isPending ? "Usuwanie…" : "Usuń auto"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
