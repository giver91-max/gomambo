"use client";

import { useState, useTransition } from "react";
import { deleteReview } from "./actions";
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

export function DeleteReviewButton({
  reviewId,
  contentReportId = null,
}: {
  reviewId: string;
  /** The report this decision follows, from /admin/naruszenia (?zgloszenie=). */
  contentReportId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [ground, setGround] = useState<ModerationGround>(defaultGround("review_hidden"));
  const [isPending, startTransition] = useTransition();
  const trimmedReason = reason.trim();

  function handleConfirm() {
    setError(null);
    if (!trimmedReason) {
      setError("Napisz powód — autor opinii dostanie go w e-mailu.");
      return;
    }
    startTransition(async () => {
      try {
        const result = await deleteReview(reviewId, trimmedReason, ground, contentReportId);
        if (result?.error) {
          setError(result.error);
          return;
        }
        setOpen(false);
      } catch {
        setError("Nie udało się zapisać — sprawdź połączenie i spróbuj ponownie.");
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        Ukryj
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Ukryć tę opinię?</AlertDialogTitle>
          <AlertDialogDescription>
            Opinia zniknie z publicznego widoku, ale zostanie zachowana na wypadek sporu. Autor
            dostanie e-mail z powodem, podstawą decyzji i informacją o odwołaniu.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ModerationReasonFields
          kind="review_hidden"
          reason={reason}
          onReasonChange={setReason}
          ground={ground}
          onGroundChange={setGround}
          disabled={isPending}
          placeholder="Powód ukrycia (wymagany) — autor opinii dostanie go w e-mailu"
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirm} disabled={isPending || !trimmedReason}>
            {isPending ? "Ukrywanie…" : "Ukryj opinię"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
