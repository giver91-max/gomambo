-- ─────────────────────────────────────────────────────────────
-- 0054 · Stage A hardening
--
-- One migration for the whole batch, in this order:
--   1. admin-2fa         admin powers need the two-step code once it is on
--   2. upload-limits     size and type limits on the buckets; a counter of
--                        paid Rekognition checks; the storage sums behind
--                        the per-account budgets, the usage alert and the
--                        orphaned-photo sweep
--   3. privacy-biometric identity verifications can be 'withdrawn', decision
--                        time, consent history, orphaned ID files
--   4. N3 (car_private)  who made the rental-right statement, and where;
--                        a car's files only from that car's own folder
--   5. cars (one block)  ONE enforce_car_update_rules merging 0051, OWN-12,
--                        the identity rule and N3; back-to-review triggers;
--                        the owner's fleet follows their identity
--   6. dsa-reporting     content reports (limits per mailbox), moderation
--                        decisions, the two notification type lists
--   7. policies on busy tables, grouped so their exclusive locks are short:
--                        maintenance gate, partner integrity, hidden
--                        reviews, storage byte budgets
--   8. profile-privacy   the other person's profile only as a name card
--   9. PostgREST schema reload
--
-- 0053 must be applied BEFORE this file: the notification type list below is
-- 0053's plus this batch's types, so the reverse order would drop 0053's.
-- No BEGIN/COMMIT here: scripts/migrate.mjs wraps every file in its own
-- transaction. Idempotent: applying it twice in one transaction is a no-op.
-- ─────────────────────────────────────────────────────────────

-- profiles, conversations, partners, reviews and storage.objects get new
-- policies below, each holding an exclusive lock until COMMIT; the
-- middleware reads profiles on every dashboard request, and every upload and
-- file read goes through storage.objects. Never queue behind a long
-- transaction and stall every login with it: fail and retry instead.
set local lock_timeout = '10s';


-- ═════════════════════════════════════════════════════════════
-- 1. admin-2fa (SEC-V2): admin powers only on an aal2 session
-- ═════════════════════════════════════════════════════════════

-- Once an account has a VERIFIED MFA factor, the admin powers granted through
-- is_admin() (64 RLS policies, the storage policies on id-documents,
-- car-insurance, trip photos…, and the column-rule triggers) need a session
-- that passed the code: JWT claim aal = 'aal2'. Without a verified factor
-- nothing changes, so applying this cannot lock anyone out (no account has a
-- factor today). An enrolment that was never confirmed ('unverified') does
-- not count. The app's middleware gate is only the view; this is what stops a
-- session that skipped the code from using the REST API directly.
--
-- CASE keeps the order: a non-admin (every anonymous catalogue row check)
-- pays exactly what it paid before; auth.mfa_factors is read only for admins.
-- First in the file: every policy and trigger below calls is_admin() at run
-- time.
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when not exists (
      select 1 from public.profiles where id = auth.uid() and role = 'admin'
    ) then false
    else coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (
        select 1
        from auth.mfa_factors f
        where f.user_id = auth.uid()
          and f.status = 'verified'
      )
  end;
$$;

comment on function public.is_admin() is
  'RLS helper; must stay executable by anon/authenticated (used in policies). Reveals only whether the caller is an admin. Since 0054 (SEC-V2): an admin with a verified MFA factor counts as admin only on an aal2 session.';

-- is_admin() is SECURITY DEFINER: it reads auth.mfa_factors as its OWNER. If
-- that role could not read the table, every admin request would fail with
-- "permission denied" — stop the migration instead of finding out in /admin.
do $$
declare
  owner_oid oid;
begin
  select proowner into owner_oid
  from pg_proc
  where oid = 'public.is_admin()'::regprocedure;

  if not has_table_privilege(owner_oid, 'auth.mfa_factors', 'select') then
    raise exception '0054 / SEC-V2: właściciel public.is_admin() (%) nie ma SELECT na auth.mfa_factors', pg_get_userbyid(owner_oid);
  end if;
end;
$$;

-- The profile column guard checked the role itself (0051), so an admin
-- session that skipped the code could still set its own maintenance_bypass,
-- payout account and terms fields. It now asks is_admin(), like every other
-- guard. Body otherwise identical to 0051.
create or replace function public.prevent_role_self_escalation()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  caller_is_admin boolean;
begin
  if auth.uid() is null then
    return new;
  end if;
  caller_is_admin := public.is_admin();
  if caller_is_admin then
    return new;
  end if;
  new.role := old.role;
  new.maintenance_bypass := old.maintenance_bypass;
  new.stripe_connect_account_id := old.stripe_connect_account_id;
  new.stripe_connect_onboarded := old.stripe_connect_onboarded;
  new.terms_accepted_at := old.terms_accepted_at;
  new.terms_version := old.terms_version;
  return new;
end;
$function$;
revoke execute on function public.prevent_role_self_escalation() from public, anon, authenticated;


-- ═════════════════════════════════════════════════════════════
-- 2. upload-limits (SEC-9)
-- ═════════════════════════════════════════════════════════════

-- (a) Size and type limits on the Storage buckets.
--
-- Until now every bucket took any file up to the project's global limit
-- (50 MB), so one account could fill the free plan's 1 GB through the API,
-- and an SVG could be uploaded to the public buckets. The values match what
-- the app actually sends (src/lib/image-resize.ts, verification-image.ts):
--   car-images, avatars, trip-photos: a JPEG after resizing (1920 px, avatar
--     512 px) or a smaller JPG/PNG/WebP/GIF original; the browser refuses
--     anything over 5 MB;
--   id-documents: JPEG/PNG only (AWS Rekognition), the server refuses
--     anything over 5 000 000 B;
--   car-insurance: a PDF or a photo up to 8 MB (MAX_INSURANCE_BYTES);
--   partner-documents: a PDF or a photo up to 10 MB.
-- HEIC is on no list: the browser converts it to JPEG before sending or
-- refuses with instructions. Storage checks new uploads only; files already
-- stored are untouched.
--
-- What each guard covers, honestly:
--   - these limits cap ONE file; on their own they let an account upload
--     file after file into its own folder until the plan is full;
--   - a byte budget per account on the own-folder upload policies caps ONE
--     account (section 7e; the sum in (c) below);
--   - signups are open, so many accounts each under its budget can still
--     fill the 1 GB: the daily cron sums the whole project and mails
--     user@gomambo.pl past 700 MB ((d) below). That is an alarm, not a stop.
update storage.buckets
   set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id in ('car-images', 'avatars', 'trip-photos');

update storage.buckets
   set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png']
 where id = 'id-documents';

update storage.buckets
   set file_size_limit = 8388608,
       allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'car-insurance';

update storage.buckets
   set file_size_limit = 10485760,
       allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'partner-documents';

do $$
begin
  if (select count(*)
        from storage.buckets
       where id in ('car-images', 'avatars', 'trip-photos', 'id-documents', 'car-insurance', 'partner-documents')
         and file_size_limit is not null
         and allowed_mime_types is not null) <> 6 then
    raise exception 'SEC-9: nie wszystkie buckety dostały limity — sprawdź storage.buckets';
  end if;
end $$;

-- (b) A counter of paid AWS Rekognition checks.
--
-- Every path that calls Rekognition records an attempt here BEFORE the call
-- and counts its own attempts of the last day (lib/identity-check-attempts.ts):
--   desktop_submit  – the form in the profile (submitIdentityVerification), 5 a day;
--   phone_photo     – a photo from the phone (uploadHandoffPhoto), 20 per
--                     session and 60 a day;
--   phone_finalize  – the comparison at the end of a phone session
--                     (finalizeHandoff), 10 a day;
--   booking_selfie  – the selfie at pickup (submitBookingVerificationSelfie), 10 a day.
-- identity_verifications does not fit: one row per person, created only after
-- a successful attempt, and refusals leave no trace. profiles pins its columns
-- with a trigger and is no place for a counter. A refused attempt is deleted
-- at once, so retrying past the limit does not move the window. Only the
-- service role reads and writes it.
create table if not exists public.identity_check_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null
    check (kind in ('desktop_submit', 'phone_photo', 'phone_finalize', 'booking_selfie')),
  handoff_id uuid references public.identity_verification_handoffs(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint identity_check_attempts_session_matches_kind
    check ((kind in ('desktop_submit', 'booking_selfie')) = (handoff_id is null))
);

create index if not exists identity_check_attempts_user_kind_created_idx
  on public.identity_check_attempts (user_id, kind, created_at);

create index if not exists identity_check_attempts_handoff_kind_idx
  on public.identity_check_attempts (handoff_id, kind)
  where handoff_id is not null;

alter table public.identity_check_attempts enable row level security;
revoke all on table public.identity_check_attempts from anon, authenticated;
grant select, insert, delete on table public.identity_check_attempts to service_role;

