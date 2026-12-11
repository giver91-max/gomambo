// The admins' daily reminder of what has waited on GoMambo for more than a
// day (N6) — the pure half: given the rows, build the e-mail or decide there
// is nothing to send. The daily cron gathers the rows with the service role
// and sends the result to the admin alert address.
//
// Until now an admin heard about a verification, a car or a company only at
// the moment it came in (lib/identity-alerts.ts, the new-car mail); one that
// slipped past then waited silently — on 11.12 two identity verifications
// had been pending since 29.11 and 8.12.
//
// Relative imports only, no "server-only": the node tests import this file
// directly (npm run test:card).

import { escapeHtml } from "./html";
import { formatDateTimePl } from "./calendar";

/**
 * How long something has to wait on GoMambo before the digest lists it. The
 * texts below say "24 godziny" / "24 h" — change them together with this.
 */
export const ADMIN_DIGEST_MIN_AGE_HOURS = 24;

/** Rows listed per section; the rest is summed up as "… i jeszcze N". */
export const ADMIN_DIGEST_MAX_ROWS = 20;

/** One waiting item: plain text (escaped here) and since when it waits (ISO). */
export type AdminDigestRow = { label: string; waitingSince: string };

export type AdminDigestInput = {
  /** Identity verifications waiting for an admin's decision. */
  verifications: AdminDigestRow[];
  /** Cars complete on the owner's side, waiting for an admin's approval. */
  cars: AdminDigestRow[];
  /** Companies that sent a registry document, waiting for verification. */
  partners: AdminDigestRow[];
  /** Pending cars still missing something only the owner can add. */
  carsWaitingOnOwner: number;
  /** Pending companies that have not sent a registry document yet. */
  partnersWaitingOnCompany: number;
};

const SECTIONS: {
  key: "verifications" | "cars" | "partners";
  title: string;
  path: string;
  cta: string;
}[] = [
  { key: "verifications", title: "Weryfikacje tożsamości", path: "/admin/verifications", cta: "Otwórz weryfikacje" },
  { key: "cars", title: "Auta do zatwierdzenia", path: "/admin/cars", cta: "Otwórz auta" },
  { key: "partners", title: "Wypożyczalnie do weryfikacji", path: "/admin/partnerzy", cta: "Otwórz wypożyczalnie" },
];

/**
 * The digest e-mail, or null when nothing waits on GoMambo itself — also
 * when cars or companies wait on their owners: those need no action from an
 * admin, so on their own they are no reason for a mail.
 */
export function buildAdminDigest(
  input: AdminDigestInput,
  siteUrl: string
): { subject: string; html: string } | null {
  const total = input.verifications.length + input.cars.length + input.partners.length;
  if (total === 0) return null;

  const sections = SECTIONS.filter(({ key }) => input[key].length > 0)
    .map(({ key, title, path, cta }) => {
      const rows = input[key];
      const shown = rows.slice(0, ADMIN_DIGEST_MAX_ROWS);
      const rest = rows.length - shown.length;
      const items = shown
        .map(
          (row) =>
            `<li>${escapeHtml(row.label)} — czeka od ${escapeHtml(formatDateTimePl(row.waitingSince))}</li>`
        )
        .join("");
      const more = rest > 0 ? `<li>… i jeszcze ${rest}</li>` : "";
      return `
      <h3>${escapeHtml(title)} (${rows.length})</h3>
      <ul>${items}${more}</ul>
      <p><a href="${escapeHtml(siteUrl + path)}">${escapeHtml(cta)} →</a></p>`;
    })
    .join("");

  const waitingElsewhere = [
    input.carsWaitingOnOwner > 0
      ? `Auta czekające na uzupełnienie przez właściciela: ${input.carsWaitingOnOwner}`
      : null,
    input.partnersWaitingOnCompany > 0
      ? `Wypożyczalnie czekające na dokument rejestrowy: ${input.partnersWaitingOnCompany}`
      : null,
  ].filter((part): part is string => part !== null);
  const elsewhere =
    waitingElsewhere.length > 0
      ? `
      <p style="color:#666">Bez działania po stronie GoMambo (czekają ponad 24 h na właściciela lub firmę): ${escapeHtml(
        waitingElsewhere.join("; ")
      )}.</p>`
      : "";

  return {
    subject: `GoMambo: zaległe sprawdzenia (ponad 24 h) — ${total}`,
    html: `
    <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">
      <p>Te sprawy czekają na decyzję GoMambo dłużej niż 24 godziny. Przy weryfikacji tożsamości obiecujemy odpowiedź zwykle w ciągu 24 godzin.</p>${sections}${elsewhere}
      <p style="color:#888;font-size:12px">Codzienne przypomnienie GoMambo — przychodzi tylko wtedy, gdy coś czeka dłużej niż 24 godziny.</p>
    </div>
  `,
  };
}
