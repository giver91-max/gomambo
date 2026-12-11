"use client";

import { useState, useTransition } from "react";
import { decidePartner, verifyPartnerDocument } from "./actions";
import { Button } from "@/components/ui/button";
import { ModerationReasonFields } from "@/components/moderation-reason-fields";
import { defaultGround, type ModerationGround } from "@/lib/moderation-statement";

export function DecidePartner({
  partnerId,
  status,
  canActivate,
  duplicateNipOf,
}: {
  partnerId: string;
  status: string;
  /** A KRS extract or CEIDG printout of this company is marked as checked (OWN-7). */
  canActivate: boolean;
  /** Other companies filed under the same NIP, formatted for the admin, or null. */
  duplicateNipOf: string | null;
}) {
  const [reason, setReason] = useState("");
  // Every restricting decision on a company (correction, suspension, end,
  // back to review) offers the same grounds, so one field serves all buttons.
  const [ground, setGround] = useState<ModerationGround>(defaultGround("partner_suspended"));
  const [acceptDuplicateNip, setAcceptDuplicateNip] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // The server checks the same and says why; the button stays visible but
  // greyed out, with the reason under it, rather than disappearing.
  const activationBlocked = !canActivate || (!!duplicateNipOf && !acceptDuplicateNip);

  function decide(next: "active" | "suspended" | "terminated" | "pending" | "draft") {
    setError(null);
    startTransition(async () => {
      try {
        const result = await decidePartner(partnerId, next, reason, {
          ground,
          acceptDuplicateNip: next === "active" && acceptDuplicateNip,
        });
        if (result?.error) setError(result.error);
        else {
          setReason("");
          setAcceptDuplicateNip(false);
        }
      } catch {
        setError("Nie udało się zapisać decyzji — sprawdź połączenie i spróbuj ponownie.");
      }
    });
  }

  return (
    <div className="space-y-2">
      <ModerationReasonFields
        kind="partner_suspended"
        reason={reason}
        onReasonChange={setReason}
        ground={ground}
        onGroundChange={setGround}
        disabled={isPending}
        placeholder="Powód (wymagany przy prośbie o poprawki, zawieszeniu, zakończeniu i cofnięciu do weryfikacji) — wypożyczalnia dostanie go w e-mailu"
      />
      {status !== "active" && duplicateNipOf && (
        <label className="flex items-start gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={acceptDuplicateNip}
            disabled={isPending}
            onChange={(e) => setAcceptDuplicateNip(e.target.checked)}
          />
          <span>
            Powtórzony NIP sprawdzony — to ta sama firma albo jej wcześniejsze zgłoszenie, a nie
            podszywanie się pod inną wypożyczalnię.
          </span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {status !== "active" && (
          <Button
            type="button"
            size="sm"
            disabled={isPending || activationBlocked}
            onClick={() => decide("active")}
          >
            {isPending ? "Chwileczkę…" : "Zweryfikuj — może dodawać auta"}
          </Button>
        )}
        {/* A missing or wrong document is a correction, not the end of the
            partnership — "Zakończ współpracę" used to be the only button that
            took a reason here. The company goes back to draft with the reason
            on its panel, and is told by notification and e-mail. */}
        {status === "pending" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => decide("draft")}
          >
            Poproś o poprawki
          </Button>
        )}
        {status === "active" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => decide("suspended")}
          >
            Zawieś
          </Button>
        )}
        {status !== "pending" && status !== "active" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => decide("pending")}
          >
            Wróć do weryfikacji
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-destructive"
          disabled={isPending}
          onClick={() => decide("terminated")}
        >
          Zakończ współpracę
        </Button>
      </div>
      {status !== "active" && !canActivate && (
        <p className="text-xs text-destructive">
          Najpierw oznacz odpis z KRS albo wydruk z CEIDG jako sprawdzony.
        </p>
      )}
      {status !== "active" && canActivate && duplicateNipOf && !acceptDuplicateNip && (
        <p className="text-xs text-destructive">Zaznacz, że powtórzony NIP został sprawdzony.</p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function VerifyDocumentButton({ documentId }: { documentId: string }) {
  const [isPending, startTransition] = useTransition();
  // The result used to be thrown away, so a failure just put the button back
  // as if nothing had been clicked.
  const [error, setError] = useState<string | null>(null);

  function handleClick() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await verifyPartnerDocument(documentId);
        if (result.error) setError(result.error);
      } catch {
        setError("Nie udało się zapisać — sprawdź połączenie i spróbuj ponownie.");
      }
    });
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={handleClick}>
        {isPending ? "…" : "Oznacz jako sprawdzony"}
      </Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </>
  );
}
