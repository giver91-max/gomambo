export type ProfileRole = "owner" | "admin";

// A professional rental company. Deliberately NOT a role on profiles: a
// company is not a login, it has many members, and its legal identity must
// not sit on a row a booking counterparty can read (migration 0042).
export type PartnerStatus = "draft" | "pending" | "active" | "suspended" | "terminated";
export type PartnerMemberRole = "owner" | "manager" | "staff";
export type PartnerDocumentKind =
  | "krs"
  | "ceidg"
  | "nip_confirmation"
  | "insurance"
  | "other";

// Public half — what a customer is shown about who is renting them the car.
export type Partner = {
  id: string;
  trade_name: string;
  city: string | null;
  description: string | null;
  logo_path: string | null;
  status: PartnerStatus;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
};

// Members and admins only.
export type PartnerPrivate = {
  partner_id: string;
  legal_name: string | null;
  nip: string | null;
  regon: string | null;
  krs: string | null;
  address_street: string | null;
  address_postal_code: string | null;
  address_city: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  stripe_connect_account_id: string | null;
  stripe_connect_onboarded: boolean;
  updated_at: string;
};

export type PartnerMember = {
  partner_id: string;
  profile_id: string;
  role: PartnerMemberRole;
  created_at: string;
};

export type PartnerDocument = {
  id: string;
  partner_id: string;
  kind: PartnerDocumentKind;
  storage_path: string;
  original_name: string | null;
  valid_until: string | null;
  verified_at: string | null;
  verified_by: string | null;
  created_at: string;
};
export type CarStatus = "pending" | "approved" | "rejected" | "paused";

export type Profile = {
  id: string;
  role: ProfileRole;
  full_name: string;
  phone: string | null;
  avatar_path: string | null;
  notify_email: boolean;
  notify_sms: boolean;
  terms_accepted_at: string | null;
  /** Which Regulamin was accepted (0051); see src/lib/terms.ts. */
  terms_version: string | null;
  stripe_connect_account_id: string | null;
  stripe_connect_onboarded: boolean;
  // Lets this account browse/book while the site is in maintenance mode.
  maintenance_bypass: boolean;
  created_at: string;
};

// What a user session may read about SOMEONE ELSE (0054): name and avatar of
// yourself and of the people you share a booking or a conversation with;
// admins see everyone. Phone, payout account, role and settings live only in
// profiles, which answers a session with its own row.
export type ProfileCard = {
  id: string;
  full_name: string;
  avatar_path: string | null;
};

// Per-owner platform commission override (fleet promo). Fraction 0–1,
// strictly < 1; no row = platform default (see src/lib/commission.ts).
export type OwnerCommissionOverride = {
  owner_id: string;
  commission_rate: number;
  commission_rate_until: string | null;
  updated_at: string;
};

export type VehicleType =
  | "sedan"
  | "kombi"
  | "hatchback"
  | "suv"
  | "van"
  | "dostawczy"
  | "sportowe"
  | "kabriolet"
  | "elektryczne"
  | "inne";
export type FuelType = "benzyna" | "diesel" | "hybryda" | "elektryczny" | "lpg";
export type Transmission = "manualna" | "automatyczna";
export type CancellationPolicy = "flexible" | "moderate" | "strict";
export type FuelPolicy = "full_to_full" | "same_level" | "included";
export type FuelLevel = "empty" | "quarter" | "half" | "three_quarters" | "full";

export type Car = {
  id: string;
  owner_id: string;
  brand: string;
  model: string;
  year: number;
  price_per_day: number;
  city: string;
  description: string | null;
  status: CarStatus;
  rejection_reason: string | null;
  // Set when the car is operated by a professional Partner rather than an
  // individual. owner_id stays the acting person — payouts and conversations
  // hang off it (migration 0042).
  partner_id: string | null;
  // Peer-to-peer listings keep the instant book they have today; Partner
  // cars are created with false, because Rafał's decision is that a Partner
  // confirms each booking.
  instant_book: boolean;
  vehicle_type: VehicleType | null;
  fuel_type: FuelType | null;
  transmission: Transmission | null;
  seats: number | null;
  mileage_limit_km: number | null;
  mileage_overage_fee_per_km: number | null;
  fuel_policy: FuelPolicy | null;
  security_deposit_amount: number | null;
  price_per_month: number | null;
  delivery_available: boolean;
  delivery_info: string | null;
  cancellation_policy: CancellationPolicy;
  created_at: string;
  updated_at: string;
};