-- (c) How much one account keeps in its own folder of a bucket.
--
-- The upload policies of section 7e admit a file into the caller's own
-- folder only while that folder holds less than the bucket's budget. A
-- policy on storage.objects cannot sum storage.objects with a subquery of
-- its own: the subquery is checked against the table's SELECT policies, one
-- of which (partner-documents, 0042) has a subquery too, and Postgres stops
-- that as infinite recursion. So the sum is taken here, as the owner, and
-- only ever for the caller's own folder (auth.uid()): a session learns
-- nothing but its own usage. Everything in the folder counts, also what the
-- server stored there with the service role (pre-pickup selfies, photos from
-- the phone); the file being uploaded does not, so the upload that crosses
-- the budget still goes through (overshoot: one file, the bucket's limit).
create or replace function public.storage_folder_bytes(target_bucket text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint
  from storage.objects o
  where o.bucket_id = target_bucket
    and o.name like ((select auth.uid())::text || '/%')
$function$;

revoke execute on function public.storage_folder_bytes(text) from public, anon;
grant execute on function public.storage_folder_bytes(text) to authenticated;

comment on function public.storage_folder_bytes(text) is
  'RLS helper; must stay executable by authenticated (the storage upload policies of 0054 call it). Reveals only the size of the caller''s own folder.';

-- (d) How much the whole project stores, per bucket: the daily cron mails
-- user@gomambo.pl past 700 MB (src/lib/storage-housekeeping-job.ts).
-- Service role only.
create or replace function public.storage_usage()
returns table (bucket text, files bigint, bytes bigint)
language sql
stable
security definer
set search_path = ''
as $function$
  select o.bucket_id, count(*)::bigint, coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint
  from storage.objects o
  group by o.bucket_id
  order by o.bucket_id
$function$;

-- (e) Photos nothing points at: in avatars and car-images, files that are
-- no profile's avatar, no car photo row (and no company logo). An upload
-- whose save never happened (a closed tab, a refused save the browser could
-- not undo), an old avatar whose removal failed, the leftovers of a deleted
-- car or account. Only files older than min_age: the new-car form uploads
-- before the car row exists. The daily cron deletes them only once
-- ORPHAN_PHOTO_SWEEP_ENABLED (src/lib/storage-housekeeping.ts) is switched
-- on with the owner's consent; until then the dry run only counts them.
-- Service role only.
create or replace function public.storage_photo_orphans(target_bucket text, min_age interval default interval '1 day')
returns table (name text)
language sql
stable
security definer
set search_path = ''
as $function$
  select o.name
  from storage.objects o
  where target_bucket in ('avatars', 'car-images')
    and o.bucket_id = target_bucket
    and o.created_at < now() - min_age
    and not exists (select 1 from public.profiles p where p.avatar_path = o.name)
    and not exists (select 1 from public.car_images ci where ci.storage_path = o.name)
    and not exists (select 1 from public.partners pa where pa.logo_path = o.name)
  order by o.created_at
  limit 500
$function$;

revoke execute on function
  public.storage_usage(),
  public.storage_photo_orphans(text, interval)
  from public, anon, authenticated;
grant execute on function
  public.storage_usage(),
  public.storage_photo_orphans(text, interval)
  to service_role;


-- ═════════════════════════════════════════════════════════════
-- 3. privacy-biometric (LAW-5, LAW-7, SEC-10), the part without cars
--
-- identity_verifications: status 'withdrawn' (biometric consent withdrawn,
-- identity to be verified again), decided_at (stamped by a trigger,
-- backfilled), selfie_purged_at, biometric_consent_withdrawn_at. The phone
-- route can run without face comparison (no Rekognition call at all). The
-- pre-pickup selfie records its consent. consent_events keeps the history of
-- consents and withdrawals (art. 7(1) GDPR). id_document_orphans() lists
-- files in id-documents that nothing points at. The admins' queue loses the
-- automat's assessments it used to quote (3i). The car side (fleet paused
-- while the identity is withdrawn) is in the cars block, section 5.
-- ═════════════════════════════════════════════════════════════

-- 3a. Status 'withdrawn'. The 0019 check was declared inline (auto-named),
-- so it is found by its definition, not by name.
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.identity_verifications'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%status%'
      and pg_get_constraintdef(con.oid) like '%''pending''%'
  loop
    execute format('alter table public.identity_verifications drop constraint %I', c.conname);
  end loop;
end
$$;

alter table public.identity_verifications
  add constraint identity_verifications_status_check
  check (status in ('pending', 'approved', 'rejected', 'withdrawn'));

-- 3b. New columns.
alter table public.identity_verifications
  add column if not exists decided_at timestamptz,
  add column if not exists selfie_purged_at timestamptz,
  add column if not exists biometric_consent_withdrawn_at timestamptz;

comment on column public.identity_verifications.decided_at is
  'When the current approved/rejected decision was reached (stamp_identity_verification_decision). The selfie is deleted SELFIE_RETENTION_DAYS after it by the daily cron (selfie-retention). Null while pending or withdrawn.';
comment on column public.identity_verifications.selfie_purged_at is
  'When the selfie was deleted (retention or consent withdrawal). Cleared by a new submission.';
comment on column public.identity_verifications.biometric_consent_withdrawn_at is
  'When the user withdrew the biometric consent given for the current photos. Cleared by a new submission.';
comment on column public.identity_verifications.biometric_consent_at is
  'Biometric consent for the CURRENT photos (per submission since 0054). Null = submitted without consent: reviewed by a human only, Rekognition never called.';

-- 3c. Backfill decided_at WITHOUT touching updated_at: finalizeHandoff and
-- recoverAbandonedClaim compare updated_at with handoff timestamps.
alter table public.identity_verifications disable trigger on_identity_verification_updated;
update public.identity_verifications
   set decided_at = updated_at
 where status in ('approved', 'rejected')
   and decided_at is null;
alter table public.identity_verifications enable trigger on_identity_verification_updated;

-- 3d. decided_at is stamped by the database, never trusted from a caller
-- on an update. Unchanged decision (an alert stamp, a selfie purge, a
-- withdrawal that keeps 'rejected') keeps its time. Created AFTER the
-- backfill above, so the backfill is not re-stamped.
create or replace function public.stamp_identity_verification_decision()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if new.status in ('approved', 'rejected') then
    if tg_op = 'INSERT' then
      new.decided_at := coalesce(new.decided_at, now());
    elsif new.status is distinct from old.status
       or new.document_path is distinct from old.document_path
       or new.document_back_path is distinct from old.document_back_path
       or (new.selfie_path is not null and new.selfie_path is distinct from old.selfie_path) then
      -- A new decision, or new photos decided at once (auto-approval of a
      -- replaced document).
      new.decided_at := now();
    else
      new.decided_at := coalesce(old.decided_at, new.decided_at, now());
    end if;
  else
    new.decided_at := null;
  end if;
  return new;
end;
$function$;

-- BEFORE triggers fire in name order: after on_identity_verification_update_rules
-- and on_identity_verification_updated.
drop trigger if exists on_identity_verification_zz_stamp_decision on public.identity_verifications;
create trigger on_identity_verification_zz_stamp_decision
  before insert or update on public.identity_verifications
  for each row execute function public.stamp_identity_verification_decision();

create index if not exists idx_identity_verifications_decided_selfie
  on public.identity_verifications (decided_at)
  where selfie_path is not null;

-- 3e. Phone route: was the face comparison consented to?
alter table public.identity_verification_handoffs
  add column if not exists biometric_consent boolean not null default false;

-- 3f. Pre-pickup selfie: consent per submission, retention marker.
alter table public.booking_verifications
  add column if not exists biometric_consent_at timestamptz,
  add column if not exists biometric_consent_version text,
  add column if not exists selfie_purged_at timestamptz;

-- Until 0054 every submitted pre-pickup selfie required the consent.
update public.booking_verifications
   set biometric_consent_at = submitted_at
 where biometric_consent_at is null
   and submitted_at is not null
   and face_match_result in ('match', 'no_match', 'error');

-- 3g. Consent history. Written only by the server (service role).
create table if not exists public.consent_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('biometric')),
  action text not null check (action in ('granted', 'withdrawn')),
  version text,
  context text not null check (context in (
    'identity_desktop', 'identity_phone', 'booking_pickup', 'profile', 'admin_on_request'
  )),
  booking_id uuid references public.bookings(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.consent_events is
  'Biometric consent given/withdrawn (proof under art. 7(1) GDPR). Kept until the account is deleted (cascade). Insert only via service role.';

create index if not exists idx_consent_events_user
  on public.consent_events (user_id, created_at desc);

alter table public.consent_events enable row level security;

drop policy if exists "consent_events_select_own_or_admin" on public.consent_events;
create policy "consent_events_select_own_or_admin"
  on public.consent_events for select
  using (user_id = (select auth.uid()) or public.is_admin());

revoke all on table public.consent_events from anon;
revoke insert, update, delete, truncate, references, trigger
  on table public.consent_events from authenticated;
grant select on table public.consent_events to authenticated;

-- Backfill: the consents already on file. Both inserts skip what is already
-- there, so they can (and after the deploy should) be run again to pick up
-- consents the old code recorded between this migration and the deploy.
insert into public.consent_events (user_id, kind, action, version, context, created_at)
select iv.user_id,
       'biometric',
       'granted',
       iv.biometric_consent_version,
       case when iv.verification_method = 'phone_handoff' then 'identity_phone' else 'identity_desktop' end,
       iv.biometric_consent_at
from public.identity_verifications iv
where iv.biometric_consent_at is not null
  and not exists (
    select 1 from public.consent_events ce
    where ce.user_id = iv.user_id
      and ce.kind = 'biometric'
      and ce.action = 'granted'
      and ce.created_at between iv.biometric_consent_at - interval '1 hour'
                            and iv.biometric_consent_at + interval '1 hour'
  );

insert into public.consent_events (user_id, kind, action, version, context, booking_id, created_at)
select b.renter_id, 'biometric', 'granted', bv.biometric_consent_version, 'booking_pickup', bv.booking_id, bv.biometric_consent_at
from public.booking_verifications bv
join public.bookings b on b.id = bv.booking_id
where bv.biometric_consent_at is not null
  and not exists (
    select 1 from public.consent_events ce
    where ce.booking_id = bv.booking_id
      and ce.kind = 'biometric'
      and ce.action = 'granted'
  );

-- 3h. Files in id-documents that no verification, pre-pickup check or live
-- phone session points at. id-documents holds ONLY identity photos and
-- pre-pickup selfies; anything stored there for another purpose would be
-- swept by the daily cron.
create or replace function public.id_document_orphans(min_age interval default interval '1 day')
returns table (name text)
language sql
stable
security definer
set search_path = ''
as $function$
  select o.name
  from storage.objects o
  where o.bucket_id = 'id-documents'
    and o.created_at < now() - min_age
    and not exists (
      select 1 from public.identity_verifications iv
      where o.name in (iv.document_path, iv.document_back_path, iv.selfie_path)
    )
    and not exists (
      select 1 from public.booking_verifications bv
      where bv.selfie_path = o.name
    )
    and not exists (
      select 1 from public.identity_verification_handoffs h
      where o.name in (h.document_front_path, h.document_back_path, h.selfie_path)
        and h.status in ('pending', 'code_sent', 'claimed', 'photos_uploaded', 'completed')
        and h.handoff_expires_at > now() - min_age
    )
  order by o.created_at
  limit 500
$function$;

-- The stamp trigger and the sweep are never callable through the API.
revoke execute on function
  public.stamp_identity_verification_decision(),
  public.id_document_orphans(interval)
  from public, anon, authenticated;
grant execute on function public.id_document_orphans(interval) to service_role;

-- 3i. The admins' queue entries for identity verifications carried the
-- automat's assessment (" Automat: zgodność 87.3%, prawo jazdy ważne do …
-- Do sprawdzenia: …"), the face-match score and per-face similarities
-- included. A consent withdrawal deletes every comparison result (privacy
-- policy §4), but these rows have no user_id and are never cleaned, so the
-- assessment is cut out of all of them, once; the app no longer writes it
-- (src/lib/identity-alerts.ts). Everything before it — the earlier-rejection
-- note, the route, the name — stays. The assessment always ended the body,
-- and the greedy prefix takes its LAST occurrence, so a name containing the
-- same words cannot move the cut into the name. The oldest entries (September
-- 2026) carry the score alone (" Automat: zgodność 99%."), so the validity
-- part is not required. Idempotent: a redacted body ends with the sentence
-- the cut leaves and is skipped, even when the name itself contains the words.
update public.admin_notifications
   set body = regexp_replace(
         body,
         '^(.*) Automat: (zgodność [0-9]+(\.[0-9]+)?%|brak wyniku).*$',
         '\1 Do sprawdzenia w panelu.'
       )
 where type = 'new_identity_verification'
   and body ~ ' Automat: (zgodność [0-9]+(\.[0-9]+)?%|brak wyniku)'
   and body !~ ' Do sprawdzenia w panelu\.$';


-- ═════════════════════════════════════════════════════════════
-- 4. N3 (car_private): the rental-right statement is the OWNER's own
--
-- The admin's "add a car for an owner" tool (admin/cars/new) used to tick
-- the statement for the owner and approve the car on the spot. In a dispute
-- (a leased car, say) car_private.rental_right_confirmed_at then read as the
-- owner's declaration although only GoMambo had made it, and the listing
-- went live for someone who may never have accepted the current Regulamin.
-- Now the tool leaves the statement empty; the car waits, paused with its
-- own marker (section 5), until the owner confirms it in their panel
-- ("Potwierdź oświadczenie i opublikuj"), which the app allows only after
-- the current Regulamin has been accepted.
-- ═════════════════════════════════════════════════════════════

-- 4a. Who made the statement, and where.
--    rental_right_confirmed_by: the account that made it (NULL = before 0054).
--    rental_right_source: the add-a-car form, the edit form, or the confirm
--    step for a car waiting for the statement.
alter table public.car_private
  add column if not exists rental_right_confirmed_by uuid
    references public.profiles(id) on delete set null,
  add column if not exists rental_right_source text;

alter table public.car_private drop constraint if exists car_private_rental_right_source_check;
alter table public.car_private add constraint car_private_rental_right_source_check
  check (
    rental_right_source is null
    or rental_right_source in ('owner_new_car', 'owner_edit', 'owner_confirm')
  );

-- 4b. A session makes the statement only as itself and only now. There was
-- no INSERT trigger: createCar's session upsert could write any date. The
-- service role (the app's server actions) records the owner it acts for,
-- trusted like the document dates (0051). The policy file must be one
-- uploaded for this car (4d).
create or replace function public.enforce_car_private_insert_rules()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null
     and new.insurance_document_path is not null
     and not public.car_file_path_allowed(new.insurance_document_path, new.car_id) then
    raise exception using
      errcode = '42501',
      message = 'Nieprawidłowa ścieżka pliku polisy — wgraj polisę ponownie.';
  end if;

  if new.rental_right_confirmed_at is null then
    new.rental_right_confirmed_by := null;
    new.rental_right_source := null;
  elsif auth.uid() is not null then
    new.rental_right_confirmed_at := now();
    new.rental_right_confirmed_by := auth.uid();
    if not public.is_admin() then
      -- car_private_insert_owner_or_admin (0037) admits only the car's owner
      -- here, and the only session insert is createCar.
      new.rental_right_source := 'owner_new_car';
    end if;
  end if;
  return new;
end;
$function$;
drop trigger if exists on_car_private_insert_rules on public.car_private;
create trigger on_car_private_insert_rules
  before insert on public.car_private
  for each row execute function public.enforce_car_private_insert_rules();

-- 4c. 0051 plus: the author and the source are pinned with the statement for
-- an owner's session; an admin session changing the statement is recorded as
-- that admin, never as the owner; no author without a statement.
--
-- "Changing the statement" is a change to ANY of its three columns, not only
-- the date: an admin session that PATCHed rental_right_confirmed_by alone
-- (date untouched) used to be stored as sent, so it could name the owner as
-- the author of a statement the owner never made. Writing the three back
-- unchanged (the app's rollback in dashboard/cars/[id]/edit/actions.ts)
-- changes nothing and keeps the author. The source is left as sent, as on
-- INSERT (4b): the CHECK admits only the three owner steps.
--
-- A new policy file from a session must be one uploaded for this car (4d).
create or replace function public.enforce_car_private_update_rules()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null
     and new.insurance_document_path is not null
     and new.insurance_document_path is distinct from old.insurance_document_path
     and not public.car_file_path_allowed(new.insurance_document_path, new.car_id) then
    raise exception using
      errcode = '42501',
      message = 'Nieprawidłowa ścieżka pliku polisy — wgraj polisę ponownie.';
  end if;

  if auth.uid() is not null and not public.is_admin() then
    new.insurance_valid_until := old.insurance_valid_until;
    new.inspection_valid_until := old.inspection_valid_until;
    new.rental_right_confirmed_at := old.rental_right_confirmed_at;
    new.rental_right_confirmed_by := old.rental_right_confirmed_by;
    new.rental_right_source := old.rental_right_source;
  elsif auth.uid() is not null
        and (new.rental_right_confirmed_at, new.rental_right_confirmed_by, new.rental_right_source)
            is distinct from
            (old.rental_right_confirmed_at, old.rental_right_confirmed_by, old.rental_right_source) then
    new.rental_right_confirmed_by := auth.uid();
  end if;

  if new.rental_right_confirmed_at is null then
    new.rental_right_confirmed_by := null;
    new.rental_right_source := null;
  end if;
  return new;
end;
$function$;

-- 4d. Where a car's file may be, when a session names it: the path the app
-- itself uploads to, <folder>/<car id>/<uuid>.<ext> (new-car-form.tsx,
-- photo-manager.tsx, insurance-manager.tsx), in the caller's own folder,
-- or for an admin also in the car owner's. A path was stored as sent, so an
-- owner could point a car at somebody else's file, and deleting the car or
-- the account then deleted that file (the service role and an admin session
-- remove whatever path is stored). The service role is not checked here
-- (auth.uid() is null): admin/cars/new moves the files into the owner's
-- folder itself, and createCar and adminAttachCarImages check the prefix.
-- Used by 4b, 4c and the car_images trigger in section 5.
create or replace function public.car_file_path_allowed(file_path text, file_car_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  folder text := split_part(file_path, '/', 1);
begin
  if file_path is null or file_car_id is null or auth.uid() is null then
    return false;
  end if;
  if file_path !~* ('^[0-9a-f-]{36}/' || file_car_id::text || '/[0-9a-f-]{36}\.[a-z0-9]{1,5}$') then
    return false;
  end if;
  if folder = auth.uid()::text then
    return true;
  end if;
  return public.is_admin()
     and exists (select 1 from public.cars c where c.id = file_car_id and c.owner_id::text = folder);
end;
$function$;

revoke execute on function
  public.enforce_car_private_insert_rules(),
  public.enforce_car_private_update_rules(),
  public.car_file_path_allowed(text, uuid)
  from public, anon, authenticated;


-- ═════════════════════════════════════════════════════════════
-- 5. Cars: one block, one set of rules
--
-- small-fixes (OWN-12), N3, privacy-biometric and dsa-reporting all change
-- enforce_car_update_rules; a later CREATE OR REPLACE would silently drop the
-- earlier rules, so there is exactly ONE definition, here, after everything
-- it reads (the car_private columns of section 4, the 'withdrawn' status of
-- section 3).
-- ═════════════════════════════════════════════════════════════

-- OWN-12: which changes to a published car need a new review. The database
-- decides, not the app.
--
-- Until now every owner save of an approved or paused car sent it back to
-- 'pending' (dashboard/cars/[id]/edit/actions.ts), a price change included,
-- and nobody at GoMambo was told. At the same time the database required no
-- review at all: cars_update_own_or_admin (0001), the car_images policies
-- (0001/0005) and car_private_update_owner_or_admin (0037) let an owner
-- change the description, photos, plate or policy file of a PUBLISHED car
-- straight through PostgREST and stay published.
--
-- Rule, for every writer except an admin's own session (the admin is the
-- reviewer): a change to what GoMambo reviewed sends an approved or paused
-- car back to 'pending' and puts it in the admins' panel queue. Prices, the
-- deposit and the other commercial terms listed below stay the owner's to
-- change at any time; availability lives in car_availability and never was
-- part of this. The service role and the SQL editor count as "not an
-- admin": a hand-run data fix to a published car's content sends it back to
-- review too - approve it again in /admin/cars.
--
-- Deny by default: a column added to cars later counts as reviewed content
-- until its name is added to the list below.
create or replace function public.car_reviewed_content(c public.cars)
returns jsonb
language sql
stable
set search_path to 'public'
as $function$
  select to_jsonb(c) - array[
    -- bookkeeping and the review itself
    'id', 'owner_id', 'partner_id', 'status', 'rejection_reason', 'created_at', 'updated_at',
    -- commercial terms the owner sets freely (no photo, no free text)
    'price_per_day', 'price_per_month', 'security_deposit_amount',
    'mileage_limit_km', 'mileage_overage_fee_per_km',
    'fuel_policy', 'cancellation_policy', 'instant_book'
  ]::text[];
$function$;

-- Back to review: only a car that is published or paused. Called by the
-- photo and private-data triggers below; runs as the definer, but auth.uid()
-- is still the caller's, so enforce_car_update_rules sees the real actor.
create or replace function public.send_car_back_to_review(p_car_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.cars
     set status = 'pending', rejection_reason = null
   where id = p_car_id
     and status in ('approved', 'paused');
end;
$function$;

-- The car rules, in this order:
--   (1) an owner's session (not an admin): pause and resume a published car,
--       or send it back to review — never publish, reject or un-reject it;
--       never resume past GoMambo's expired-document (0051) or statement
--       (N3) marker; reason, owner and company pinned;
--   (2) OWN-12: a change to reviewed content by anyone but an admin's own
--       session sends a published or paused car back to review;
--   (3) a car entering review drops its old reason, except one an admin
--       sets explicitly (a listing taken down, dsa-reporting);
--   (4) a company car never books instantly (0042);
--   (5) no published car of a company that is not active (0042);
--   (6) no published private car while its owner's identity waits for
--       re-verification after the biometric consent was withdrawn;
--   (7) no published car with an expired OC or inspection (0051);
--   (8) no car BECOMES published without its owner's rental-right
--       statement (N3) — last, so the markers above win.
-- (4)–(8) are outside the session branch on purpose: invariants about what
-- the catalogue may contain, binding the owner, the admin and the service
-- role alike, not permissions. They mark the car instead of refusing the
-- write, and each marker is what lifts exactly the cars it took down.
-- The marker texts must match the app: src/lib/car-form.ts (expired
-- documents), src/app/admin/cars/approval-gate.ts (statement),
-- src/lib/identity-withdrawal.ts (identity).
create or replace function public.enforce_car_update_rules()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  caller_is_admin boolean := public.is_admin();
  owner_identity text;
begin
  -- (1) An owner's session.
  if auth.uid() is not null and not caller_is_admin then
    if not (old.status in ('approved', 'paused') and new.status in ('approved', 'paused', 'pending')) then
      new.status := old.status;
    end if;
    -- Paused by GoMambo for an expired document: only an edit (back to
    -- review) and an admin's approval bring it back, never the owner's own
    -- "resume".
    if old.status = 'paused' and new.status = 'approved'
       and old.rejection_reason like 'Wstrzymane: wygasła polisa OC%' then
      new.status := old.status;
    end if;
    -- Waiting for the owner's statement (N3): published only by the confirm
    -- step, never by "Wznów".
    if old.status = 'paused' and new.status = 'approved'
       and old.rejection_reason = 'Wstrzymane: czeka na oświadczenie właściciela o prawie do wynajmu.' then
      new.status := old.status;
    end if;
    new.rejection_reason := old.rejection_reason;
    new.owner_id := old.owner_id;
    new.partner_id := old.partner_id;
  end if;

  -- (2) OWN-12: what the catalogue shows must be what an admin approved.
  if not caller_is_admin
     and old.status in ('approved', 'paused')
     and public.car_reviewed_content(new) is distinct from public.car_reviewed_content(old) then
    new.status := 'pending';
  end if;

  -- (3) A car entering review carries no old reason: neither a rejection nor
  -- a "Wstrzymane: ..." pause applies to content nobody has looked at yet.
  -- An admin who sets a NEW reason with the move (taking a listing down)
  -- keeps it: the owner's car list shows why.
  if new.status = 'pending' and old.status <> 'pending'
     and (not caller_is_admin or new.rejection_reason is not distinct from old.rejection_reason) then
    new.rejection_reason := null;
  end if;

  -- (4) A Partner car always waits for the company to confirm (0042). The
  -- listing tells the customer "zapłacisz dopiero po potwierdzeniu", and
  -- instant_book is otherwise an ordinary unpinned column that
  -- cars_update_own_or_admin lets the owner PATCH straight through PostgREST.
  if new.partner_id is not null then
    new.instant_book := false;
  end if;

  -- (5) Not published while the company behind it is not active (0042).
  -- Enforced here rather than in each query: the listing, the city dropdown,
  -- the homepage, /wynajmij-auto, the sitemap and sendInquiry all filter on
  -- cars.status alone.
  if new.partner_id is not null and new.status = 'approved' then
    if not exists (
      select 1 from public.partners p
      where p.id = new.partner_id and p.status = 'active'
    ) then
      new.status := 'paused';
      -- Marked, not just paused: reactivation restores exactly the cars that
      -- were taken down for this reason, and nothing else.
      new.rejection_reason := 'Wstrzymane: wypożyczalnia nie jest aktywna w GoMambo.';
    end if;
  end if;

  -- (6) A PRIVATE car is not published while its owner withdrew the
  -- biometric consent and has not been verified again. Only 'withdrawn' and
  -- the cars this rule itself marked are bound, so an owner replacing an
  -- approved document ("Zmień dokument" -> pending) keeps their listings
  -- exactly as before. Company cars are untouched: companies do not go
  -- through the selfie path.
  if new.partner_id is null and new.status = 'approved' then
    select iv.status into owner_identity
    from public.identity_verifications iv
    where iv.user_id = new.owner_id;

    if owner_identity = 'withdrawn'
       or (owner_identity is distinct from 'approved'
           and old.status = 'paused'
           and old.rejection_reason like 'Wstrzymane: weryfikacja tożsamości do powtórzenia%') then
      new.status := 'paused';
      new.rejection_reason := case
        when old.status = 'paused'
             and old.rejection_reason like 'Wstrzymane: weryfikacja tożsamości do powtórzenia%'
          then old.rejection_reason
        else 'Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto wróci do katalogu po jej zatwierdzeniu, jeśli ma oświadczenie o prawie do wynajmu.'
      end;
    elsif new.rejection_reason like 'Wstrzymane: weryfikacja tożsamości do powtórzenia%' then
      -- Identity approved again: a leftover marker must not sit on a live car.
      new.rejection_reason := null;
    end if;
  end if;

  -- (7) Not published with an expired OC policy or inspection (0051). A
  -- missing date (cars listed before 0051) is not treated as expired.
  if new.status = 'approved' and exists (
    select 1 from public.car_private cp
    where cp.car_id = new.id
      and (cp.insurance_valid_until < current_date or cp.inspection_valid_until < current_date)
  ) then
    new.status := 'paused';
    new.rejection_reason := 'Wstrzymane: wygasła polisa OC lub badanie techniczne — dodaj aktualny dokument w edycji auta.';
  end if;

  -- (8) Not published without the owner's rental-right statement (N3). Only
  -- on the way INTO 'approved': cars already approved stay as they are (the
  -- same leniency as for missing dates in 0051). Every path that publishes
  -- is bound: the admin's approval, the owner's "Wznów", and the database's
  -- own restorations (sync_partner_fleet_status, sync_owner_fleet_with_identity)
  -- — a restored car without the statement waits for it here instead.
  if new.status = 'approved' and old.status is distinct from 'approved'
     and not exists (
       select 1 from public.car_private cp
       where cp.car_id = new.id and cp.rental_right_confirmed_at is not null
     ) then
    new.status := 'paused';
    new.rejection_reason := 'Wstrzymane: czeka na oświadczenie właściciela o prawie do wynajmu.';
  end if;

  return new;
end;
$function$;

-- The same on INSERT (0042 plus N3). A new car has no car_private row yet
-- (it references the car), so a car inserted straight as 'approved' always
-- waits for its owner's statement.
create or replace function public.enforce_car_insert_rules()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.partner_id is not null then
    -- Rejected outright rather than silently nulled: a car whose company
    -- quietly vanished would be a confusing listing, and the only way to
    -- reach this is a hand-made request.
    if auth.uid() is not null
       and not public.is_admin()
       and not public.is_partner_member(new.partner_id) then
      raise exception 'Nie należysz do tej wypożyczalni.';
    end if;
    new.instant_book := false;
  end if;

  -- Not published while the company behind it is not active (0042).
  if new.partner_id is not null and new.status = 'approved' then
    if not exists (
      select 1 from public.partners p
      where p.id = new.partner_id and p.status = 'active'
    ) then
      new.status := 'paused';
      new.rejection_reason := 'Wstrzymane: wypożyczalnia nie jest aktywna w GoMambo.';
    end if;
  end if;

  -- Not published without the owner's rental-right statement (N3).
  if new.status = 'approved' and not exists (
    select 1 from public.car_private cp
    where cp.car_id = new.id and cp.rental_right_confirmed_at is not null
  ) then
    new.status := 'paused';
    new.rejection_reason := 'Wstrzymane: czeka na oświadczenie właściciela o prawie do wynajmu.';
  end if;

  return new;
end;
$function$;

-- The admins hear about every car that left the catalogue for review,
-- whichever way it got there (the app, PostgREST, a photo, a document).
-- The e-mail to auto@gomambo.pl is sent by the app; this is the panel entry,
-- so the app must not insert one of its own.
create or replace function public.notify_car_back_to_review()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  owner_name text;
begin
  if public.is_admin() then
    return null;
  end if;
  select nullif(trim(p.full_name), '') into owner_name
    from public.profiles p where p.id = new.owner_id;
  insert into public.admin_notifications (type, body, link)
  values (
    'new_car_pending',
    format('Zmienione auto do ponownej weryfikacji: %s %s (%s) — %s',
           new.brand, new.model, new.year, coalesce(owner_name, 'właściciel bez imienia')),
    '/admin/cars'
  );
  return null;
end;
$function$;

drop trigger if exists on_car_back_to_review on public.cars;
create trigger on_car_back_to_review
  after update on public.cars
  for each row
  when (old.status in ('approved', 'paused') and new.status = 'pending')
  execute function public.notify_car_back_to_review();

-- Photos are reviewed content: adding, removing or swapping one sends the
-- car back. Reordering (position only) does not. A cascade from deleting the
-- car finds no car any more and does nothing.
create or replace function public.car_images_send_back_to_review()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if public.is_admin() then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if new.car_id is not distinct from old.car_id
       and new.storage_path is not distinct from old.storage_path then
      return null;
    end if;
    perform public.send_car_back_to_review(old.car_id);
    perform public.send_car_back_to_review(new.car_id);
  elsif tg_op = 'DELETE' then
    perform public.send_car_back_to_review(old.car_id);
  else
    perform public.send_car_back_to_review(new.car_id);
  end if;
  return null;
end;
$function$;

drop trigger if exists on_car_images_send_back_to_review on public.car_images;
create trigger on_car_images_send_back_to_review
  after insert or update or delete on public.car_images
  for each row execute function public.car_images_send_back_to_review();

-- A photo a session adds must be a file uploaded for this very car (4d):
-- the owner's own folder, or for an admin their own (the edit page uploads
-- there) or the owner's. addCarPhoto stored any path the browser sent, and
-- deleting the car or the account then removed that file, someone else's
-- photo included. Rows already stored are not re-checked; the service role
-- (admin/cars/new, which moves the files into the owner's folder first) is
-- not checked.
create or replace function public.enforce_car_image_path()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null
     and not public.car_file_path_allowed(new.storage_path, new.car_id) then
    raise exception using
      errcode = '42501',
      message = 'Nieprawidłowa ścieżka zdjęcia — dodaj zdjęcie ponownie.';
  end if;
  return new;
end;
$function$;

drop trigger if exists on_car_image_path on public.car_images;
create trigger on_car_image_path
  before insert or update of storage_path, car_id on public.car_images
  for each row execute function public.enforce_car_image_path();

-- The plate, the policy file and its dates are reviewed too. AFTER, so the
-- pins of enforce_car_private_update_rules (an owner session cannot move the
-- dates or the statement) have already been applied: a pinned no-op change
-- sends nothing back.
--
-- Not content: the daily job's documents_reminded_on (bookkeeping), and the
-- rental-right statement with its author and source. The statement is the
-- owner's declaration, not something an admin reviews, and publishing
-- without it is stopped by rule (8) anyway. Counting it would undo the
-- owner's own "Potwierdź oświadczenie i opublikuj": the service role records
-- the statement on a car paused for it, and this trigger would send that car
-- to 'pending' (dropping the marker the publish step looks for) and file a
-- false "changed car" entry. For the same reason a new row that carries
-- nothing but the statement sends nothing back. An owner's session cannot
-- write the statement columns at all (pinned above).
create or replace function public.car_private_send_back_to_review()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  not_content constant text[] := array[
    'updated_at', 'documents_reminded_on',
    'rental_right_confirmed_at', 'rental_right_confirmed_by', 'rental_right_source'
  ];
begin
  if public.is_admin() then
    return null;
  end if;
  if tg_op = 'INSERT' then
    if exists (
      select 1
      from jsonb_each(to_jsonb(new) - not_content - 'car_id') e
      where e.value <> 'null'::jsonb
    ) then
      perform public.send_car_back_to_review(new.car_id);
    end if;
  elsif (to_jsonb(new) - not_content) is distinct from (to_jsonb(old) - not_content) then
    perform public.send_car_back_to_review(new.car_id);
  end if;
  return null;
end;
$function$;

drop trigger if exists on_car_private_send_back_to_review on public.car_private;
create trigger on_car_private_send_back_to_review
  after insert or update on public.car_private
  for each row execute function public.car_private_send_back_to_review();

-- privacy-biometric: withdrawing the consent pauses the owner's private
-- listings; approval restores exactly the ones this paused (the pattern of
-- sync_partner_fleet_status, 0042). A restored car without the rental-right
-- statement is paused again by rule (8) with the statement marker, hence the
-- condition in the marker text. Same texts as in enforce_car_update_rules
-- and src/lib/identity-withdrawal.ts.
create or replace function public.sync_owner_fleet_with_identity()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.status = 'withdrawn' and old.status is distinct from 'withdrawn' then
    update public.cars
       set status = 'paused',
           rejection_reason = 'Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto wróci do katalogu po jej zatwierdzeniu, jeśli ma oświadczenie o prawie do wynajmu.'
     where owner_id = new.user_id
       and partner_id is null
       and status = 'approved';
    -- Paused by the owner already: marked too, so the owner cannot "resume"
    -- it before re-verification, and approval leaves it paused.
    update public.cars
       set rejection_reason = 'Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto było wstrzymane przez właściciela i takie pozostanie.'
     where owner_id = new.user_id
       and partner_id is null
       and status = 'paused'
       and rejection_reason is null;
  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    update public.cars
       set status = 'approved',
           rejection_reason = null
     where owner_id = new.user_id
       and partner_id is null
       and status = 'paused'
       and rejection_reason = 'Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto wróci do katalogu po jej zatwierdzeniu, jeśli ma oświadczenie o prawie do wynajmu.';
    update public.cars
       set rejection_reason = null
     where owner_id = new.user_id
       and partner_id is null
       and status = 'paused'
       and rejection_reason = 'Wstrzymane: weryfikacja tożsamości do powtórzenia po wycofaniu zgody biometrycznej — auto było wstrzymane przez właściciela i takie pozostanie.';
  end if;
  return null;
end;
$function$;

drop trigger if exists on_identity_verification_status_sync_fleet on public.identity_verifications;
create trigger on_identity_verification_status_sync_fleet
  after update of status on public.identity_verifications
  for each row execute function public.sync_owner_fleet_with_identity();

-- Trigger functions and helpers of this block are never callable through
-- the API (a trigger firing does not check EXECUTE).
revoke execute on function
  public.car_reviewed_content(public.cars),
  public.send_car_back_to_review(uuid),
  public.enforce_car_update_rules(),
  public.enforce_car_insert_rules(),
  public.notify_car_back_to_review(),
  public.car_images_send_back_to_review(),
  public.enforce_car_image_path(),
  public.car_private_send_back_to_review(),
  public.sync_owner_fleet_with_identity()
  from public, anon, authenticated;


-- ═════════════════════════════════════════════════════════════
-- 6. dsa-reporting (LAW-10): DSA art. 16 and 17 — reports of illegal
-- content, a register of moderation decisions. Code that needs this:
-- src/app/zglos-naruszenie, src/app/admin/naruszenia, src/lib/moderation-*.ts.
-- ═════════════════════════════════════════════════════════════

-- 6a. Reports (DSA art. 16).
-- damage_reports does not fit: it needs a booking and an account (0039),
-- and anyone must be able to report, without an account too. Inserted only
-- by a server action with the service role (after reCAPTCHA and a limit),
-- read only by an admin.
create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  target_type text not null
    check (target_type in ('car', 'review', 'profile', 'partner', 'other')),
  -- car: cars.id, review: reviews.id, profile: profiles.id, partner: partners.id.
  -- No foreign key: the report (evidence) must outlive the content.
  target_id uuid,
  target_label text not null check (char_length(btrim(target_label)) between 1 and 300),
  target_url text check (target_url is null or char_length(target_url) <= 2000),
  -- The content as it was when reported: its author may change or delete it.
  target_snapshot text check (target_snapshot is null or char_length(target_snapshot) <= 6000),
  -- The content's author, who gets the statement of reasons (art. 17).
  target_owner_id uuid references public.profiles(id) on delete set null,
  category text not null
    check (category in ('fraud', 'no_right', 'unsafe', 'offensive', 'privacy', 'ip', 'other')),
  explanation text not null check (char_length(btrim(explanation)) between 20 and 5000),
  reporter_id uuid references public.profiles(id) on delete set null,
  reporter_name text check (reporter_name is null or char_length(reporter_name) <= 200),
  reporter_email text check (
    reporter_email is null
    or (char_length(reporter_email) <= 320
        and reporter_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  ),
  good_faith_confirmed boolean not null default false check (good_faith_confirmed),
  status text not null default 'new' check (status in ('new', 'in_review', 'closed')),
  decision text check (decision in ('removed', 'restricted', 'no_action')),
  decision_reason text check (decision_reason is null or char_length(btrim(decision_reason)) between 1 and 5000),
  admin_note text check (admin_note is null or char_length(admin_note) <= 5000),
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  receipt_sent_at timestamptz,
  decision_sent_at timestamptz,
  created_at timestamptz not null default now(),
  constraint content_reports_target_id_matches_type
    check ((target_type = 'other') = (target_id is null)),
  constraint content_reports_closed_has_decision
    check (status <> 'closed' or (decision is not null and decision_reason is not null and decided_at is not null))
);

comment on table public.content_reports is
  'Zgłoszenia nielegalnych treści i treści niezgodnych z Regulaminem (DSA art. 16). Zapis tylko kluczem serwisowym, odczyt tylko admin.';

-- The form sends a receipt to any address typed into it, so its limits
-- count mailboxes, not spellings: jan.kowalski+1@googlemail.com and
-- JanKowalski@gmail.com are one mailbox and used to be two limits.
--   reporter_email_key   the address as the limits count it (below);
--   receipt_skipped_at   the receipt was held back by a sending cap
--                        (src/app/zglos-naruszenie/actions.ts): too many
--                        receipts in the last hour overall, or to this
--                        mailbox in the last day. The report itself is kept.
alter table public.content_reports
  add column if not exists reporter_email_key text,
  add column if not exists receipt_skipped_at timestamptz;

-- Lower case, no "+tag", and for Gmail no dots and one domain. Must give
-- the same as reportEmailKey() in src/lib/content-report-rules.ts, which
-- the server action uses to look the key up (the node tests and the dry
-- run check the same cases on both sides).
create or replace function public.report_email_key(email text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  -- Trims what String.prototype.trim() trims in practice (spaces, tabs, line breaks).
  e text := lower(btrim(email, E' \t\r\n'));
  at_pos int;
  local_part text;
  domain_part text;
begin
  if e is null or e = '' then
    return null;
  end if;
  if position('@' in e) = 0 then
    return e;
  end if;
  -- The last '@': the domain never contains one.
  at_pos := length(e) - position('@' in reverse(e)) + 1;
  local_part := left(e, at_pos - 1);
  domain_part := substr(e, at_pos + 1);
  if position('+' in local_part) > 1 then
    local_part := split_part(local_part, '+', 1);
  end if;
  if domain_part in ('gmail.com', 'googlemail.com') then
    local_part := replace(local_part, '.', '');
    domain_part := 'gmail.com';
  end if;
  return local_part || '@' || domain_part;
end;
$function$;

-- The database fills the key, whatever the writer sent: one rule for every
-- insert, the server action's and a hand-run one alike.
create or replace function public.set_content_report_email_key()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.reporter_email_key := public.report_email_key(new.reporter_email);
  return new;
end;
$function$;

drop trigger if exists set_content_report_email_key on public.content_reports;
create trigger set_content_report_email_key
  before insert or update of reporter_email, reporter_email_key on public.content_reports
  for each row execute function public.set_content_report_email_key();

-- Rows from before the column (none outside a draft of this file).
update public.content_reports
   set reporter_email_key = public.report_email_key(reporter_email)
 where reporter_email_key is distinct from public.report_email_key(reporter_email);

-- Only the service role inserts reports; the trigger runs as that role.
revoke execute on function
  public.report_email_key(text),
  public.set_content_report_email_key()
  from public, anon, authenticated;
grant execute on function public.report_email_key(text) to service_role;

create index if not exists idx_content_reports_status_created
  on public.content_reports (status, created_at);
create index if not exists idx_content_reports_target
  on public.content_reports (target_type, target_id);
create index if not exists idx_content_reports_reporter_created
  on public.content_reports (reporter_id, created_at) where reporter_id is not null;
-- The limits look reports up by the key; the per-spelling index of an
-- earlier draft of this file is not needed.
drop index if exists public.idx_content_reports_email_created;
create index if not exists idx_content_reports_email_key_created
  on public.content_reports (reporter_email_key, created_at) where reporter_email_key is not null;
-- The receipt caps count the receipts sent in the last hour or day.
create index if not exists idx_content_reports_receipt_sent
  on public.content_reports (receipt_sent_at) where receipt_sent_at is not null;
create index if not exists idx_content_reports_target_owner
  on public.content_reports (target_owner_id) where target_owner_id is not null;
create index if not exists idx_content_reports_decided_by
  on public.content_reports (decided_by) where decided_by is not null;

alter table public.content_reports enable row level security;

drop policy if exists "content_reports_select_admin" on public.content_reports;
create policy "content_reports_select_admin"
  on public.content_reports for select
  using (public.is_admin());

-- No INSERT/UPDATE/DELETE policy, and the privileges taken back: a report
-- cannot be filed past reCAPTCHA, nor a decision changed, through PostgREST
-- with the anon key.
revoke insert, update, delete on table public.content_reports from anon, authenticated;

-- 6b. The register of moderation decisions (DSA art. 17): what, to whom, on
-- what ground and whether automatically. The statement-of-reasons e-mail is
-- built by the code from the same fields. Appended only by the service role
-- (lib/moderation-log.ts). After content_reports: it references it.
create table if not exists public.moderation_decisions (
  id uuid primary key default gen_random_uuid(),
  target_type text not null
    check (target_type in ('car', 'review', 'identity_verification', 'partner', 'account')),
  target_id uuid not null,
  target_label text not null check (char_length(btrim(target_label)) between 1 and 300),
  -- No foreign key: the entry about a deleted account must outlive it.
  affected_user_id uuid,
  decision text not null check (decision in (
    'car_rejected', 'car_unpublished', 'car_deleted', 'car_paused_documents',
    'review_hidden', 'identity_rejected',
    'partner_changes_requested', 'partner_suspended', 'partner_terminated', 'partner_back_to_review',
    'account_deleted'
  )),
  ground text not null check (ground in (
    'listing_rules', 'car_documents', 'account_data', 'identity_verification',
    'company_verification', 'illegal_content', 'other'
  )),
  facts text not null check (char_length(btrim(facts)) between 1 and 5000),
  automation text not null check (automation in ('human', 'human_assisted', 'automated')),
  content_report_id uuid references public.content_reports(id) on delete set null,
  decided_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint moderation_decisions_automated_has_no_decider
    check (automation <> 'automated' or decided_by is null)
);

comment on table public.moderation_decisions is
  'Decyzje moderacyjne z wysłanym uzasadnieniem (DSA art. 17). Zapis tylko kluczem serwisowym, odczyt tylko admin.';

create index if not exists idx_moderation_decisions_created
  on public.moderation_decisions (created_at desc);
create index if not exists idx_moderation_decisions_report
  on public.moderation_decisions (content_report_id) where content_report_id is not null;
create index if not exists idx_moderation_decisions_decided_by
  on public.moderation_decisions (decided_by) where decided_by is not null;

alter table public.moderation_decisions enable row level security;

drop policy if exists "moderation_decisions_select_admin" on public.moderation_decisions;
create policy "moderation_decisions_select_admin"
  on public.moderation_decisions for select
  using (public.is_admin());

revoke insert, update, delete on table public.moderation_decisions from anon, authenticated;

-- 6c. The admins' queue: a new report of illegal content.
-- The full list from 0052 plus content_reported. No other section of this
-- batch changes it.
alter table public.admin_notifications drop constraint if exists admin_notifications_type_check;
alter table public.admin_notifications add constraint admin_notifications_type_check
  check (type in (
    'new_registration', 'new_car_pending', 'new_identity_verification', 'new_referral',
    'commission_fallback', 'refund_failed', 'deposit_release_failed',
    'bank_transfer_declared', 'damage_reported', 'booking_verification_escalated',
    'new_partner_pending',
    'deposit_refund_failed', 'deposit_transfer_failed', 'deposit_overdue',
    'deposit_objection', 'payment_disputed',
    'content_reported'
  ));

-- 6d. The user's notifications: a listing taken down or deleted, a review
-- hidden. The full list from 0053 plus car_unpublished and review_hidden.
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in (
    'car_approved', 'car_rejected', 'booking_accepted', 'booking_declined',
    'booking_cancelled', 'identity_verification_approved', 'identity_verification_rejected',
    'booking_paid', 'deposit_captured',
    'booking_confirmed', 'extra_charge_requested', 'booking_extended',
    'payment_failed', 'damage_reported',
    'booking_verification_requested', 'booking_verification_approved',
    'booking_verification_pending_owner',
    'car_documents',
    'deposit_requested', 'deposit_paid', 'deposit_review', 'deposit_refunded',
    'deposit_overdue', 'deposit_objection',
    'partner_approved', 'partner_changes_requested', 'partner_status_changed',
    'car_unpublished', 'review_hidden'
  ));


-- ═════════════════════════════════════════════════════════════
-- 7. Policies on busy tables, grouped at the end so the exclusive locks
-- they take are held as briefly as possible.
-- ═════════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────────────────────
-- 7a. MAINTENANCE GATE (N1, SEC-V3). While site_settings.maintenance_mode is
-- on, nobody but an admin or an account with profiles.maintenance_bypass
-- starts a rental. The server actions check the same rule
-- (src/lib/maintenance-rule.ts + src/lib/maintenance.ts); this is the half
-- the browser cannot skip. Change both together.
-- ─────────────────────────────────────────────────────────────

-- The rule, for the caller only (same shape as is_admin()). An admin counts
-- through is_admin(), so with the two-step code once the account has it on,
-- like every other admin power; maintenance_bypass belongs to the account,
-- not to an admin session, and needs no code.
create or replace function public.maintenance_allows_caller()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    not coalesce((select s.maintenance_mode from public.site_settings s where s.id = 1), false)
    or public.is_admin()
    or exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid())
        and p.maintenance_bypass
    );
$$;

grant execute on function public.maintenance_allows_caller() to anon, authenticated;

comment on function public.maintenance_allows_caller() is
  'RLS helper; must stay executable by anon/authenticated (used in policies). Reveals only whether the caller may start a rental now: maintenance_mode is public and the caller can read their own role and maintenance_bypass anyway.';

-- conversations: the one rental table the browser can still insert into
-- (0050 opened it to a verified renter of an approved car). During
-- maintenance a verified account could otherwise open a thread with any
-- listed owner straight through PostgREST. Same policy as 0050 plus the gate.
drop policy if exists "conversations_insert_verified_renter" on public.conversations;
create policy "conversations_insert_verified_renter"
  on public.conversations for insert
  with check (
    renter_id = (select auth.uid())
    and renter_id <> owner_id
    and exists (
      select 1 from public.cars
      where cars.id = conversations.car_id
        and cars.owner_id = conversations.owner_id
        and cars.status = 'approved'
    )
    and exists (
      select 1 from public.identity_verifications iv
      where iv.user_id = (select auth.uid())
        and iv.status = 'approved'
    )
    and public.maintenance_allows_caller()
  );

-- bookings: no INSERT policy since 0036 (sendInquiry writes with the
-- service role). Revoked as well, so a policy added by mistake later still
-- opens nothing.
revoke insert on table public.bookings from anon, authenticated;

-- bookings: the invariant itself. Every booking is written by the service
-- role (auth.uid() is null there), so the check is on the renter the row is
-- for, not on the caller — the renter's account, hence its role.
create or replace function public.enforce_booking_maintenance_gate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce((select s.maintenance_mode from public.site_settings s where s.id = 1), false)
     and not exists (
       select 1 from public.profiles p
       where p.id = new.renter_id
         and (p.role = 'admin' or p.maintenance_bypass)
     )
  then
    raise exception 'Katalog GoMambo jest chwilowo zamknięty, więc rezerwacje i płatności są wstrzymane. Spróbuj ponownie później.'
      using errcode = 'P0001', hint = 'site_settings.maintenance_mode';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_booking_maintenance_gate() from public, anon, authenticated;

drop trigger if exists on_booking_insert_maintenance_gate on public.bookings;
create trigger on_booking_insert_maintenance_gate
  before insert on public.bookings
  for each row execute function public.enforce_booking_maintenance_gate();

-- ─────────────────────────────────────────────────────────────
-- 7b. PARTNER INTEGRITY (OWN-7 + N5)
-- ─────────────────────────────────────────────────────────────

-- Members no longer write the company rows through PostgREST (N5).
--
-- partners_update_member_or_admin and partner_private_update_member_or_admin
-- (0042) let any member PATCH a verified company straight through the API:
-- swap its NIP and legal name and stay 'active', rename it, or fill in the
-- payout-account columns. The app never writes either table from a user
-- session: savePartner (dashboard/firma/actions.ts) writes both with the
-- service role, and that is where a change of registration data sends the
-- company back to review, alerts the admins and, through
-- sync_partner_fleet_status, takes the fleet off sale. Same reasoning as 0050.
--
-- Not "flip the company to pending from a trigger" instead: a status change
-- made inside a member's session is reverted by enforce_partner_column_rules,
-- and the fleet pause it fires would run enforce_car_update_rules as that
-- member, which pins cars.rejection_reason, so the cars would lose the marker
-- that reactivation restores them by.
drop policy if exists "partners_update_member_or_admin" on public.partners;
drop policy if exists "partners_update_admin" on public.partners;
create policy "partners_update_admin"
  on public.partners for update
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "partner_private_update_member_or_admin" on public.partner_private;
drop policy if exists "partner_private_update_admin" on public.partner_private;
create policy "partner_private_update_admin"
  on public.partner_private for update
  using (public.is_admin())
  with check (public.is_admin());

-- Registration documents are filed by addPartnerDocument with the service
-- role, after it checks that the file sits under the company's own folder.
-- The member INSERT policy only let a hand-made request skip that check (any
-- storage_path, so a document the admin "verifies" need not be the company's
-- own) and the admin alert.
drop policy if exists "partner_documents_insert_member" on public.partner_documents;
revoke insert on table public.partner_documents from anon, authenticated;

-- Column rules on partner_private, as on profiles (0036, 0051). A second
-- line of defence should a member UPDATE policy ever come back: the payout
-- account is the server's alone, and registration data changes only through
-- the company panel, where it sends the company back to review.
-- auth.uid() is null for the service role, which is how savePartner writes.
create or replace function public.enforce_partner_private_column_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  new.partner_id := old.partner_id;
  -- Where the company's payouts will go (Stage 6).
  new.stripe_connect_account_id := old.stripe_connect_account_id;
  new.stripe_connect_onboarded := old.stripe_connect_onboarded;

  if new.legal_name is distinct from old.legal_name
     or new.nip is distinct from old.nip
     or new.regon is distinct from old.regon
     or new.krs is distinct from old.krs then
    raise exception using
      errcode = '42501',
      message = 'Dane rejestrowe firmy (nazwa, NIP, REGON, KRS) zmienisz tylko w panelu firmy — po zmianie firma wraca do weryfikacji GoMambo.';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_partner_private_column_rules on public.partner_private;
create trigger enforce_partner_private_column_rules
  before update on public.partner_private
  for each row execute function public.enforce_partner_private_column_rules();

-- A document check attests specific registration data (OWN-7 + N5).
--
-- An extract marked "sprawdzony" for one legal name and NIP says nothing
-- about another. Without this, a company that changed its NIP or name would
-- go back to review still showing a checked extract, and the activation gate
-- below would let it straight through. Binds every caller (savePartner's
-- service role, the admin, the SQL editor): it is about what the mark means,
-- not about who may set it. Only identity documents are reset; the fleet
-- policy and other documents keep their mark.
create or replace function public.reset_partner_document_verification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.partner_documents
     set verified_at = null,
         verified_by = null
   where partner_id = new.partner_id
     and kind in ('krs', 'ceidg', 'nip_confirmation')
     and verified_at is not null;
  return null;
end;
$$;

drop trigger if exists reset_partner_document_verification on public.partner_private;
create trigger reset_partner_document_verification
  after update on public.partner_private
  for each row
  when (old.legal_name is distinct from new.legal_name
        or old.nip is distinct from new.nip
        or old.regon is distinct from new.regon
        or old.krs is distinct from new.krs)
  execute function public.reset_partner_document_verification();

-- No company goes live without a checked registration extract (OWN-7).
--
-- decidePartner checks this first and says why; this is the backstop for
-- everything else that can write partners.status: the admin's own session,
-- the SQL editor, a future code path, and a race with a change of NIP between
-- the check and the write. Outside the auth.uid() branch on purpose, like the
-- catalogue invariant on cars (0042): it binds the admin and the service role
-- too. Only the transition INTO 'active' is checked, so savePartner's rollback
-- (which restores 'active' only when its registration-data write failed, i.e.
-- when nothing was reset) and an unchanged active row are unaffected.
-- The member branch is unchanged from 0042.
create or replace function public.enforce_partner_column_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    -- Only GoMambo decides whether a company is verified and live.
    new.status := old.status;
    new.rejection_reason := old.rejection_reason;
  end if;

  if new.status = 'active'
     and old.status is distinct from 'active'
     and not exists (
       select 1 from public.partner_documents d
       where d.partner_id = new.id
         and d.kind in ('krs', 'ceidg')
         and d.verified_at is not null
     ) then
    raise exception using
      errcode = '23514',
      message = 'Nie można zweryfikować wypożyczalni bez sprawdzonego odpisu z KRS albo wydruku z CEIDG.';
  end if;

  return new;
end;
$$;

-- The trigger itself (0042) is unchanged; re-created so this section stands
-- on its own.
drop trigger if exists enforce_partner_column_rules on public.partners;
create trigger enforce_partner_column_rules
  before update on public.partners
  for each row execute function public.enforce_partner_column_rules();

revoke execute on function
  public.enforce_partner_private_column_rules(),
  public.reset_partner_document_verification(),
  public.enforce_partner_column_rules()
  from public, anon, authenticated;

-- The duplicate-NIP warning on /admin/partnerzy and in decidePartner looks
-- companies up by NIP.
create index if not exists idx_partner_private_nip on public.partner_private(nip);

-- ─────────────────────────────────────────────────────────────
-- 7c. A hidden review stops being public (dsa-reporting).
-- reviews_select_public (0018) was USING (true), so a review "deleted" by an
-- admin (deleted_at) was still readable through REST by everyone, anon too.
-- A hidden review is now seen only by its author (the statement of reasons
-- is about their content, and the renter's and owner's panels check by
-- reviewer_id whether a review exists already) and by an admin. The public
-- pages filter deleted_at is null anyway.
-- ─────────────────────────────────────────────────────────────
drop policy if exists "reviews_select_public" on public.reviews;
drop policy if exists "reviews_select_visible_or_author" on public.reviews;
create policy "reviews_select_visible_or_author"
  on public.reviews for select
  using (
    deleted_at is null
    or reviewer_id = (select auth.uid())
    or public.is_admin()
  );

-- ─────────────────────────────────────────────────────────────
-- 7d. Schema drift: 0005 is listed in schema_migrations, but production
-- still had the 0001 policy "car_images_insert_via_own_car" (owner only),
-- so an admin adding a photo to someone else's car on the edit page got
-- "new row violates row-level security policy". Recreate the 0005 policy.
-- ─────────────────────────────────────────────────────────────
drop policy if exists "car_images_insert_via_own_car" on public.car_images;
drop policy if exists "car_images_insert_via_own_car_or_admin" on public.car_images;
create policy "car_images_insert_via_own_car_or_admin"
  on public.car_images for insert
  with check (
    exists (
      select 1 from public.cars
      where cars.id = car_images.car_id
        and (cars.owner_id = auth.uid() or public.is_admin())
    )
  );

-- ─────────────────────────────────────────────────────────────
-- 7e. A byte budget per account on the own-folder uploads (SEC-9).
-- The bucket limits of section 2 cap one file. The INSERT policies of
-- avatars (0006), car-images (0001), id-documents (0019) and car-insurance
-- (0020) let an account put any NUMBER of files into its own folder, so a
-- single account could fill the plan through the Storage API. Each policy
-- now also asks that the folder holds less than the bucket's budget
-- (storage_folder_bytes, section 2c; the file being uploaded is not counted,
-- so the last upload may overshoot by one file). Sized on what the app
-- uploads, with room for a failed clean-up:
--   car-images     150 MB  photos resized to 1920 px (≈ 0.3–1 MB each; at
--                          most 5 MB): ≈ 20 cars with 8 photos even at 1 MB
--   avatars         15 MB  3 files at the 5 MB limit: the new avatar is
--                          uploaded before the old one is removed
--                          (avatar-manager.tsx → setAvatar), plus one whose
--                          removal failed
--   id-documents    50 MB  10 files at the 5 MB limit: the three photos of
--                          the current verification, a full retake in flight
--                          (refused uploads are removed by the form and the
--                          server), and pre-pickup selfies and phone photos
--                          the server stored in the folder (they count too)
--   car-insurance   80 MB  10 files at the 8 MB limit: one policy per car,
--                          the new one uploaded before the old one is removed
-- An admin is exempt: the edit page uploads an admin's photos for anyone's
-- car into the admin's own folder (photo-manager.tsx), and the add-a-car
-- tool uploads there before moving the files to the owner. TO authenticated:
-- an anonymous session never uploads to these buckets (the folder check
-- needs auth.uid()), and storage_folder_bytes is not executable by anon.
-- Names unchanged, so the SELECT and DELETE policies keep their pairs.
-- ─────────────────────────────────────────────────────────────
drop policy if exists "car_images_storage_owner_insert" on storage.objects;
create policy "car_images_storage_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'car-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (public.is_admin() or public.storage_folder_bytes('car-images') < 157286400)
  );

drop policy if exists "avatars_storage_owner_insert" on storage.objects;
create policy "avatars_storage_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (public.is_admin() or public.storage_folder_bytes('avatars') < 15728640)
  );

