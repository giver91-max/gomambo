// Rules of the public report form (DSA art. 16): what may be reported, the
// categories and decisions as people read them, and the validation of what
// the form sends. Pure, no imports — the form (a client component), the
// server action and the node tests in scripts/tests share it. The CHECK
// constraints of public.content_reports (migration 0054) hold the same lists
// and limits: change both together.

/**
 * What a report points at. For "profile" and "partner" the id in the address
 * is the id of the CAR the report came from (the owner and the company are
 * shown on the car's page); target_id in the database is then the profile's
 * or the company's id.
 */
export const REPORT_TARGET_TYPES = ["car", "review", "profile", "partner", "other"] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_CATEGORIES = {
  fraud: "Oszustwo, fałszywe ogłoszenie lub podszywanie się pod kogoś",
  no_right: "Auto kradzione albo wystawione bez prawa do wynajmu",
  unsafe: "Auto niesprawne lub bez ważnego OC albo przeglądu",
  offensive: "Treść obraźliwa, nienawistna lub naruszająca dobra osobiste",
  privacy: "Ujawnienie cudzych danych osobowych lub wizerunku",
  ip: "Naruszenie praw autorskich (np. cudze zdjęcia)",
  other: "Inne naruszenie prawa lub Regulaminu",
} as const;
export type ReportCategory = keyof typeof REPORT_CATEGORIES;

/** admin: the decision form; reporter: the e-mail to the person who reported. */
export const REPORT_DECISIONS = {
  removed: {
    admin: "Usunięto lub ukryto treść",
    reporter: "Treść została usunięta lub ukryta.",
  },
  restricted: {
    admin: "Ograniczono treść (np. ogłoszenie zdjęte do poprawy)",
    reporter:
      "Ograniczyliśmy dostęp do treści (np. ogłoszenie zostało zdjęte z katalogu do czasu poprawienia).",
  },
  no_action: {
    admin: "Brak naruszenia — treść zostaje",
    reporter: "Nie stwierdziliśmy naruszenia prawa ani Regulaminu — treść pozostaje bez zmian.",
  },
} as const;
export type ReportDecision = keyof typeof REPORT_DECISIONS;

export const REPORT_STATUS_LABELS = {
  new: "Nowe",
  in_review: "W toku",
  closed: "Zamknięte",
} as const;

export const EXPLANATION_MIN = 20;
export const EXPLANATION_MAX = 5000;
export const NAME_MAX = 200;
export const EMAIL_MAX = 320;
export const URL_MAX = 2000;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

/** A link into GoMambo itself — the only kind the admin panel will render as a link. */
export function isGomamboUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.hostname === "gomambo.pl" || url.hostname.endsWith(".gomambo.pl");
  } catch {
    return false;
  }
}

/** The short number people quote back: the first 8 hex digits of the id. */
export function reportReference(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export type ParsedContentReport = {
  targetType: ReportTargetType;
  targetParamId: string | null;
  category: ReportCategory;
  explanation: string;
  contentUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
};

export function parseContentReportForm(f: {
  typ: string;
  id: string;
  category: string;
  explanation: string;
  contentUrl: string;
  reporterName: string;
  reporterEmail: string;
  goodFaith: boolean;
}): { ok: true; value: ParsedContentReport } | { ok: false; error: string } {
  let targetType: ReportTargetType = (REPORT_TARGET_TYPES as readonly string[]).includes(f.typ)
    ? (f.typ as ReportTargetType)
    : "other";
  let targetParamId: string | null = null;
  if (targetType !== "other") {
    if (isUuid(f.id)) targetParamId = f.id.toLowerCase();
    else targetType = "other";
  }

  if (!Object.prototype.hasOwnProperty.call(REPORT_CATEGORIES, f.category)) {
    return { ok: false, error: "Wybierz, czego dotyczy zgłoszenie." };
  }
  const category = f.category as ReportCategory;

  const explanation = f.explanation.trim();
  if (explanation.length < EXPLANATION_MIN) {
    return {
      ok: false,
      error: "Opisz, dlaczego ta treść narusza prawo lub Regulamin — co najmniej 20 znaków.",
    };
  }
  if (explanation.length > EXPLANATION_MAX) {
    return { ok: false, error: "Opis jest za długi — zmieść się w 5000 znakach." };
  }

  let contentUrl: string | null = null;
  if (targetType === "other") {
    const url = f.contentUrl.trim();
    if (url) {
      if (url.length > URL_MAX || !isGomamboUrl(url)) {
        return {
          ok: false,
          error:
            "Wklej link do strony w GoMambo (adres zaczynający się od https://www.gomambo.pl/) albo zostaw to pole puste i opisz w uzasadnieniu, gdzie jest ta treść.",
        };
      }
      contentUrl = url;
    }
  }

  const name = f.reporterName.trim();
  if (name.length > NAME_MAX) {
    return { ok: false, error: "Imię i nazwisko może mieć najwyżej 200 znaków." };
  }

  const email = f.reporterEmail.trim().toLowerCase();
  if (email && (email.length > EMAIL_MAX || !EMAIL_RE.test(email))) {
    return { ok: false, error: "Sprawdź adres e-mail albo zostaw to pole puste." };
  }

  if (!f.goodFaith) {
    return { ok: false, error: "Potwierdź, że zgłoszenie składasz w dobrej wierze." };
  }

  return {
    ok: true,
    value: {
      targetType,
      targetParamId,
      category,
      explanation,
      contentUrl,
      reporterName: name || null,
      reporterEmail: email || null,
    },
  };
}

/** Reports one account or one mailbox may send per hour. */
export const REPORTS_PER_HOUR = 10;
/** Receipts the form sends per hour, to all addresses together. */
export const RECEIPTS_PER_HOUR = 30;
/** Receipts one mailbox gets per day, however its address is spelled. */
export const RECEIPTS_PER_MAILBOX_PER_DAY = 5;

/**
 * The address as the limits count it: one mailbox, however it is spelled.
 * Lower case, no "+tag" (jan+1@ and jan+2@ reach the same inbox), and for
 * Gmail no dots and one domain (j.an@googlemail.com is jan@gmail.com).
 * Without this each spelling had its own hourly limit, so one inbox could be
 * sent any number of receipts. Must give the same as public.report_email_key
 * in migration 0054, which fills content_reports.reporter_email_key.
 */
export function reportEmailKey(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  if (!e) return null;
  const at = e.lastIndexOf("@");
  if (at < 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

/** Whether the receipt goes out, or which cap holds it back (the report is kept either way). */
export type ReceiptGate = "send" | "hourly_cap" | "mailbox_cap";

export function receiptGate(counts: { sentLastHour: number; sentToMailboxToday: number }): ReceiptGate {
  if (counts.sentLastHour >= RECEIPTS_PER_HOUR) return "hourly_cap";
  if (counts.sentToMailboxToday >= RECEIPTS_PER_MAILBOX_PER_DAY) return "mailbox_cap";
  return "send";
}

/**
 * "Other" content has no id, so a repeat is told by what was sent: the same
 * link, or — without one — the same description. Two different things
 * reported without a link are two reports.
 */
export function isSameOtherReport(
  earlier: { target_url: string | null; explanation: string },
  now: { contentUrl: string | null; explanation: string }
): boolean {
  if (now.contentUrl) return earlier.target_url === now.contentUrl;
  return earlier.target_url === null && earlier.explanation.trim() === now.explanation.trim();
}
