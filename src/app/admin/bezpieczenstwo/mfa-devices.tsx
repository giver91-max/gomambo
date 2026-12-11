"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { formatDatePl } from "@/lib/calendar";
import { MFA_NETWORK_MESSAGE, mfaErrorMessage, type MfaDevice } from "@/lib/admin-mfa";

export function MfaDevices({ devices }: { devices: MfaDevice[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleRemove(device: MfaDevice) {
    const question =
      devices.length === 1
        ? "Wyłączyć weryfikację dwuetapową? Panel admina będzie chroniony tylko hasłem."
        : `Usunąć urządzenie „${device.name}”? Kody z niego przestaną działać.`;
    if (!window.confirm(question)) return;

    setError(null);
    startTransition(async () => {
      try {
        // Auth asks for an aal2 session to remove a confirmed factor — and with
        // two-step verification on, this page is only reachable on one.
        const supabase = createClient();
        const { error: unenrollError } = await supabase.auth.mfa.unenroll({ factorId: device.id });
        if (unenrollError) {
          setError(mfaErrorMessage(unenrollError));
          return;
        }
        // Auth drops the sessions confirmed with the removed factor back to
        // aal1; a fresh token says so, and if another device is left the
        // middleware asks for a code from it.
        await supabase.auth.refreshSession();
        router.refresh();
      } catch {
        setError(MFA_NETWORK_MESSAGE);
      }
    });
  }

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-lg border">
        {devices.map((device) => (
          <li key={device.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="text-sm">
              {device.name}
              {device.createdAt ? ` · dodane ${formatDatePl(device.createdAt)}` : ""}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={() => handleRemove(device)}
            >
              Usuń
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
