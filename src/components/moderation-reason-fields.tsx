"use client";

import { Textarea } from "@/components/ui/textarea";
import {
  GROUNDS_FOR,
  MODERATION_GROUNDS,
  type ModerationDecisionKind,
  type ModerationGround,
} from "@/lib/moderation-statement";

/**
 * The reason and the ground of a moderation decision (DSA art. 17), as every
 * admin form asks for them. Both go into the statement of reasons the person
 * gets by e-mail, so the reason is the facts, written for them.
 */
export function ModerationReasonFields({
  kind,
  reason,
  onReasonChange,
  ground,
  onGroundChange,
  disabled,
  placeholder,
}: {
  kind: ModerationDecisionKind;
  reason: string;
  onReasonChange: (v: string) => void;
  ground: ModerationGround;
  onGroundChange: (g: ModerationGround) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <div className="basis-full space-y-2">
      <Textarea
        rows={2}
        value={reason}
        disabled={disabled}
        onChange={(e) => onReasonChange(e.target.value)}
        placeholder={
          placeholder ??
          "Uzasadnienie (wymagane): fakty, na których opierasz decyzję. Ta osoba dostanie je w e-mailu."
        }
      />
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Podstawa:</span>
        <select
          value={ground}
          disabled={disabled}
          onChange={(e) => {
            const next = GROUNDS_FOR[kind].find((g) => g === e.target.value);
            if (next) onGroundChange(next);
          }}
          className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {GROUNDS_FOR[kind].map((g) => (
            <option key={g} value={g}>
              {MODERATION_GROUNDS[g].label}
            </option>
          ))}
        </select>
      </label>
      {ground === "illegal_content" && (
        <p className="text-xs text-muted-foreground">
          Wpisz w uzasadnieniu, jaki przepis treść narusza i dlaczego.
        </p>
      )}
    </div>
  );
}
