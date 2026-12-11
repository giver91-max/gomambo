import { escapeHtml } from "./html";

// The statement of reasons GoMambo sends with every moderation decision (DSA
// art. 17): what was decided, for how long, the facts, the ground, whether a
// machine decided, and how to appeal. Pure — no "server-only", no "@/" alias —
// so the admin forms (client components), the server actions and the node
// tests in scripts/tests share one wording. The same kinds and grounds are
// the CHECK lists of public.moderation_decisions (migration 0054): change
// both together.

export type ModerationDecisionKind =
  | "car_rejected"
  | "car_unpublished"
  | "car_deleted"
  | "car_paused_documents"
  | "review_hidden"
  | "identity_rejected"
  | "partner_changes_requested"
  | "partner_suspended"
  | "partner_terminated"
  | "partner_back_to_review"
  | "account_deleted";

/**
 * label: the admin's select; short: the in-app notification and SMS; basis:
 * the e-mail. The paragraph numbers follow the current Regulamin — when the
 * lawyer renumbers it, they change here.
 */
export const MODERATION_GROUNDS = {
  listing_rules: {
    label: "§ 5 Regulaminu — zasady dodawania ogłoszeń",
    short: "§ 5 Regulaminu",
    basis:
      "§ 5 Regulaminu GoMambo (zasady dodawania ogłoszeń: prawo do dysponowania pojazdem, dane i zdjęcia zgodne ze stanem faktycznym, ogłoszenie zgodne z prawem, dobrymi obyczajami i Regulaminem)",
  },
  car_documents: {
    label: "Brak ważnego OC lub badania technicznego",
    short: "§ 5 Regulaminu i przepisy o OC i badaniach technicznych",
    basis:
      "§ 5 Regulaminu GoMambo oraz przepisy o obowiązkowym ubezpieczeniu OC posiadaczy pojazdów i o badaniach technicznych (ustawa o ubezpieczeniach obowiązkowych, ustawa Prawo o ruchu drogowym)",
  },
  account_data: {
    label: "§ 3 Regulaminu — dane niezgodne z prawdą",
    short: "§ 3 Regulaminu",
    basis: "§ 3 Regulaminu GoMambo (obowiązek podawania danych zgodnych z prawdą)",
  },
  identity_verification: {
    label: "§ 4 Regulaminu — weryfikacja tożsamości i prawa jazdy",
    short: "§ 4 Regulaminu",
    basis:
      "§ 4 Regulaminu GoMambo (weryfikacja tożsamości i prawa jazdy; prawo odmowy weryfikacji przy wątpliwościach co do dokumentów lub tożsamości)",
  },
  company_verification: {
    label: "§ 3 i § 4 Regulaminu — dane i dokumenty firmy",
    short: "§ 3 i § 4 Regulaminu",
    basis:
      "§ 3 i § 4 Regulaminu GoMambo (dane zgodne z prawdą; prawo odmowy weryfikacji, zawieszenia lub usunięcia konta przy wątpliwościach co do autentyczności dokumentów)",
  },
  illegal_content: {
    label: "Treść niezgodna z prawem (przepis wskaż w uzasadnieniu)",
    short: "przepisy prawa wskazane w uzasadnieniu",
    basis: "przepisy prawa wskazane w uzasadnieniu — uznaliśmy treść za niezgodną z prawem",
  },
  other: {
    label: "Inna podstawa (opisz ją w uzasadnieniu)",
    short: "wskazana w uzasadnieniu",
    basis: "podstawa wskazana w uzasadnieniu",
  },
} as const;

export type ModerationGround = keyof typeof MODERATION_GROUNDS;

export function isModerationGround(v: unknown): v is ModerationGround {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(MODERATION_GROUNDS, v);
}

