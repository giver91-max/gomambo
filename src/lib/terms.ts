/**
 * Which Regulamin a user has accepted, so that a rewrite can be put in front
 * of everyone again (see middleware and /akceptacja-regulaminu).
 *
 * Bump CURRENT_TERMS_VERSION and its label (which /regulamin prints as the
 * date of the last update) on the day a new text is published. Every
 * signed-in user is then asked to accept it before using the dashboard.
 */
export const CURRENT_TERMS_VERSION = "2026-11-12";
export const CURRENT_TERMS_LABEL = "12 listopada 2026";

/** Whether a profile's accepted Regulamin (profiles.terms_version, 0051) is the one in force. */
export function hasAcceptedCurrentTerms(version: string | null | undefined): boolean {
  return version === CURRENT_TERMS_VERSION;
}

/**
 * The wording of the biometric consent shown before identity verification,
 * stored with each verification (and in consent_events) so it can be shown
 * later what someone agreed to. Bump it whenever BIOMETRIC_CONSENT_TEXT or
 * BIOMETRIC_CONSENT_DETAILS change. The Regulamin version above is separate.
 *
 * Since 2026-12-11 the consent is voluntary: without it the photos are
 * checked by a person and never sent to AWS (art. 9(2)(a) and recital 42
 * GDPR — refusing must not cost the service).
 */
export const BIOMETRIC_CONSENT_VERSION = "2026-12-15";

/**
 * How long a selfie is kept after the decision on it (identity verification:
 * approved/rejected; pre-pickup selfie: the host's confirmation or the
 * planned end of the rental). Used by the selfie-retention job and printed in
 * the consent texts and the privacy policy — changing it means changing those
 * texts too, and bumping BIOMETRIC_CONSENT_VERSION.
 *
 * While SELFIE_RETENTION_ENABLED (lib/selfie-retention.ts) is false nothing
 * deletes by age, so the consent texts and the policy promise only what does
 * happen: deletion at the next verification, at a withdrawal or with the
 * account. Switching the job on means restoring the "N dni po decyzji"
 * wording here and in policy §6 and bumping BIOMETRIC_CONSENT_VERSION;
 * scripts/tests/privacy-texts.test.mts checks the texts against the flag.
 */
export const SELFIE_RETENTION_DAYS = 30;

/** The checkbox label. */
export const BIOMETRIC_CONSENT_TEXT =
  "Wyrażam wyraźną zgodę na przetwarzanie moich danych biometrycznych: automatyczne porównanie mojego selfie ze zdjęciem w prawie jazdy w usłudze Amazon Rekognition (Amazon Web Services, serwery w Unii Europejskiej), żeby potwierdzić, że dokument należy do mnie.";

/** Shown under the checkbox: who, why, the automatic decision, how long, withdrawal, voluntariness. */
export const BIOMETRIC_CONSENT_DETAILS: readonly string[] = [
  "Kto: administratorem danych jest operator GoMambo (dane w Polityce prywatności); porównanie wykonuje na jego zlecenie Amazon Web Services (usługa Amazon Rekognition) na serwerach w Unii Europejskiej.",
  "Po co: żeby sprawdzić, czy osoba na selfie to ta sama osoba co na zdjęciu w prawie jazdy — to chroni właścicieli aut i najemców przed wynajmem na cudzy dokument.",
  "Decyzja automatyczna: gdy twarze są zgodne w co najmniej 99%, w kadrze jest jedna osoba, dokument jest prawem jazdy, data ważności (pole 4b) nie minęła, a selfie jest ostre — konto zostaje zatwierdzone od razu. W każdym innym przypadku decyduje człowiek z zespołu GoMambo. Automat nigdy nie odrzuca weryfikacji. Masz prawo poprosić, żeby decyzję sprawdził człowiek, przedstawić swoje stanowisko i zakwestionować decyzję — napisz na kontakt@gomambo.pl.",
  "Jak długo: selfie i wynik porównania (procent zgodności) przechowujemy do kolejnej weryfikacji (poprzednie zdjęcia usuwamy w chwili zapisania nowych), do wycofania zgody albo do usunięcia konta.",
  "Wycofanie: zgodę możesz wycofać w każdej chwili przyciskiem „Wycofaj zgodę biometryczną” w profilu albo pisząc na kontakt@gomambo.pl. Usuniemy wtedy selfie i wynik porównania, a weryfikację trzeba będzie powtórzyć (można to zrobić bez porównania twarzy). Wycofanie nie wpływa na zgodność z prawem przetwarzania przed wycofaniem.",
  "Zgoda jest dobrowolna. Bez niej zdjęcia sprawdzi ręcznie człowiek z zespołu GoMambo (zwykle w ciągu 24 godzin), a zdjęć nie wysyłamy do Amazon Web Services.",
];

/**
 * Before pickup: what the host sees. Required — it is how the check works,
 * not a consent to biometric processing.
 */
export const BOOKING_SHARE_ACK_TEXT =
  "Rozumiem, że osoba wydająca mi auto zobaczy to selfie oraz zdjęcia mojego prawa jazdy, żeby potwierdzić, że to ja odbieram auto i że prawo jazdy jest ważne. Dostęp kończy się w chwili potwierdzenia.";

/** Before pickup: the optional automatic comparison. */
export const BOOKING_BIOMETRIC_CONSENT_TEXT =
  "Wyrażam wyraźną zgodę na automatyczne porównanie tego selfie ze zdjęciem w moim prawie jazdy w usłudze Amazon Rekognition (Amazon Web Services, serwery w Unii Europejskiej). Wynik (procent zgodności) zobaczy osoba wydająca auto jako podpowiedź. Zgoda jest dobrowolna — bez niej osoba wydająca auto porówna zdjęcia sama.";

export const BOOKING_SELFIE_RETENTION_NOTE =
  "Selfie przechowujemy do usunięcia konta. Zgodę na automatyczne porównanie możesz wycofać w profilu — usuniemy wtedy wynik porównania, a selfie zaraz po potwierdzeniu tożsamości przez osobę wydającą auto (od razu, jeśli już to zrobiła).";
