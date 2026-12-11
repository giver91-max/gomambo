"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";

/** Shown by the admin layout while the account has no confirmed second factor. */
export function MfaBanner() {
  const pathname = usePathname();
  if (pathname.startsWith("/admin/bezpieczenstwo")) return null;

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-yellow-600/30 bg-yellow-600/10 p-3">
      <div>
        <p className="font-medium">Włącz weryfikację dwuetapową</p>
        <p className="text-sm text-muted-foreground">
          Panel admina pokazuje dokumenty i zdjęcia twarzy użytkowników, a chroni go dziś tylko
          hasło. Po włączeniu przy logowaniu trzeba będzie wpisać też kod z aplikacji w telefonie.
        </p>
      </div>
      <Link href="/admin/bezpieczenstwo" className={buttonVariants({ size: "sm" })}>
        Włącz teraz
      </Link>
    </div>
  );
}
