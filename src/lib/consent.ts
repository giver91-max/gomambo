export const CONSENT_COOKIE = "gomambo-cookie-consent";

export type Consent = "accepted" | "rejected" | null;

/**
 * Dispatched on window by "Ustawienia cookies" (cookie-settings-link.tsx);
 * AnalyticsConsent opens the banner again, so a consent can be changed or
 * withdrawn as easily as it was given (art. 7(3) GDPR).
 */
export const OPEN_COOKIE_SETTINGS_EVENT = "gomambo:open-cookie-settings";