/** The grounds the admin may pick for each decision; the first is the default. */
export const GROUNDS_FOR: Record<ModerationDecisionKind, readonly ModerationGround[]> = {
  car_rejected: ["listing_rules", "car_documents", "account_data", "illegal_content", "other"],
  car_unpublished: ["listing_rules", "car_documents", "account_data", "illegal_content", "other"],
  car_deleted: ["listing_rules", "car_documents", "account_data", "illegal_content", "other"],
  car_paused_documents: ["car_documents"],
  review_hidden: ["illegal_content", "other"],
  identity_rejected: ["identity_verification", "account_data", "other"],
  partner_changes_requested: ["company_verification", "account_data", "illegal_content", "other"],
  partner_suspended: ["company_verification", "account_data", "illegal_content", "other"],
  partner_terminated: ["company_verification", "account_data", "illegal_content", "other"],
  partner_back_to_review: ["company_verification", "account_data", "illegal_content", "other"],
  account_deleted: ["account_data", "identity_verification", "illegal_content", "other"],
};

export function defaultGround(kind: ModerationDecisionKind): ModerationGround {
  return GROUNDS_FOR[kind][0];
}

/** Server-side check of what the form sent: a known ground, and one allowed for this decision. */
export function groundAllowed(kind: ModerationDecisionKind, ground: string): ground is ModerationGround {
  return isModerationGround(ground) && GROUNDS_FOR[kind].includes(ground);
}

/** moderation_decisions.target_type for each decision. */
export const MODERATION_TARGET_TYPE: Record<
  ModerationDecisionKind,
  "car" | "review" | "identity_verification" | "partner" | "account"
> = {
  car_rejected: "car",
  car_unpublished: "car",
  car_deleted: "car",
  car_paused_documents: "car",
  review_hidden: "review",
  identity_rejected: "identity_verification",
  partner_changes_requested: "partner",
  partner_suspended: "partner",
  partner_terminated: "partner",
  partner_back_to_review: "partner",
  account_deleted: "account",
};

export const DECISION_TEXT: Record<ModerationDecisionKind, { decision: string; scope: string }> = {
  car_rejected: {
    decision: "Odrzucenie ogłoszenia",
    scope: "Ogłoszenie nie zostanie opublikowane. Możesz je poprawić w panelu i wysłać do ponownej weryfikacji.",
  },
  car_unpublished: {
    decision: "Zdjęcie ogłoszenia z katalogu do ponownej weryfikacji",
    scope: "Od teraz ogłoszenie jest niewidoczne dla najemców, dopóki ponownie go nie zatwierdzimy.",
  },
  car_deleted: {
    decision: "Usunięcie ogłoszenia",
    scope: "Ogłoszenie wraz ze zdjęciami zostało trwale usunięte z GoMambo.",
  },
  car_paused_documents: {
    decision: "Wstrzymanie ogłoszenia",
    scope:
      "Ogłoszenie jest niewidoczne dla najemców, dopóki nie dodasz aktualnego dokumentu i jego daty w edycji auta, a my go nie sprawdzimy.",
  },
  review_hidden: {
    decision: "Ukrycie opinii",
    scope: "Opinia nie jest już widoczna w serwisie. Przechowujemy ją na wypadek sporu.",
  },
  identity_rejected: {
    decision: "Odrzucenie weryfikacji tożsamości",
    scope:
      "Dopóki weryfikacja nie zostanie zatwierdzona, nie opublikujemy Twoich aut w katalogu i nie możesz wysyłać zapytań o wynajem. Dokument i selfie możesz przesłać ponownie w każdej chwili.",
  },
  partner_changes_requested: {
    decision: "Wstrzymanie weryfikacji wypożyczalni — prośba o poprawki",
    scope: "Do czasu uzupełnienia danych lub dokumentów wypożyczalnia nie może publikować aut w GoMambo.",
  },
  partner_suspended: {
    decision: "Zawieszenie współpracy z wypożyczalnią",
    scope:
      "Od teraz auta wypożyczalni są niewidoczne w katalogu i nie można ich rezerwować, do czasu ponownej aktywacji przez GoMambo.",
  },
  partner_terminated: {
    decision: "Zakończenie współpracy z wypożyczalnią",
    scope: "Auta wypożyczalni zostały wycofane z katalogu i nie można ich rezerwować.",
  },
  partner_back_to_review: {
    decision: "Cofnięcie wypożyczalni do ponownej weryfikacji",
    scope: "Do czasu ponownej weryfikacji auta wypożyczalni są niewidoczne w katalogu i nie można ich rezerwować.",
  },
  account_deleted: {
    decision: "Usunięcie konta",
    scope:
      "Konto zostało trwale usunięte wraz z ogłoszeniami, rezerwacjami, wiadomościami i opiniami. Nie da się go przywrócić.",
  },
};

