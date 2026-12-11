"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import QRCode from "react-qr-code";
import { createClient } from "@/lib/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  MFA_CODE_FORMAT_MESSAGE,
  MFA_ISSUER,
  MFA_NETWORK_MESSAGE,
  mfaErrorMessage,
  normalizeTotpCode,
} from "@/lib/admin-mfa";

type PendingEnrolment = { factorId: string; uri: string; secret: string };

/**
 * Turning two-step verification on, or adding a backup device. Nothing is
 * enforced until the first code is confirmed: an enrolment left half-way is an
 * 'unverified' factor, which neither the middleware nor is_admin() counts, and
 * the next attempt clears it away.
 */
export function MfaEnroll({ hasFactor }: { hasFactor: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<PendingEnrolment | null>(null);
  const [name, setName] = useState(hasFactor ? "Zapasowe urządzenie" : "Telefon");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleStart() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const supabase = createClient();
        const { data: list, error: listError } = await supabase.auth.mfa.listFactors();
        if (listError) {
          setError(mfaErrorMessage(listError));
          return;
        }
        // Left behind by an enrolment that was never confirmed (a closed tab,
        // "Anuluj" that did not get through). Auth would refuse a second one
        // under the same name.
        for (const factor of list.all) {
          if (factor.status === "unverified") {
            await supabase.auth.mfa.unenroll({ factorId: factor.id });
          }
        }
        const { data, error: enrollError } = await supabase.auth.mfa.enroll({
          factorType: "totp",
          issuer: MFA_ISSUER,
          friendlyName: name.trim() || "Telefon",
        });
        if (enrollError) {
          setError(mfaErrorMessage(enrollError));
          return;
        }
        setCode("");
        setPending({ factorId: data.id, uri: data.totp.uri, secret: data.totp.secret });
      } catch {
        setError(MFA_NETWORK_MESSAGE);
      }
    });
  }

  function handleConfirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pending) return;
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
          factorId: pending.factorId,
          code: normalized,
        });
        if (verifyError) {
          setError(mfaErrorMessage(verifyError));
          setCode("");
          return;
        }
        setPending(null);
        setCode("");
        setNotice(
          hasFactor
            ? "Zapasowe urządzenie zostało dodane."
            : "Weryfikacja dwuetapowa jest włączona. Przy następnym logowaniu panel poprosi o kod z aplikacji."
        );
        // The layout drops the banner and the page lists the device.
        router.refresh();
      } catch {
        setError(MFA_NETWORK_MESSAGE);
      }
    });
  }

  function handleCancel() {
    if (!pending) return;
    const factorId = pending.factorId;
    setError(null);
    startTransition(async () => {
      try {
        // An unconfirmed factor counts for nothing, so a failure here is
        // harmless — the next attempt clears it anyway.
        await createClient().auth.mfa.unenroll({ factorId });
      } catch {
        // ignored, see above
      }
      setPending(null);
      setCode("");
    });
  }

  if (pending) {
    return (
      <form onSubmit={handleConfirm} className="space-y-4 rounded-lg border p-4">
        <div className="space-y-2">
          <p className="text-sm font-medium">1. Zeskanuj kod QR aplikacją uwierzytelniającą.</p>
          {/* An inline SVG: no data: URL, so nothing for a future CSP to allow. */}
          <div className="w-fit rounded bg-white p-3">
            <QRCode value={pending.uri} size={192} />
          </div>
          <p className="text-sm text-muted-foreground">
            Nie możesz zeskanować? Wpisz w aplikacji ten klucz ręcznie:
          </p>
          <code className="block break-all font-mono text-sm">
            {pending.secret.replace(/(.{4})/g, "$1 ").trim()}
          </code>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">2. Wpisz 6-cyfrowy kod, który pokazuje aplikacja.</p>
          <Label htmlFor="mfa-enroll-code">Kod z aplikacji</Label>
          <Input
            id="mfa-enroll-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="max-w-40"
          />
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={isPending}>
            {isPending ? "Sprawdzam…" : hasFactor ? "Potwierdź i dodaj" : "Potwierdź i włącz"}
          </Button>
          <Button type="button" variant="outline" disabled={isPending} onClick={handleCancel}>
            Anuluj
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="mfa-device-name">Nazwa urządzenia</Label>
        <Input
          id="mfa-device-name"
          maxLength={40}
          placeholder="np. Telefon"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="max-w-xs"
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
      <Button type="button" disabled={isPending} onClick={handleStart}>
        {isPending
          ? "Chwileczkę…"
          : hasFactor
            ? "Dodaj zapasowe urządzenie"
            : "Włącz weryfikację dwuetapową"}
      </Button>
    </div>
  );
}