drop policy if exists "id_documents_owner_insert" on storage.objects;
create policy "id_documents_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'id-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (public.is_admin() or public.storage_folder_bytes('id-documents') < 52428800)
  );

drop policy if exists "car_insurance_owner_insert" on storage.objects;
create policy "car_insurance_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'car-insurance'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (public.is_admin() or public.storage_folder_bytes('car-insurance') < 83886080)
  );


-- ═════════════════════════════════════════════════════════════
-- 8. profile-privacy (SEC-2 / PAY-2). Last: DROP POLICY on profiles holds an
-- exclusive lock until COMMIT, and the middleware reads profiles on every
-- dashboard request.
--
-- 0009 let each side of a booking or a conversation SELECT the other's whole
-- profiles row: phone, role, Stripe Connect account, maintenance_bypass,
-- notification settings, terms. 0050 narrowed who may open a conversation,
-- but any verified renter may still open one about any approved car and then
-- read the owner's phone through /rest/v1/profiles. RLS filters rows, never
-- columns, so the other person's row has to stop being readable at all.
--
-- After this:
--   profiles       own row, or every row for an admin
--                  (profiles_select_own_or_admin, 0001)
--   profile_cards  id, full_name, avatar_path of yourself and of the people
--                  you share a booking or a conversation with - exactly the
--                  rows 0009 used to admit; admins see everyone
--   anything else about another person (phone, payout account) only through
--   the service role on the server. The owner's phone reaches the renter
--   solely in the pickup-instructions mail (src/lib/pickup-instructions.ts).
-- ═════════════════════════════════════════════════════════════