/** Where the owner made the rental-right statement (0054): the add-a-car
 *  form, the edit form, or the confirm step for a car GoMambo prepared. */
export type RentalRightSource = "owner_new_car" | "owner_edit" | "owner_confirm";

// Kept off public.cars on purpose: an approved listing is world-readable and
// RLS filters rows, never columns, so anything here would otherwise be served
// to anonymous REST clients along with the price (migration 0037).
export type CarPrivate = {
  car_id: string;
  registration_number: string | null;
  insurance_document_path: string | null;
  /** Last day the uploaded OC policy covers (0051). */
  insurance_valid_until: string | null;
  /** Last day of the current technical inspection (0051). */
  inspection_valid_until: string | null;
  /** When the OWNER declared they may rent the car out (0051); never made by an admin for them (0054). */
  rental_right_confirmed_at: string | null;
  /** The account that made the statement (0054); NULL for statements recorded before 0054. */
  rental_right_confirmed_by: string | null;
  /** Where the owner made it (0054). */
  rental_right_source: RentalRightSource | null;
  /** Day the daily job last reminded the owner about these dates. */
  documents_reminded_on: string | null;
  updated_at: string;
};

export type CarImage = {
  id: string;
  car_id: string;
  storage_path: string;
  position: number;
  created_at: string;
};

export type CarAvailability = {
  id: string;
  car_id: string;
  date: string;
  created_at: string;
};

export type Favorite = {
  id: string;
  user_id: string;
  car_id: string;
  created_at: string;
};

export type BookingStatus = "requested" | "accepted" | "declined" | "cancelled" | "completed";
export type PaymentStatus = "unpaid" | "paid" | "refunded" | "partially_refunded" | "failed";

// Stripe Checkout, or a bank transfer an admin confirms by hand.
export type PaymentMethod = "stripe" | "bank_transfer";

export type Booking = {
  id: string;
  car_id: string;
  owner_id: string;
  renter_id: string;
  start_date: string;
  end_date: string;
  status: BookingStatus;
  pickup_odometer_km: number | null;
  pickup_fuel_level: FuelLevel | null;
  return_odometer_km: number | null;
  return_fuel_level: FuelLevel | null;
  total_price: number | null;
  platform_fee_amount: number | null;
  stripe_checkout_session_id: string | null;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod;
  // The deposit and the renter's fee for handling it, both pinned when the
  // booking is made (0052) so a later change to the listing can't move them.
  // The money itself lives in booking_deposits. The old manual-capture
  // columns (deposit_status, stripe_deposit_payment_intent_id) are still in
  // the table until a cleanup migration drops them, but nothing reads them.
  deposit_amount: number | null;
  deposit_fee_amount: number | null;
  created_at: string;
  updated_at: string;
  pickup_instructions_sent_at: string | null;
};

// The security deposit since 0052: a real payment on GoMambo's Stripe
// balance, one row per booking, written only by the service role. See
// src/lib/deposit.ts for the rules and deposit-service.ts for the moves.
export type DepositState =
  | "requested"
  | "processing"
  | "paid"
  | "in_review"
  | "retention_pending"
  | "retention_objected"
  | "transferring"
  | "transfer_failed"
  | "settled"
  | "voided"
  | "disputed";

export type DepositDecision =
  | "vehicle_ok"
  | "auto"
  | "retained"
  | "cancelled"
  | "late_payment"
  | "admin";

export type DepositRefundStatus = "pending" | "succeeded" | "failed";

