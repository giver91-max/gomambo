import type { IdentityVerificationStatus, PartnerStatus } from "@/types/database";

/**
 * The markers the database writes when it keeps a car out of the catalogue.
 * Each must match enforce_car_update_rules / enforce_car_insert_rules (0042,
 * 0054) character for character — the app recognises a pause only by them,
 * and scripts/tests/approval-gate.test.mts checks the SQL. (The expired-
 * document marker lives in src/lib/car-form.ts, the identity one in
 * src/lib/identity-withdrawal.ts.) This module imports types only, so the
 * owner's car list (a client component) and the node tests can import it.
 */

/** A car that may not BECOME published until its owner makes the rental-right statement (N3, 0054). */
export const RENTAL_RIGHT_PENDING_REASON = "Wstrzymane: czeka na oświadczenie właściciela o prawie do wynajmu.";

/** A company car while the company is not active (0042). */
export const PARTNER_INACTIVE_REASON = "Wstrzymane: wypożyczalnia nie jest aktywna w GoMambo.";

/**
 * Paused by the database until the owner confirms the statement in their
 * panel ("Potwierdź oświadczenie i opublikuj"): a car the admin added for the
 * owner, and any car without the statement that was on its way back into
 * the catalogue (the owner's "Wznów", a company or identity restored).
 */
export function isAwaitingOwnerStatement(car: { status: string; rejection_reason: string | null }): boolean {
  return car.status === "paused" && car.rejection_reason === RENTAL_RIGHT_PENDING_REASON;
}

/**
 * Whether sending a car back to review takes a listing down — a moderation
 * decision with a reason, a ground and the statement of reasons (DSA art.
 * 17): a car in the catalogue, or one its owner paused and could resume
 * (paused without a reason). A car the database paused (any "Wstrzymane: …"
 * marker: expired documents, a company that is not active, a withdrawn
 * identity, the missing rental-right statement) was not in the catalogue,
 * and neither was a rejected one, so they just go back to review. Shared by
 * the review card and revertCarToPending.
 */
export function revertIsTakedown(car: { status: string; rejection_reason: string | null }): boolean {
  return car.status === "approved" || (car.status === "paused" && !car.rejection_reason);
}

export const OWNER_TERMS_MISSING =
  "akceptacja aktualnego regulaminu (właściciel musi najpierw zaakceptować regulamin — pokażemy go po zalogowaniu)";

/**
 * What a car still lacks before GoMambo may publish it.
 *
 * The database only refuses to publish a car whose OC or inspection date has
 * PASSED, or whose company is not active (enforce_car_update_rules, 0051) — a
 * missing date deliberately counts as "not expired" for cars listed before
 * 0051. So "Zatwierdź" used to publish cars with no plate, no OC policy, no
 * dates and no right-to-rent statement, owned by people who had never
 * verified their identity, and mail them "your car is approved".
 *
 * These are the same things every new car is asked for today (createCar,
 * parseCarListingForm, parseCarDocumentsForm, the policy upload) plus the
 * owner gate (ownerListingGate): the individual's verified identity, or for a
 * rental company, the company being verified — and the owner's acceptance of
 * the Regulamin in force (N3): the listing is published under it, and the
 * statement is made under it. One list, used by the review card to explain
 * the greyed-out button and by approveCar to refuse.
 */
export type ApprovalFacts = {
  registrationNumber: string | null;
  insuranceDocumentPath: string | null;
  insuranceValidUntil: string | null;
  inspectionValidUntil: string | null;
  rentalRightConfirmedAt: string | null;
  /** Set when the car belongs to a rental company. */
  partner: { statusLabel: string; status: PartnerStatus } | null;
  /** The owner's identity verification; only checked for a private owner. */
  ownerVerification: IdentityVerificationStatus | null;
  /**
   * Whether the car's owner account has accepted the current Regulamin
   * (profiles.terms_version). Company cars too: every account accepts it.
   */
  // TODO(P2B): when company terms (P2B) exist, require their acceptance for a car with partner_id (e.g. partners.p2b_terms_version). Until then companies are not blocked on it.
  ownerAcceptedCurrentTerms: boolean;
};

export function missingForApproval(facts: ApprovalFacts): string[] {
  const missing: string[] = [];
  if (!facts.registrationNumber?.trim()) missing.push("numer rejestracyjny");
  if (!facts.insuranceDocumentPath) missing.push("plik polisy OC");
  if (!facts.insuranceValidUntil) missing.push("data ważności OC");
  if (!facts.inspectionValidUntil) missing.push("termin badania technicznego");
  if (!facts.rentalRightConfirmedAt) missing.push("oświadczenie o prawie do wynajmu");
  if (!facts.ownerAcceptedCurrentTerms) missing.push(OWNER_TERMS_MISSING);
  if (facts.partner) {
    if (facts.partner.status !== "active") {
      missing.push(`zweryfikowana wypożyczalnia (teraz: ${facts.partner.statusLabel})`);
    }
  } else if (facts.ownerVerification !== "approved") {
    missing.push("zweryfikowana tożsamość właściciela");
  }
  return missing;
}

/**
 * The owner half of missingForApproval, seen from the owner's side: is GoMambo
 * the one holding things up? A car with all its documents tells its owner
 * "Sprawdzamy ogłoszenie — damy znać mailem" only when this is true;
 * otherwise "Zatwierdź" is greyed out on the admin card and that mail would
 * never come, while the owner waited for it.
 *
 * GoMambo's move: an approved or pending identity verification, a company
 * that is verified, or one under review with a registration document filed.
 * The owner's move: no verification, a rejected one, a company asked for
 * corrections ('draft') or one with no document yet. A suspended or ended
 * company counts as not ready too — nothing the review could fix.
 */
export function ownerSideReadyForReview({
  carPartnerId,
  partner,
  partnerDocumentCount,
  ownerVerification,
}: {
  carPartnerId: string | null;
  /** The company the viewing account acts for (getPartnerContext). */
  partner: { partnerId: string; status: PartnerStatus } | null;
  partnerDocumentCount: number;
  ownerVerification: IdentityVerificationStatus | null;
}): boolean {
  if (carPartnerId) {
    // A company this account does not act for (any more): nothing it could
    // do here, and the admin card names the company's status.
    if (!partner || partner.partnerId !== carPartnerId) return true;
    return partner.status === "active" || (partner.status === "pending" && partnerDocumentCount > 0);
  }
  return ownerVerification === "approved" || ownerVerification === "pending";
}

/** How the owner's verification reads on the review card. */
export const OWNER_VERIFICATION_LABELS: Record<IdentityVerificationStatus | "none", string> = {
  approved: "zweryfikowana",
  pending: "czeka na sprawdzenie",
  rejected: "odrzucona",
  withdrawn: "do powtórzenia — wycofana zgoda biometryczna",
  none: "brak — nie przesłano dokumentu",
};