-- SECURITY DEFINER on purpose (security_invoker = false): profiles answers a
-- session with its own row only, so a caller-rights view would show nobody
-- else. The row filter below is the whole access rule. security_barrier keeps
-- user-supplied filters from being evaluated before it. Supabase's Security
-- Advisor reports this view as "Security Definer View": intended, see above.
create or replace view public.profile_cards
with (security_invoker = false, security_barrier = true)
as
select p.id, p.full_name, p.avatar_path
from public.profiles p
where p.id = (select auth.uid())
   or (select public.is_admin())
   or exists (
        select 1 from public.bookings b
        where (b.owner_id = (select auth.uid()) and b.renter_id = p.id)
           or (b.renter_id = (select auth.uid()) and b.owner_id = p.id)
      )
   or exists (
        select 1 from public.conversations c
        where (c.owner_id = (select auth.uid()) and c.renter_id = p.id)
           or (c.renter_id = (select auth.uid()) and c.owner_id = p.id)
      );

-- A one-table view is auto-updatable, and with definer rights an UPDATE
-- through it would change someone else's name past RLS. Supabase's default
-- privileges grant ALL on every new relation, so take everything back and
-- leave SELECT. anon needs it too: the public car page embeds the reviewer
-- through this view, and without the privilege the whole reviews query fails
-- (anon matches no row - auth.uid() is null).
revoke all on public.profile_cards from public, anon, authenticated, service_role;
grant select on public.profile_cards to anon, authenticated, service_role;