export type BookingDeposit = {
  booking_id: string;
  amount: number;
  fee_amount: number;
  status: DepositState;
  requested_at: string;
  due_at: string | null;
  reminded_at: string | null;
  overdue_notified_at: string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  payment_method_type: string | null;
  paid_amount: number | null;
  paid_at: string | null;
  review_started_at: string | null;
  review_deadline: string | null;
  decision: DepositDecision | null;
  decided_at: string | null;
  decided_by: string | null;
  // Whether the fee comes back with the deposit, recorded by a cancellation
  // before it flips the booking's status; null when the booking was never
  // cancelled through the app.
  cancel_fee_refund: boolean | null;
  retained_amount: number | null;
  retention_reason: string | null;
  retained_at: string | null;
  objection_deadline: string | null;
  objected_at: string | null;
  objection_comment: string | null;
  transfer_amount: number | null;
  stripe_transfer_id: string | null;
  transfer_attempts: number;
  transfer_claimed_at: string | null;
  transferred_at: string | null;
  transfer_failure_reason: string | null;
  stripe_transfer_reversal_id: string | null;
  transfer_reversed_at: string | null;
  refund_amount: number;
  refund_status: DepositRefundStatus | null;
  stripe_refund_id: string | null;
  refund_attempts: number;
  refund_requested_at: string | null;
  refunded_at: string | null;
  refund_failure_reason: string | null;
  // Lease of the server call sending a refund right now (pushDepositRefund).
  refund_lock_until: string | null;
  stripe_dispute_id: string | null;
  disputed_at: string | null;
  hold_alerted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type BookingExtraChargeStatus = "requested" | "paid" | "cancelled";

export type BookingExtraCharge = {
  id: string;
  booking_id: string;
  amount_pln: number;
  reason: string;
  status: BookingExtraChargeStatus;
  payment_method: PaymentMethod;
  stripe_checkout_session_id: string | null;
  created_at: string;
};

export type BookingExtensionStatus = "pending" | "paid" | "expired";

export type BookingExtension = {
  id: string;
  booking_id: string;
  new_end_date: string;
  additional_amount_pln: number;
  status: BookingExtensionStatus;
  stripe_checkout_session_id: string | null;
  // Platform fee Stripe took on this extension (null before 0033 / unpaid).
  platform_fee_pln: number | null;
  // Set when the extension's own Stripe charge was refunded on cancellation.
  refunded_at: string | null;
  created_at: string;
};

export type TripPhotoStage = "pickup" | "return";

export type TripPhoto = {
  id: string;
  booking_id: string;
  uploader_id: string;
  stage: TripPhotoStage;
  storage_path: string;
  created_at: string;
};

export type Review = {
  id: string;
  booking_id: string;
  car_id: string;
  reviewer_id: string;
  reviewee_id: string;
  rating: number;
  comment: string | null;
  created_at: string;
  deleted_at: string | null;
};

export type Conversation = {
  id: string;
  car_id: string;
  owner_id: string;
  renter_id: string;
  created_at: string;
};

export type Message = {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: string;
  read_at: string | null;
  deleted_at: string | null;
};

export type SiteSettings = {
  id: number;
  maintenance_mode: boolean;
  updated_at: string;
};

export type AdminConversation = {
  id: string;
  user_id: string;
  created_at: string;
};

export type AdminChatMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: string;
  read_at: string | null;
  deleted_at: string | null;
};

export type AdminNotification = {
  id: string;
  type:
    | "new_registration"
    | "new_car_pending"
    | "new_identity_verification"
    | "new_referral"
    | "commission_fallback"
    | "refund_failed"
    // Only on rows written before 0052 — the manual-capture deposit is gone.
    | "deposit_release_failed"
    | "bank_transfer_declared"
    | "damage_reported"
    | "booking_verification_escalated"
    | "new_partner_pending"
    | "deposit_refund_failed"
    | "deposit_transfer_failed"
    | "deposit_overdue"
    | "deposit_objection"
    | "payment_disputed"
    // A report of illegal content (DSA art. 16) waiting in /admin/naruszenia (0054).
    | "content_reported";
  body: string;
  link: string | null;
  created_at: string;
  deleted_at: string | null;
};

export type Referral = {
  id: string;
  referrer_id: string;
  referred_id: string;
  created_at: string;
};

// 'withdrawn' (0054): the biometric consent was withdrawn, the selfie and the
// comparison result are gone, and the identity has to be verified again.
export type IdentityVerificationStatus = "pending" | "approved" | "rejected" | "withdrawn";
export type FaceMatchResult = "not_run" | "match" | "no_match" | "error";
export type VerificationMethod = "manual" | "phone_handoff";

