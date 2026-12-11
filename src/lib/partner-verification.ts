// What GoMambo needs before a rental company may go live (OWN-7). Pure — no
// "server-only", no runtime imports — so the admin page, the server action and
// the node tests in scripts/tests share it. The database refuses the same
// activation (enforce_partner_column_rules, migration 0054): change both
// together.

/**
 * The documents that prove the company exists as filed: an extract from KRS
 * or a CEIDG printout. A checked fleet policy or NIP confirmation does not
 * count, and neither does an extract filed as "Inny dokument" — the admin
 * cannot change a document's kind, so the company has to upload it again.
 */
export const REGISTRATION_EXTRACT_KINDS: readonly string[] = ["krs", "ceidg"];

/** Whether at least one KRS/CEIDG document is marked "Sprawdzony". */
export function hasVerifiedRegistrationExtract(
  documents: readonly { kind: string; verified_at: string | null }[]
): boolean {
  return documents.some((d) => REGISTRATION_EXTRACT_KINDS.includes(d.kind) && !!d.verified_at);
}

export const ACTIVATION_NEEDS_VERIFIED_EXTRACT =
  "Nie można zweryfikować wypożyczalni bez sprawdzonego odpisu z KRS albo wydruku z CEIDG. Otwórz dokument, porównaj nazwę, NIP i adres z rejestrem i kliknij „Oznacz jako sprawdzony”. Liczy się tylko dokument dodany jako „Odpis z KRS” albo „Wydruk z CEIDG”.";

/** "A (Zweryfikowana), B (Współpraca zakończona)" — the other companies filed under the same NIP. */
export function formatNipDuplicates(
  duplicates: readonly { tradeName: string; statusLabel: string }[]
): string {
  return duplicates.map((d) => `${d.tradeName} (${d.statusLabel})`).join(", ");
}

/**
 * Why activation waits on the admin's confirmation. NIP is deliberately not
 * unique — a re-registration or a second location is legitimate — so a repeat
 * is a question for the admin, not a constraint.
 */
export function duplicateNipMessage(list: string): string {
  return `Ten sam NIP ma już w GoMambo: ${list}. Sprawdź, czy to ta sama firma (np. druga lokalizacja albo wcześniejsze zgłoszenie), a nie podszywanie się pod inną wypożyczalnię. Jeśli wszystko się zgadza, zaznacz „Powtórzony NIP sprawdzony” i zweryfikuj ponownie.`;
}
