// The maintenance gate's rule, kept free of server imports so the node
// tests in scripts/tests can load it directly. Mirrored in the database by
// public.maintenance_allows_caller() and public.enforce_booking_maintenance_gate()
// (migration 0054) — change both together.

export type MaintenanceProfile = {
  role: string | null;
  maintenance_bypass: boolean | null;
} | null;

/**
 * Whether this account may start a rental (an inquiry, its first payment, an
 * extension) right now. While maintenance_mode is on only an admin or an
 * account with profiles.maintenance_bypass may — the same rule the catalogue
 * pages apply to what they show.
 *
 * An admin counts as one only once the session has passed two-step
 * verification, or the account does not have it switched on
 * (`adminPassedMfa`, from sessionPassesMfa in src/lib/admin-guard.ts): the
 * database's maintenance_allows_caller() asks public.is_admin(), which
 * requires aal2 then. maintenance_bypass belongs to the account, not to an
 * admin session, so it needs no code — in the database too.
 */
export function maintenanceAllows(
  maintenanceMode: boolean,
  profile: MaintenanceProfile,
  adminPassedMfa: boolean
): boolean {
  if (!maintenanceMode) return true;
  if (profile?.maintenance_bypass === true) return true;
  return profile?.role === "admin" && adminPassedMfa;
}

/**
 * The rental of this booking has been paid (and possibly refunded since).
 * Such a booking went through the gate when it was paid, or was paid before
 * maintenance was switched on; its deposit and extra charges are settled even
 * during maintenance. An allow-list: a payment status added later counts as
 * unpaid until someone decides otherwise.
 */
export function rentalAlreadyPaid(paymentStatus: string | null | undefined): boolean {
  return (
    paymentStatus === "paid" ||
    paymentStatus === "partially_refunded" ||
    paymentStatus === "refunded"
  );
}

// Same text as the exception in public.enforce_booking_maintenance_gate() (0054).
export const MAINTENANCE_BOOKING_BLOCKED =
  "Katalog GoMambo jest chwilowo zamknięty, więc rezerwacje i płatności są wstrzymane. Spróbuj ponownie później.";

export const MAINTENANCE_CHECK_FAILED =
  "Nie udało się sprawdzić, czy przyjmujemy teraz rezerwacje. Spróbuj ponownie za chwilę.";

// An admin account with two-step verification on, signed in without the
// code. The code page is reached through the admin panel (the middleware
// asks for it there), not by refreshing the car page.
export const MAINTENANCE_ADMIN_NEEDS_CODE =
  "Katalog GoMambo jest chwilowo zamknięty. Konto administratora może teraz rezerwować i płacić dopiero po potwierdzeniu logowania kodem: wejdź do panelu administratora, wpisz kod z aplikacji uwierzytelniającej i spróbuj ponownie.";