/** Why the automatic approval did or did not pass a verification (0047). */
export type AutoReview = {
  /** Failed gates, in the reviewer's language. Empty when it passed. */
  reasons: string[];
  /** Field 4b of the licence as read, or null when unreadable. */
  licenceExpiry: string | null;
  licenceExpired: boolean | null;
  /** 4b empty on a pre-2013 licence: probably indefinite (valid to
   *  19.01.2033). A hint for the reviewer, never an automatic approval.
   *  Absent on reviews stored before this existed. */
  licencePossiblyIndefinite?: boolean;
  /** A human rejection blocked the automat regardless of the gates. */
  previouslyRejected: boolean;
};

export type IdentityVerification = {
  id: string;
  user_id: string;
  document_path: string;
  document_back_path: string | null;
  selfie_path: string | null;
  status: IdentityVerificationStatus;
  rejection_reason: string | null;
  face_match_score: number | null;
  face_match_result: FaceMatchResult;
  verification_method: VerificationMethod;
  /** Biometric consent for the CURRENT photos (per submission since 0054).
   *  Null = submitted without consent: a human reviews it, Rekognition is
   *  never called. */
  biometric_consent_at: string | null;
  /** Which consent wording was accepted (0051); see src/lib/terms.ts. */
  biometric_consent_version: string | null;
  /** When the user withdrew the consent given for the current photos (0054).
   *  Cleared by a new submission. */
  biometric_consent_withdrawn_at: string | null;
  /** When the current approved/rejected decision was reached (0054). Stamped
   *  by a trigger, never trusted from the caller; null while pending or
   *  withdrawn. The selfie is deleted SELFIE_RETENTION_DAYS after it. */
  decided_at: string | null;
  /** When the selfie was deleted, by retention or withdrawal (0054). Cleared
   *  by a new submission. */
  selfie_purged_at: string | null;
  /** When the admins were last alerted about this verification (0046). */
  admin_alerted_at: string | null;
  auto_review: AutoReview | null;
  created_at: string;
  updated_at: string;
};

// Every attempt that is about to call Amazon Rekognition, recorded BEFORE the
// call so the limits in src/lib/identity-check-limits.ts can count refusals
// too (0054). Service role only; RLS on, no policies.
export type IdentityCheckKind = "desktop_submit" | "phone_photo" | "phone_finalize" | "booking_selfie";

export type IdentityCheckAttempt = {
  id: string;
  user_id: string;
  kind: IdentityCheckKind;
  /** The phone session; set exactly for phone_photo and phone_finalize. */
  handoff_id: string | null;
  created_at: string;
};

// History of biometric consents and withdrawals, the proof required by
// art. 7(1) GDPR (0054). Written only by the service role; a user reads
// their own rows, the admin all of them.
export type ConsentEventContext =
  | "identity_desktop"
  | "identity_phone"
  | "booking_pickup"
  | "profile"
  | "admin_on_request";

export type ConsentEvent = {
  id: string;
  user_id: string;
  kind: "biometric";
  action: "granted" | "withdrawn";
  /** Consent wording version (src/lib/terms.ts); null when unknown. */
  version: string | null;
  context: ConsentEventContext;
  booking_id: string | null;
  created_at: string;
};

export type HandoffStatus =
  | "pending"
  | "code_sent"
  | "claimed"
  | "photos_uploaded"
  | "completed"
  | "expired"
  | "cancelled";

export type IdentityVerificationHandoff = {
  id: string;
  user_id: string;
  token: string;
  email: string;
  code_hash: string | null;
  code_expires_at: string | null;
  code_attempts: number;
  code_send_count: number;
  code_last_sent_at: string | null;
  status: HandoffStatus;
  claimed_at: string | null;
  handoff_expires_at: string;
  document_front_path: string | null;
  document_back_path: string | null;
  selfie_path: string | null;
  document_front_uploaded_at: string | null;
  document_back_uploaded_at: string | null;
  selfie_uploaded_at: string | null;
  result_identity_verification_id: string | null;
  /** Whether the face comparison was consented to on the phone (0054).
   *  false: no Rekognition call at all, a human reviews the photos. */
  biometric_consent: boolean;
  created_at: string;
  updated_at: string;
};

export type AdminNotificationRead = {
  id: string;
  notification_id: string;
  user_id: string;
  read_at: string;
};