comment on view public.profile_cards is
  'Name and avatar of yourself and of the people you share a booking or a conversation with; admins see everyone (0054). SECURITY DEFINER on purpose: profiles answers a session with its own row only. SELECT only - the view is auto-updatable and would bypass RLS for writes.';

drop policy if exists "profiles_select_via_shared_booking_or_conversation" on public.profiles;

-- The end state is the point of this section: one read policy, own row or
-- admin. A policy added by hand in the dashboard would keep serving the
-- whole row, so stop rather than report success.
do $$
declare
  extra text;
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'profiles'
      and policyname = 'profiles_select_own_or_admin'
  ) then
    raise exception 'Brak polityki profiles_select_own_or_admin - przerywam, nikt nie odczytalby wlasnego profilu (logowanie)';
  end if;

  select string_agg(policyname, ', ') into extra
  from pg_policies
  where schemaname = 'public' and tablename = 'profiles'
    and cmd in ('SELECT', 'ALL')
    and policyname <> 'profiles_select_own_or_admin';
  if extra is not null then
    raise exception 'profiles ma jeszcze inne polityki odczytu: % - przerywam, dalej odslanialyby caly wiersz', extra;
  end if;
end;
$$;


-- ═════════════════════════════════════════════════════════════
-- 9. PostgREST must learn the new relations (profile_cards and the
-- relationships it infers from profiles.id, the new tables) before the new
-- code asks for them. Delivered at COMMIT; once, at the very end.
-- ═════════════════════════════════════════════════════════════
notify pgrst, 'reload schema';
