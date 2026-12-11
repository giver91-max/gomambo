"use client";

import { OPEN_COOKIE_SETTINGS_EVENT } from "@/lib/consent";

/**
 * Opens the cookie banner again (AnalyticsConsent listens for the event), so
 * the analytics consent can be changed or withdrawn at any time. A button,
 * styled by the caller like the links next to it.
 */
export function CookieSettingsLink({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      className={className}
      style={style}
      onClick={() => window.dispatchEvent(new Event(OPEN_COOKIE_SETTINGS_EVENT))}
    >
      Ustawienia cookies
    </button>
  );
}