export type NotificationType =
  | "car_approved"
  | "car_rejected"
  | "booking_accepted"
  | "booking_declined"
  | "booking_cancelled"
  | "identity_verification_approved"
  | "identity_verification_rejected"
  | "booking_paid"
  | "deposit_captured"
  | "booking_confirmed"
  | "extra_charge_requested"
  | "booking_extended"
  | "payment_failed"
  | "damage_reported"
  | "booking_verification_requested"
  | "booking_verification_approved"
  | "booking_verification_pending_owner"
  // An OC policy or inspection about to run out, or the listing paused because it did (0051).
  | "car_documents"
  // The security deposit (0052). Keeping part of it still uses deposit_captured.
  | "deposit_requested"
  | "deposit_paid"
  | "deposit_review"
  | "deposit_refunded"
  | "deposit_overdue"
  | "deposit_objection"
  // GoMambo's decision about a rental company (0053). Rows from before it
  // carry car_approved / car_rejected with a /dashboard/firma link.
  | "partner_approved"
  | "partner_changes_requested"
  | "partner_status_changed"
  // The statement of reasons for a moderation decision (DSA art. 17, 0054):
  // a listing taken out of the catalogue or deleted, a review hidden.
  | "car_unpublished"
  | "review_hidden";

export type DamageReportStatus = "open" | "resolved";

// Filed by either side of a rental; reaches the other party AND GoMambo.
// No client insert policy — the server action writes it, so nobody can file
// a report in the counterparty's name.
export type DamageReport = {
  id: string;
  booking_id: string;
  reporter_id: string;
  reporter_role: "owner" | "renter";
  description: string;
  status: DamageReportStatus;
  created_at: string;
  resolved_at: string | null;
};

// Separate table, not a column: the report row is readable by both booking
// participants, and RLS cannot hide a column from them (migration 0039).
export type DamageReportNote = {
  report_id: string;
  note: string;
  updated_at: string;
};

// Per-BOOKING re-verification shortly before pickup. identity_verifications
// is per USER and approved once, which does not catch an account handed to
// someone else afterwards — the risk that actually matters at handover.
export type BookingVerification = {
  booking_id: string;
  status: "pending_renter" | "pending_owner" | "approved" | "escalated";
  selfie_path: string | null;
  face_match_result: FaceMatchResult | null;
  face_match_score: number | null;
  requested_at: string;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  escalated_at: string | null;
  reminder_sent_at: string | null;
  /** Consent to compare THIS selfie automatically (0054); null = the owner
   *  compares the photos alone, Rekognition is not called. */
  biometric_consent_at: string | null;
  biometric_consent_version: string | null;
  /** When the selfie was deleted, by retention or withdrawal (0054). */
  selfie_purged_at: string | null;
};

// Separate table, not a column: the verification row is readable by both
// participants, and an owner's objection or GoMambo's note is an unverified
// accusation about one of them (migration 0041).
export type BookingVerificationNote = {
  booking_id: string;
  reason: string;
  updated_at: string;
};

export type Notification = {
  id: string;
  user_id: string;
  type: NotificationType;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
  deleted_at: string | null;
};

// DSA art. 16: a report of illegal content or content against the Regulamin,
// from anyone, with or without an account (0054). Written only by the server
// with the service role, read only by the admin.
export type ContentReportTargetType = "car" | "review" | "profile" | "partner" | "other";
export type ContentReportStatus = "new" | "in_review" | "closed";
export type ContentReportDecision = "removed" | "restricted" | "no_action";
export type ContentReport = {
  id: string;
  target_type: ContentReportTargetType;
  target_id: string | null;
  target_label: string;
  target_url: string | null;
  target_snapshot: string | null;
  target_owner_id: string | null;
  category: string;
  explanation: string;
  reporter_id: string | null;
  reporter_name: string | null;
  reporter_email: string | null;
  good_faith_confirmed: boolean;
  status: ContentReportStatus;
  decision: ContentReportDecision | null;
  decision_reason: string | null;
  admin_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  receipt_sent_at: string | null;
  decision_sent_at: string | null;
  created_at: string;
  // The address as the limits count it (lower case, no +tag, Gmail without
  // dots): filled by the database from reporter_email (0054).
  reporter_email_key: string | null;
  // The receipt was held back by a sending cap; the report itself is kept.
  receipt_skipped_at: string | null;
};

