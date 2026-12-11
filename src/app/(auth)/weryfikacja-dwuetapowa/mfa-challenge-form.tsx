"use client";

import { useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  MFA_CODE_FORMAT_MESSAGE,
  MFA_NETWORK_MESSAGE,
  mfaErrorMessage,
  normalizeTotpCode,
  type MfaDevice,
} from "@/lib/admin-mfa";

/**
 * The code goes to Supabase Auth from the browser, as in Supabase's own
 * guide: challenge and verify then come from the same IP, and Auth's attempt
 * limit counts against the person's address rather than the server's.
 */
export function MfaChallengeForm({
  devices,
  redirectTo,
}: {
  devices: MfaDevice[];
  redirectTo: string;
}) {
  const [factorId, setFactorId] = useState(devices[0]?.id ?? "");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const normalized = normalizeTotpCode(code);
    if (!normalized) {
      setError(MFA_CODE_FORMAT_MESSAGE);
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const supabase = createClient();
        const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
          factorId,
          code: normalized,
        });
        if (verifyError) {
          setError(mfaErrorMessage(verifyError));
          setCode("");
          return;
        }
        // A full load, so the middleware and the layouts see the new aal2
        // cookie rather than a client-side cache of the gated page.
        window.location.assign(redirectTo);
      } catch {
        setError(MFA_NETWORK_MESSAGE);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {devices.length > 1 && (
        <div className="space-y-2">
          <Label htmlFor="mfa-device">Urządzenie</Label>
          <select
            id="mfa-device"
            value={factorId}
            onChange={(e) => setFactorId(e.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="mfa-code">Kod z aplikacji</Label>
        <Input
          id="mfa-code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={7}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Sprawdzam…" : "Potwierdź"}
      </Button>
    </form>
  );
}
