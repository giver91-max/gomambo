import Link from "next/link";
import { OPERATOR_ADDRESS, OPERATOR_NAME } from "@/lib/site";
import { CookieSettingsLink } from "@/components/cookie-settings-link";

export function SiteFooter() {
  return (
    <footer className="border-t px-4 py-6 text-sm text-muted-foreground sm:px-6">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p>
          © {new Date().getFullYear()} GoMambo · {OPERATOR_NAME}, {OPERATOR_ADDRESS}
        </p>
        <nav className="flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/regulamin" className="hover:underline">
            Regulamin
          </Link>
          <Link href="/polityka-prywatnosci" className="hover:underline">
            Polityka prywatności
          </Link>
          <Link href="/zglos-naruszenie" className="hover:underline">
            Zgłoś naruszenie
          </Link>
          <CookieSettingsLink className="hover:underline" />
          <a href="mailto:kontakt@gomambo.pl" className="hover:underline">
            Kontakt
          </a>
        </nav>
      </div>
      {/* DSA art. 11 and 12: one contact point for authorities and users, and its languages. */}
      <p className="mx-auto mt-2 max-w-5xl text-xs">
        Punkt kontaktowy DSA dla organów i użytkowników: kontakt@gomambo.pl (po polsku i angielsku) ·
        DSA point of contact: kontakt@gomambo.pl (Polish, English)
      </p>
    </footer>
  );
}