// DSA art. 17: the register of moderation decisions sent with a statement of
// reasons (0054). decision / ground are the kinds and grounds of
// src/lib/moderation-statement.ts. Written only by the service role.
export type ModerationDecisionRow = {
  id: string;
  target_type: "car" | "review" | "identity_verification" | "partner" | "account";
  target_id: string;
  target_label: string;
  affected_user_id: string | null;
  decision: string;
  ground: string;
  facts: string;
  automation: "human" | "human_assisted" | "automated";
  content_report_id: string | null;
  decided_by: string | null;
  created_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: Partial<Profile> & { id: string };
        Update: Partial<Profile>;
        Relationships: [];
      };
      cars: {
        Row: Car;
        Insert: Partial<Car> & {
          owner_id: string;
          brand: string;
          model: string;
          year: number;
          price_per_day: number;
          city: string;
        };
        Update: Partial<Car>;
        Relationships: [
          {
            foreignKeyName: "cars_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          // The same key seen through the profile_cards view (0054), so a
          // nested owner:profile_cards!cars_owner_id_fkey(...) embed types.
          {
            foreignKeyName: "cars_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "profile_cards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "cars_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "partners";
            referencedColumns: ["id"];
          },
        ];
      };
      partners: {
        Row: Partner;
        Insert: Partial<Partner> & { trade_name: string };
        Update: Partial<Partner>;
        Relationships: [];
      };
      partner_private: {
        Row: PartnerPrivate;
        Insert: Partial<PartnerPrivate> & { partner_id: string };
        Update: Partial<PartnerPrivate>;
        Relationships: [
          {
            foreignKeyName: "partner_private_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: true;
            referencedRelation: "partners";
            referencedColumns: ["id"];
          },
        ];
      };
      partner_members: {
        Row: PartnerMember;
        Insert: Partial<PartnerMember> & { partner_id: string; profile_id: string };
        Update: Partial<PartnerMember>;
        Relationships: [
          {
            foreignKeyName: "partner_members_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "partners";
            referencedColumns: ["id"];
          },
        ];
      };
      partner_documents: {
        Row: PartnerDocument;
        Insert: Partial<PartnerDocument> & {
          partner_id: string;
          kind: PartnerDocumentKind;
          storage_path: string;
        };
        Update: Partial<PartnerDocument>;
        Relationships: [
          {
            foreignKeyName: "partner_documents_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "partners";
            referencedColumns: ["id"];
          },
        ];
      };
      car_private: {
        Row: CarPrivate;
        Insert: Partial<CarPrivate> & { car_id: string };
        Update: Partial<CarPrivate>;
        Relationships: [
          {
            foreignKeyName: "car_private_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: true;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "car_private_rental_right_confirmed_by_fkey";
            columns: ["rental_right_confirmed_by"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      booking_verification_notes: {
        Row: BookingVerificationNote;
        Insert: Partial<BookingVerificationNote> & { booking_id: string; reason: string };
        Update: Partial<BookingVerificationNote>;
        Relationships: [
          {
            foreignKeyName: "booking_verification_notes_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: true;
            referencedRelation: "booking_verifications";
            referencedColumns: ["booking_id"];
          },
        ];
      };
      booking_verifications: {
        Row: BookingVerification;
        Insert: Partial<BookingVerification> & { booking_id: string };
        Update: Partial<BookingVerification>;
        Relationships: [
          {
            foreignKeyName: "booking_verifications_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: true;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      damage_report_notes: {
        Row: DamageReportNote;
        Insert: Partial<DamageReportNote> & { report_id: string; note: string };
        Update: Partial<DamageReportNote>;
        Relationships: [
          {
            foreignKeyName: "damage_report_notes_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: true;
            referencedRelation: "damage_reports";
            referencedColumns: ["id"];
          },
        ];
      };
      damage_reports: {
        Row: DamageReport;
        Insert: Partial<DamageReport> & {
          booking_id: string;
          reporter_id: string;
          reporter_role: "owner" | "renter";
          description: string;
        };
        Update: Partial<DamageReport>;
        Relationships: [
          {
            foreignKeyName: "damage_reports_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: false;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      car_images: {
        Row: CarImage;
        Insert: Partial<CarImage> & { car_id: string; storage_path: string };
        Update: Partial<CarImage>;
        Relationships: [
          {
            foreignKeyName: "car_images_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      car_availability: {
        Row: CarAvailability;
        Insert: Partial<CarAvailability> & { car_id: string; date: string };
        Update: Partial<CarAvailability>;
        Relationships: [
          {
            foreignKeyName: "car_availability_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      favorites: {
        Row: Favorite;
        Insert: Partial<Favorite> & { user_id: string; car_id: string };
        Update: Partial<Favorite>;
        Relationships: [
          {
            foreignKeyName: "favorites_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      bookings: {
        Row: Booking;
        Insert: Partial<Booking> & {
          car_id: string;
          owner_id: string;
          renter_id: string;
          start_date: string;
          end_date: string;
        };
        Update: Partial<Booking>;
        Relationships: [
          {
            foreignKeyName: "bookings_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      booking_deposits: {
        Row: BookingDeposit;
        Insert: Partial<BookingDeposit> & { booking_id: string; amount: number };
        Update: Partial<BookingDeposit>;
        Relationships: [
          {
            foreignKeyName: "booking_deposits_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: true;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      booking_extra_charges: {
        Row: BookingExtraCharge;
        Insert: Partial<BookingExtraCharge> & { booking_id: string; amount_pln: number; reason: string };
        Update: Partial<BookingExtraCharge>;
        Relationships: [
          {
            foreignKeyName: "booking_extra_charges_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: false;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      owner_commission_overrides: {
        Row: OwnerCommissionOverride;
        Insert: Partial<OwnerCommissionOverride> & { owner_id: string; commission_rate: number };
        Update: Partial<OwnerCommissionOverride>;
        Relationships: [
          {
            foreignKeyName: "owner_commission_overrides_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      booking_extensions: {
        Row: BookingExtension;
        Insert: Partial<BookingExtension> & {
          booking_id: string;
          new_end_date: string;
          additional_amount_pln: number;
        };
        Update: Partial<BookingExtension>;
        Relationships: [
          {
            foreignKeyName: "booking_extensions_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: false;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      trip_photos: {
        Row: TripPhoto;
        Insert: Partial<TripPhoto> & {
          booking_id: string;
          uploader_id: string;
          stage: TripPhotoStage;
          storage_path: string;
        };
        Update: Partial<TripPhoto>;
        Relationships: [
          {
            foreignKeyName: "trip_photos_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: false;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      reviews: {
        Row: Review;
        Insert: Partial<Review> & {
          booking_id: string;
          reviewer_id: string;
          reviewee_id: string;
          rating: number;
        };
        Update: Partial<Review>;
        Relationships: [
          {
            foreignKeyName: "reviews_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      conversations: {
        Row: Conversation;
        Insert: Partial<Conversation> & { car_id: string; owner_id: string; renter_id: string };
        Update: Partial<Conversation>;
        Relationships: [
          {
            foreignKeyName: "conversations_car_id_fkey";
            columns: ["car_id"];
            isOneToOne: false;
            referencedRelation: "cars";
            referencedColumns: ["id"];
          },
        ];
      };
      messages: {
        Row: Message;
        Insert: Partial<Message> & { conversation_id: string; sender_id: string; body: string };
        Update: Partial<Message>;
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
        ];
      };
      site_settings: {
        Row: SiteSettings;
        Insert: Partial<SiteSettings> & { id: number };
        Update: Partial<SiteSettings>;
        Relationships: [];
      };
      admin_conversations: {
        Row: AdminConversation;
        Insert: Partial<AdminConversation> & { user_id: string };
        Update: Partial<AdminConversation>;
        Relationships: [
          {
            foreignKeyName: "admin_conversations_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      admin_chat_messages: {
        Row: AdminChatMessage;
        Insert: Partial<AdminChatMessage> & { conversation_id: string; sender_id: string; body: string };
        Update: Partial<AdminChatMessage>;
        Relationships: [
          {
            foreignKeyName: "admin_chat_messages_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "admin_conversations";
            referencedColumns: ["id"];
          },
        ];
      };
      admin_notifications: {
        Row: AdminNotification;
        Insert: Partial<AdminNotification> & { type: AdminNotification["type"]; body: string };
        Update: Partial<AdminNotification>;
        Relationships: [];
      };
      admin_notification_reads: {
        Row: AdminNotificationRead;
        Insert: Partial<AdminNotificationRead> & { notification_id: string; user_id: string };
        Update: Partial<AdminNotificationRead>;
        Relationships: [
          {
            foreignKeyName: "admin_notification_reads_notification_id_fkey";
            columns: ["notification_id"];
            isOneToOne: false;
            referencedRelation: "admin_notifications";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: Notification;
        Insert: Partial<Notification> & { user_id: string; type: NotificationType; body: string };
        Update: Partial<Notification>;
        Relationships: [
          {
            foreignKeyName: "notifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      identity_verifications: {
        Row: IdentityVerification;
        Insert: Partial<IdentityVerification> & { user_id: string; document_path: string };
        Update: Partial<IdentityVerification>;
        Relationships: [
          {
            foreignKeyName: "identity_verifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      identity_verification_handoffs: {
        Row: IdentityVerificationHandoff;
        Insert: Partial<IdentityVerificationHandoff> & { user_id: string; token: string; email: string };
        Update: Partial<IdentityVerificationHandoff>;
        Relationships: [
          {
            foreignKeyName: "identity_verification_handoffs_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "identity_verification_handoffs_result_identity_verification_id_fkey";
            columns: ["result_identity_verification_id"];
            isOneToOne: false;
            referencedRelation: "identity_verifications";
            referencedColumns: ["id"];
          },
        ];
      };
      identity_check_attempts: {
        Row: IdentityCheckAttempt;
        Insert: Partial<IdentityCheckAttempt> & { user_id: string; kind: IdentityCheckKind };
        Update: Partial<IdentityCheckAttempt>;
        Relationships: [
          {
            foreignKeyName: "identity_check_attempts_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "identity_check_attempts_handoff_id_fkey";
            columns: ["handoff_id"];
            isOneToOne: false;
            referencedRelation: "identity_verification_handoffs";
            referencedColumns: ["id"];
          },
        ];
      };
      consent_events: {
        Row: ConsentEvent;
        Insert: Partial<ConsentEvent> & {
          user_id: string;
          kind: ConsentEvent["kind"];
          action: ConsentEvent["action"];
          context: ConsentEventContext;
        };
        Update: Partial<ConsentEvent>;
        Relationships: [
          {
            foreignKeyName: "consent_events_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "consent_events_booking_id_fkey";
            columns: ["booking_id"];
            isOneToOne: false;
            referencedRelation: "bookings";
            referencedColumns: ["id"];
          },
        ];
      };
      content_reports: {
        Row: ContentReport;
        Insert: Partial<ContentReport> & {
          target_type: ContentReportTargetType;
          target_label: string;
          category: string;
          explanation: string;
          good_faith_confirmed: boolean;
        };
        Update: Partial<ContentReport>;
        Relationships: [];
      };
      moderation_decisions: {
        Row: ModerationDecisionRow;
        Insert: Partial<ModerationDecisionRow> & {
          target_type: ModerationDecisionRow["target_type"];
          target_id: string;
          target_label: string;
          decision: string;
          ground: string;
          facts: string;
          automation: ModerationDecisionRow["automation"];
        };
        Update: Partial<ModerationDecisionRow>;
        Relationships: [
          {
            foreignKeyName: "moderation_decisions_content_report_id_fkey";
            columns: ["content_report_id"];
            isOneToOne: false;
            referencedRelation: "content_reports";
            referencedColumns: ["id"];
          },
        ];
      };
      referrals: {
        Row: Referral;
        Insert: Partial<Referral> & { referrer_id: string; referred_id: string };
        Update: Partial<Referral>;
        Relationships: [
          {
            foreignKeyName: "referrals_referrer_id_fkey";
            columns: ["referrer_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      // Read-only (0054): SELECT is the only privilege granted on it.
      profile_cards: {
        Row: ProfileCard;
        Relationships: [];
      };
    };
    Functions: {
      // Files in id-documents nothing points at any more (0054). Callable by
      // the service role only; used by the daily selfie-retention step.
      id_document_orphans: {
        Args: { min_age?: string };
        Returns: { name: string }[];
      };
      // What the whole project stores, per bucket (0054). Service role only;
      // the daily storage-usage step.
      storage_usage: {
        Args: Record<string, never>;
        Returns: { bucket: string; files: number; bytes: number }[];
      };
      // Avatars and car photos nothing points at (0054). Service role only;
      // the daily orphan-photos step, off until ORPHAN_PHOTO_SWEEP_ENABLED.
      storage_photo_orphans: {
        Args: { target_bucket: string; min_age?: string };
        Returns: { name: string }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