export type ModerationAutomation =
  | { kind: "human" }
  | { kind: "human_assisted"; tool: string }
  | { kind: "automated"; how: string };

/** moderation_decisions.automation, as the admin's register shows it. */
export const AUTOMATION_LABELS: Record<ModerationAutomation["kind"], string> = {
  human: "decyzja człowieka",
  human_assisted: "decyzja człowieka z pomocą narzędzia automatycznego",
  automated: "decyzja automatyczna",
};

export function automationText(a: ModerationAutomation): string {
  if (a.kind === "human") {
    return "Decyzję podjęła osoba z zespołu GoMambo, bez użycia narzędzi automatycznych.";
  }
  if (a.kind === "human_assisted") {
    return `Decyzję podjęła osoba z zespołu GoMambo. Pomocniczo korzystała z ${a.tool}.`;
  }
  return `Decyzję podjął automatycznie system GoMambo (${a.how}). Jeśli się odwołasz, sprawdzi ją osoba z zespołu GoMambo.`;
}

export const APPEAL_TEXT =
  "Jeśli nie zgadzasz się z tą decyzją, odpowiedz na tę wiadomość albo napisz na kontakt@gomambo.pl w ciągu 6 miesięcy i wyjaśnij, dlaczego uważasz ją za błędną. Rozpatrzymy odwołanie w ciągu 14 dni i odpowiemy mailem. Możesz też dochodzić swoich praw przed sądem powszechnym.";

/** The text trimmed and ending with a full stop, unless it already ends a sentence. */
export function withPeriod(t: string): string {
  const trimmed = t.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The statement as an e-mail block: a table of what, how long, why, on what
 * ground and how it was decided, then how to appeal. Every value is escaped —
 * the facts are typed by the admin, and some quote the user's own content.
 */
export function moderationStatementHtml({
  kind,
  facts,
  ground,
  automation,
  afterNotice,
}: {
  kind: ModerationDecisionKind;
  facts: string;
  ground: ModerationGround;
  automation: ModerationAutomation;
  /** The decision followed a report from someone else (content_reports). */
  afterNotice?: boolean;
}): string {
  const rows: [label: string, value: string][] = [
    ["Decyzja", DECISION_TEXT[kind].decision],
    ["Zakres i czas trwania", DECISION_TEXT[kind].scope],
    ["Uzasadnienie", facts.trim()],
    ["Podstawa", MODERATION_GROUNDS[ground].basis],
    [
      "Sposób podjęcia decyzji",
      automationText(automation) +
        (afterNotice ? " Decyzja zapadła po zgłoszeniu naruszenia, które otrzymaliśmy od innej osoby." : ""),
    ],
  ];
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top">${escapeHtml(label)}</td><td style="padding:4px 0;vertical-align:top;white-space:pre-wrap">${escapeHtml(value)}</td></tr>`
    )
    .join("");
  return `<table style="border-collapse:collapse;margin:12px 0">${body}</table><p><strong>Jak się odwołać:</strong> ${escapeHtml(APPEAL_TEXT)}</p>`;
}

/** Appended to the in-app notification (and SMS) body after the reason. */
export function moderationBodySuffix(ground: ModerationGround): string {
  return ` Podstawa: ${MODERATION_GROUNDS[ground].short}. Możesz się odwołać: odpowiedz na e-mail z decyzją albo napisz na kontakt@gomambo.pl.`;
}
