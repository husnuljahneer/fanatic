-- Transactional email and broadcasts (Resend) through a transactional outbox.
--
-- What this adds:
--   * email_outbox: one row per email. The email-dispatch Edge Function claims rows (FOR UPDATE SKIP LOCKED),
--     renders them, sends through Resend with Idempotency-Key = row id, and marks them sent / retried / failed.
--   * enqueue_email(): the single entry point (service_role and security definer functions only). A duplicate
--     dedupe key is ignored, so every trigger and reminder is exactly-once at the queue level.
--   * AFTER triggers on appointments, orders, creator_leads and creator_webinar_registrations that queue
--     confirmations, receipts and creator alerts. Each trigger catches its own errors (raise warning), so a
--     bug in email code can never block a booking, a signup or a payment.
--   * enqueue_due_reminders(): 24 h and 1 h reminders for bookings and webinars.
--   * Creator notification preferences, unsubscribe suppressions, broadcasts with abuse caps.
--
-- Inert until configured: rows queue as 'pending' and nothing is sent until email-dispatch runs with
-- RESEND_API_KEY set. Pending rows expire (48 h for transactional mail, the start time for reminders, 7 days
-- for broadcasts), so switching email on later never sends stale confirmations.
--
-- Blast radius: new tables and functions only, plus AFTER triggers named email_* on appointments, orders,
-- creator_leads and creator_webinar_registrations, and two plain indexes (appointments.starts_at for confirmed
-- rows, creator_webinar_registrations.starts_at) that take a short write lock on those tables while they build.
-- No existing function, column, policy or grant changes. Safe to re-run.
--
-- Rollback: drop the triggers named email_* on the four tables above (that alone stops all queueing), then the
-- functions created here, then the tables email_outbox, email_broadcasts, email_suppressions, email_preferences
-- and email_dispatch_status, and the indexes email_appointments_confirmed_start_idx and
-- email_webinar_registrations_start_idx. Migrations that call enqueue_email guard it with to_regprocedure.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.email_broadcasts (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  subject text not null check (char_length(subject) between 1 and 150 and subject !~ '[[:cntrl:]]'),
  body text not null check (char_length(body) between 1 and 20000),
  audience_tag text check (audience_tag is null or (char_length(audience_tag) between 1 and 30 and audience_tag !~ '[[:cntrl:]]')),
  status text not null default 'draft' check (status in ('draft', 'queued', 'sending', 'sent', 'cancelled')),
  recipient_count integer not null default 0 check (recipient_count >= 0),
  sent_count integer not null default 0 check (sent_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  skipped_count integer not null default 0 check (skipped_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  queued_at timestamptz,
  sent_at timestamptz
);

create index if not exists email_broadcasts_creator_idx on public.email_broadcasts (creator_id, created_at desc);

create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  -- Null only for platform mail that belongs to no creator.
  creator_id uuid references auth.users (id) on delete cascade,
  kind text not null,
  to_email text not null check (char_length(to_email) between 3 and 254 and to_email = lower(to_email)),
  to_name text not null default '' check (char_length(to_name) <= 100),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  broadcast_id uuid references public.email_broadcasts (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '48 hours',
  locked_at timestamptz,
  -- Short machine codes only (e.g. resend_422_validation_error): never addresses or message text.
  last_error text check (last_error is null or char_length(last_error) <= 200),
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint email_outbox_dedupe_key_key unique (dedupe_key)
);

alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox
  add constraint email_outbox_kind_check
  check (kind in (
    'booking_confirmed', 'booking_cancelled', 'booking_cancelled_creator', 'booking_reminder', 'new_booking_creator',
    'order_receipt', 'new_sale_creator', 'download_ready', 'webinar_registered', 'webinar_reminder',
    'new_lead_creator', 'broadcast', 'notice', 'test'
  ));

create index if not exists email_outbox_due_idx on public.email_outbox (next_attempt_at) where status = 'pending';
create index if not exists email_outbox_sending_idx on public.email_outbox (locked_at) where status = 'sending';
create index if not exists email_outbox_creator_idx on public.email_outbox (creator_id, created_at desc);
create index if not exists email_outbox_recipient_idx on public.email_outbox (to_email, created_at desc);
create index if not exists email_outbox_broadcast_idx on public.email_outbox (broadcast_id, status) where broadcast_id is not null;
create index if not exists email_outbox_created_idx on public.email_outbox (created_at);

-- Per-creator unsubscribes. Marketing mail is never queued for a suppressed address.
create table if not exists public.email_suppressions (
  creator_id uuid not null references auth.users (id) on delete cascade,
  email text not null check (char_length(email) between 3 and 254 and email = lower(email)),
  reason text not null default 'unsubscribe' check (reason in ('unsubscribe', 'complaint', 'bounce')),
  created_at timestamptz not null default now(),
  primary key (creator_id, email)
);

-- Creator notification preferences. No row = every default (all on).
create table if not exists public.email_preferences (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  notify_new_sale boolean not null default true,
  notify_new_booking boolean not null default true,
  notify_new_lead boolean not null default true,
  customer_reminders boolean not null default true,
  customer_join_links boolean not null default true,
  customer_reply_to boolean not null default true,
  updated_at timestamptz not null default now()
);

-- Heartbeat written by email-dispatch on every run, so the studio can say whether sending is set up.
create table if not exists public.email_dispatch_status (
  id boolean primary key default true check (id),
  configured boolean not null default false,
  last_run_at timestamptz,
  last_sent_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 200),
  updated_at timestamptz not null default now()
);

alter table public.email_outbox enable row level security;
alter table public.email_broadcasts enable row level security;
alter table public.email_suppressions enable row level security;
alter table public.email_preferences enable row level security;
alter table public.email_dispatch_status enable row level security;

-- Creators read their own broadcasts and preferences; every write goes through the functions below.
-- The outbox, suppressions and dispatch status have no policies: creators see aggregates through get_email_settings().
drop policy if exists "Creators read their broadcasts" on public.email_broadcasts;
create policy "Creators read their broadcasts"
  on public.email_broadcasts for select
  to authenticated
  using (auth.uid() = creator_id);

drop policy if exists "Creators read their email preferences" on public.email_preferences;
create policy "Creators read their email preferences"
  on public.email_preferences for select
  to authenticated
  using (auth.uid() = creator_id);

revoke all on table public.email_outbox from public, anon, authenticated;
revoke all on table public.email_broadcasts from public, anon, authenticated;
revoke all on table public.email_suppressions from public, anon, authenticated;
revoke all on table public.email_preferences from public, anon, authenticated;
revoke all on table public.email_dispatch_status from public, anon, authenticated;
grant select on table public.email_broadcasts to authenticated;
grant select on table public.email_preferences to authenticated;
grant all on table public.email_outbox to service_role;
grant all on table public.email_broadcasts to service_role;
grant all on table public.email_suppressions to service_role;
grant all on table public.email_preferences to service_role;
grant all on table public.email_dispatch_status to service_role;

-- Reminder scans look up upcoming sessions across all creators.
create index if not exists email_appointments_confirmed_start_idx
  on public.appointments (starts_at)
  where status = 'confirmed';
create index if not exists email_webinar_registrations_start_idx
  on public.creator_webinar_registrations (starts_at);

-- ---------------------------------------------------------------------------
-- 2. Internal helpers (no grants: only security definer code calls them)
-- ---------------------------------------------------------------------------

create or replace function public.email_is_valid_address(p_email text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    char_length(p_email) between 3 and 254
    and p_email ~ '^[^@[:space:][:cntrl:]<>(),;:"]+@[^@[:space:][:cntrl:]<>(),;:"]+[.][^@[:space:][:cntrl:]<>(),;:".]+$'
    and p_email !~* '[.@]invalid$',
    false
  );
$$;

-- auth.users belongs to Supabase Auth. Read it dynamically so this migration also loads where the layout
-- differs (the local test stub has no email column); unknown means no row.
create or replace function public.email_creator_identity(p_creator_id uuid)
returns table (email text, email_confirmed boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query execute
    'select lower(u.email::text), (u.email_confirmed_at is not null) from auth.users as u where u.id = $1'
    using p_creator_id;
exception
  when undefined_column or undefined_table or insufficient_privilege then
    return;
end;
$$;

create or replace function public.email_creator_address(p_creator_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  select identity.email into v_email from public.email_creator_identity(p_creator_id) as identity;
  return case when public.email_is_valid_address(v_email) then v_email end;
end;
$$;

create or replace function public.email_pref(p_creator_id uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (to_jsonb(prefs) ->> p_key)::boolean from public.email_preferences as prefs where prefs.creator_id = p_creator_id),
    true
  );
$$;

create or replace function public.email_published_block(p_creator_id uuid, p_block_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select entries.item
  from public.creator_storefronts as storefront,
       jsonb_array_elements(coalesce(storefront.published_blocks, '[]'::jsonb)) as entries(item)
  where storefront.id = p_creator_id
    and entries.item->>'id' = p_block_id
  limit 1;
$$;

create or replace function public.email_creator_timezone(p_creator_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select storefront.timezone from public.creator_storefronts as storefront where storefront.id = p_creator_id), 'Asia/Kolkata');
$$;

-- The generic 'notice' kind other features use (see the email contract in supabase/README.md).
-- Notices carry text from other features (membership emails, Q&A answers). Structure errors raise;
-- content is clamped (lengths, control characters) and unsafe links are dropped, so a long answer or an odd
-- link never fails the caller's transaction. Returns null when the structure is wrong.
create or replace function public.email_normalize_notice(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_subject text;
  v_heading text;
  v_lines jsonb := '[]'::jsonb;
  v_label text;
  v_url text;
begin
  if jsonb_typeof(p) is distinct from 'object'
     or jsonb_typeof(p->'subject') is distinct from 'string'
     or coalesce(jsonb_typeof(p->'heading'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(p->'lines'), 'null') not in ('array', 'null')
     or coalesce(jsonb_typeof(p->'cta_label'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(p->'cta_url'), 'null') not in ('string', 'null')
     or coalesce(jsonb_typeof(p->'reply_to_creator'), 'null') not in ('boolean', 'null') then
    return null;
  end if;
  v_subject := left(btrim(regexp_replace(p->>'subject', '[[:cntrl:]]+', ' ', 'g')), 150);
  if v_subject = '' then
    return null;
  end if;
  v_heading := nullif(left(btrim(regexp_replace(coalesce(p->>'heading', ''), '[[:cntrl:]]+', ' ', 'g')), 150), '');
  if jsonb_typeof(p->'lines') = 'array' then
    select coalesce(jsonb_agg(to_jsonb(kept.line) order by kept.ord), '[]'::jsonb) into v_lines
    from (
      select cleaned.line, cleaned.ord
      from (
        select left(btrim(regexp_replace(entries.value #>> '{}', '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]', '', 'g')), 10000) as line,
               entries.ord
        from jsonb_array_elements(p->'lines') with ordinality as entries(value, ord)
        where jsonb_typeof(entries.value) = 'string'
      ) as cleaned
      where cleaned.line <> ''
      order by cleaned.ord
      limit 30
    ) as kept;
  end if;
  -- Absolute https URL, or an app path such as /m/<token> (the dispatcher prefixes APP_URL). Else no button.
  v_url := btrim(coalesce(p->>'cta_url', ''));
  if v_url = '' or char_length(v_url) > 2000 or v_url !~ '^(https://[^[:space:]]+|/[^/[:space:]\\][^[:space:]]*)$' then
    v_url := null;
  end if;
  v_label := nullif(left(btrim(regexp_replace(coalesce(p->>'cta_label', ''), '[[:cntrl:]]+', ' ', 'g')), 60), '');
  return jsonb_strip_nulls(jsonb_build_object(
    'subject', v_subject,
    'heading', v_heading,
    'lines', v_lines,
    'cta_label', case when v_url is not null then coalesce(v_label, 'Open') end,
    'cta_url', v_url,
    'reply_to_creator', coalesce((p->>'reply_to_creator')::boolean, false)
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. enqueue_email: the contract other features call
-- ---------------------------------------------------------------------------

create or replace function public.enqueue_email(
  p_creator_id uuid,
  p_kind text,
  p_to_email text,
  p_to_name text,
  p_payload jsonb,
  p_dedupe_key text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_to_email, '')));
  v_name text := left(trim(regexp_replace(coalesce(p_to_name, ''), '[[:cntrl:]]+', ' ', 'g')), 100);
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_status text := 'pending';
  v_error text;
  v_expires timestamptz := now() + interval '48 hours';
  v_starts timestamptz;
  v_cap integer;
begin
  -- Programming errors raise (callers' tests catch them).
  if p_kind is null or p_kind not in (
    'booking_confirmed', 'booking_cancelled', 'booking_cancelled_creator', 'booking_reminder', 'new_booking_creator',
    'order_receipt', 'new_sale_creator', 'download_ready', 'webinar_registered', 'webinar_reminder',
    'new_lead_creator', 'broadcast', 'notice', 'test'
  ) then
    raise exception 'enqueue_email: unknown kind %', coalesce(p_kind, 'null') using errcode = '22023';
  end if;
  if jsonb_typeof(v_payload) <> 'object' then
    raise exception 'enqueue_email: payload must be a JSON object' using errcode = '22023';
  end if;
  if p_kind = 'notice' then
    v_payload := public.email_normalize_notice(v_payload);
    if v_payload is null then
      raise exception 'enqueue_email: a notice needs a text subject; heading, lines, cta_label and cta_url must be text' using errcode = '22023';
    end if;
  end if;
  if octet_length(v_payload::text) > 65536 then
    raise exception 'enqueue_email: payload must be under 64 KB' using errcode = '22023';
  end if;
  if char_length(coalesce(p_dedupe_key, '')) not between 1 and 200 then
    raise exception 'enqueue_email: dedupe key must be 1-200 characters' using errcode = '22023';
  end if;
  if p_kind = 'broadcast' and p_creator_id is null then
    raise exception 'enqueue_email: broadcasts need a creator' using errcode = '22023';
  end if;

  -- A bad address is data, not a bug: skip quietly so the caller's transaction carries on.
  if not public.email_is_valid_address(v_email) then
    return;
  end if;

  if p_kind = 'broadcast' then
    v_expires := now() + interval '7 days';
    if exists (select 1 from public.email_suppressions as s where s.creator_id = p_creator_id and s.email = v_email) then
      v_status := 'skipped';
      v_error := 'suppressed';
    end if;
  elsif p_kind in ('booking_reminder', 'webinar_reminder') then
    begin
      v_starts := (v_payload->>'starts_at')::timestamptz;
    exception when others then
      v_starts := null;
    end;
    v_expires := least(v_expires, coalesce(v_starts, v_expires));
  end if;

  -- Visitor forms can name any address: cap mail per recipient so Fanatic can't be used to flood an inbox.
  v_cap := case
    when p_kind = 'broadcast' then null
    when p_kind in ('new_booking_creator', 'booking_cancelled_creator', 'new_sale_creator', 'new_lead_creator', 'test') then 300
    else 20
  end;
  if v_status = 'pending' and v_cap is not null and (
    select count(*) from (
      select 1 from public.email_outbox as o
      where o.to_email = v_email and o.created_at > now() - interval '1 hour'
      limit v_cap
    ) as recent
  ) >= v_cap then
    v_status := 'skipped';
    v_error := 'recipient_rate_limited';
  end if;

  insert into public.email_outbox (creator_id, kind, to_email, to_name, payload, dedupe_key, status, last_error, expires_at)
  values (p_creator_id, p_kind, v_email, v_name, v_payload, p_dedupe_key, v_status, v_error, v_expires)
  on conflict (dedupe_key) do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. What each event queues
-- ---------------------------------------------------------------------------

create or replace function public.email_queue_booking_confirmed(p_appointment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a public.appointments;
  v_details record;
  v_payload jsonb;
  v_creator_email text;
begin
  select * into v_a from public.appointments as a where a.id = p_appointment_id;
  if v_a.id is null or v_a.status <> 'confirmed' then
    return;
  end if;
  select * into v_details from public.get_block_private_details(v_a.creator_id, v_a.block_id);
  v_payload := jsonb_build_object(
    'appointment_id', v_a.id,
    'title', v_a.title,
    'starts_at', v_a.starts_at,
    'ends_at', v_a.ends_at,
    'timezone', v_a.timezone,
    'customer_name', v_a.customer_name,
    'location', nullif(v_details.location, ''),
    'is_paid', v_a.is_paid
  );
  perform public.enqueue_email(
    v_a.creator_id, 'booking_confirmed', v_a.customer_email, v_a.customer_name,
    v_payload || jsonb_build_object(
      'meeting_url', case when public.email_pref(v_a.creator_id, 'customer_join_links') then v_details.meeting_url end,
      'manage_token', v_a.manage_token
    ),
    'booking_confirmed:' || v_a.id
  );
  if public.email_pref(v_a.creator_id, 'notify_new_booking') then
    v_creator_email := public.email_creator_address(v_a.creator_id);
    if v_creator_email is not null then
      perform public.enqueue_email(
        v_a.creator_id, 'new_booking_creator', v_creator_email, '',
        v_payload || jsonb_build_object('customer_email', v_a.customer_email, 'customer_note', v_a.customer_note),
        'new_booking_creator:' || v_a.id
      );
    end if;
  end if;
end;
$$;

create or replace function public.email_queue_booking_cancelled(p_appointment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a public.appointments;
  v_payload jsonb;
  v_creator_email text;
begin
  select * into v_a from public.appointments as a where a.id = p_appointment_id;
  if v_a.id is null or v_a.status <> 'cancelled' then
    return;
  end if;

  -- Anything still waiting about this booking is now wrong.
  update public.email_outbox as o
  set status = 'skipped', last_error = 'booking_cancelled', updated_at = now()
  where o.creator_id = v_a.creator_id
    and o.status = 'pending'
    and o.kind in ('booking_confirmed', 'booking_reminder', 'new_booking_creator')
    and o.payload->>'appointment_id' = v_a.id::text;

  v_payload := jsonb_build_object(
    'appointment_id', v_a.id,
    'title', v_a.title,
    'starts_at', v_a.starts_at,
    'ends_at', v_a.ends_at,
    'timezone', v_a.timezone,
    'customer_name', v_a.customer_name,
    'cancelled_by', coalesce(v_a.cancelled_by, 'creator'),
    'is_paid', v_a.is_paid,
    'refunded', exists (select 1 from public.orders as o where o.appointment_id = v_a.id and o.status = 'refunded')
  );
  perform public.enqueue_email(
    v_a.creator_id, 'booking_cancelled', v_a.customer_email, v_a.customer_name, v_payload,
    'booking_cancelled:' || v_a.id
  );
  -- The creator hears about cancellations they didn't make themselves.
  if v_a.cancelled_by = 'customer' and public.email_pref(v_a.creator_id, 'notify_new_booking') then
    v_creator_email := public.email_creator_address(v_a.creator_id);
    if v_creator_email is not null then
      perform public.enqueue_email(
        v_a.creator_id, 'booking_cancelled_creator', v_creator_email, '',
        v_payload || jsonb_build_object('customer_email', v_a.customer_email),
        'booking_cancelled_creator:' || v_a.id
      );
    end if;
  end if;
end;
$$;

-- Paid offers: one receipt that doubles as the booking or webinar confirmation, and one sale alert.
create or replace function public.email_queue_order_fulfilled(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.orders;
  v_a public.appointments;
  v_r public.creator_webinar_registrations;
  v_block jsonb;
  v_meeting_url text;
  v_location text;
  v_token text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_timezone text;
  v_payload jsonb;
  v_creator_email text;
  v_extras jsonb := '[]'::jsonb;
  v_extra_amount integer := 0;
  v_extra_creator integer := 0;
  v_extra_fee integer := 0;
begin
  select * into v_o from public.orders as o where o.id = p_order_id;
  if v_o.id is null or v_o.creator_id is null or v_o.fulfillment_status <> 'fulfilled'
     or v_o.status not in ('paid', 'partially_refunded') then
    return;
  end if;
  -- Order add-ons (commerce migration: orders.parent_order_id) are listed on the main order's
  -- receipt and sale alert, so one checkout sends one email each. Dynamic SQL keeps this file
  -- valid before the commerce migration adds the column.
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'orders' and column_name = 'parent_order_id') then
    if (to_jsonb(v_o) ->> 'parent_order_id') is not null then
      return;
    end if;
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('title', c.title, 'amount_paise', c.amount_paise) order by c.created_at), '[]'::jsonb),
             coalesce(sum(c.amount_paise), 0)::integer, coalesce(sum(c.creator_amount_paise), 0)::integer,
             coalesce(sum(c.platform_fee_paise), 0)::integer
      from public.orders as c
      where c.parent_order_id = $1 and c.status not in ('failed', 'refunded')
    $q$ into v_extras, v_extra_amount, v_extra_creator, v_extra_fee using v_o.id;
  end if;

  v_block := public.email_published_block(v_o.creator_id, v_o.block_id);
  v_token := v_o.manage_token;
  if v_o.block_type = 'booking' then
    select * into v_a from public.appointments as a where a.id = v_o.appointment_id;
    if v_a.id is not null then
      v_token := v_a.manage_token;
      v_starts := v_a.starts_at;
      v_ends := v_a.ends_at;
      v_timezone := v_a.timezone;
    end if;
  elsif v_o.block_type = 'webinar' then
    select * into v_r from public.creator_webinar_registrations as r where r.id = v_o.registration_id;
    if v_r.id is not null then
      v_token := v_r.manage_token;
      v_starts := v_r.starts_at;
      v_ends := v_r.starts_at + interval '60 minutes';
      v_timezone := coalesce(nullif(v_block->>'timezone', ''), public.email_creator_timezone(v_o.creator_id));
    end if;
  end if;
  if v_o.block_type in ('booking', 'webinar') then
    select details.meeting_url, nullif(details.location, '') into v_meeting_url, v_location
    from public.get_block_private_details(v_o.creator_id, v_o.block_id) as details;
  end if;

  v_payload := jsonb_build_object(
    'order_id', v_o.id,
    'block_type', v_o.block_type,
    'title', v_o.title,
    'amount_paise', v_o.amount_paise,
    'payment_id', v_o.razorpay_payment_id,
    'paid_at', v_o.paid_at,
    'customer_name', v_o.customer_name,
    'file_name', v_o.file_name,
    'appointment_id', v_a.id,
    'registration_id', v_r.id,
    'starts_at', v_starts,
    'ends_at', v_ends,
    'timezone', v_timezone,
    'location', v_location,
    'extras', v_extras,
    'total_paise', v_o.amount_paise + v_extra_amount
  );
  perform public.enqueue_email(
    v_o.creator_id, 'order_receipt', v_o.customer_email, v_o.customer_name,
    v_payload || jsonb_build_object(
      'manage_token', v_token,
      'meeting_url', case when v_starts is not null and public.email_pref(v_o.creator_id, 'customer_join_links') then v_meeting_url end
    ),
    'order_receipt:' || v_o.id
  );
  if public.email_pref(v_o.creator_id, 'notify_new_sale') then
    v_creator_email := public.email_creator_address(v_o.creator_id);
    if v_creator_email is not null then
      perform public.enqueue_email(
        v_o.creator_id, 'new_sale_creator', v_creator_email, '',
        v_payload || jsonb_build_object(
          'customer_email', v_o.customer_email,
          'creator_amount_paise', v_o.creator_amount_paise + v_extra_creator,
          'platform_fee_paise', v_o.platform_fee_paise + v_extra_fee
        ),
        'new_sale_creator:' || v_o.id
      );
    end if;
  end if;
end;
$$;

create or replace function public.email_queue_lead(p_lead_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_l public.creator_leads;
  v_block jsonb;
  v_title text;
  v_creator_email text;
begin
  select * into v_l from public.creator_leads as l where l.id = p_lead_id;
  if v_l.id is null then
    return;
  end if;
  v_block := public.email_published_block(v_l.creator_id, v_l.block_id);
  v_title := coalesce(nullif(trim(v_block->>'title'), ''), 'Free download');
  -- The manage page (/m/<token>) lets them download again: the signed file link itself expires in a minute.
  perform public.enqueue_email(
    v_l.creator_id, 'download_ready', v_l.customer_email, v_l.customer_name,
    jsonb_build_object(
      'lead_id', v_l.id,
      'title', v_title,
      'file_name', left(coalesce(v_block->>'fileName', ''), 180),
      'customer_name', v_l.customer_name,
      'manage_token', v_l.manage_token
    ),
    'download_ready:' || v_l.id
  );
  if public.email_pref(v_l.creator_id, 'notify_new_lead') then
    v_creator_email := public.email_creator_address(v_l.creator_id);
    if v_creator_email is not null then
      perform public.enqueue_email(
        v_l.creator_id, 'new_lead_creator', v_creator_email, '',
        jsonb_build_object(
          'source', 'download',
          'title', v_title,
          'customer_name', v_l.customer_name,
          'customer_email', v_l.customer_email,
          'marketing_consent', v_l.marketing_consent
        ),
        'new_lead_creator:' || v_l.id
      );
    end if;
  end if;
end;
$$;

create or replace function public.email_queue_webinar_registration(p_registration_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.creator_webinar_registrations;
  v_block jsonb;
  v_title text;
  v_details record;
  v_payload jsonb;
  v_creator_email text;
begin
  select * into v_r from public.creator_webinar_registrations as r where r.id = p_registration_id;
  if v_r.id is null then
    return;
  end if;
  -- Paid registrations are inserted by fulfill_paid_order while the order is paid but not yet fulfilled;
  -- the order receipt covers them.
  if exists (
    select 1 from public.orders as o
    where o.creator_id = v_r.creator_id
      and o.block_id = v_r.block_id
      and o.block_type = 'webinar'
      and lower(o.customer_email) = lower(v_r.customer_email)
      and o.status = 'paid'
      and o.fulfillment_status = 'pending'
  ) then
    return;
  end if;

  v_block := public.email_published_block(v_r.creator_id, v_r.block_id);
  v_title := coalesce(nullif(trim(v_block->>'title'), ''), 'Webinar');
  select * into v_details from public.get_block_private_details(v_r.creator_id, v_r.block_id);
  v_payload := jsonb_build_object(
    'registration_id', v_r.id,
    'title', v_title,
    'starts_at', v_r.starts_at,
    'ends_at', v_r.starts_at + interval '60 minutes',
    'timezone', coalesce(nullif(v_block->>'timezone', ''), public.email_creator_timezone(v_r.creator_id)),
    'customer_name', v_r.customer_name
  );
  perform public.enqueue_email(
    v_r.creator_id, 'webinar_registered', v_r.customer_email, v_r.customer_name,
    v_payload || jsonb_build_object(
      'meeting_url', case when public.email_pref(v_r.creator_id, 'customer_join_links') then v_details.meeting_url end,
      'manage_token', v_r.manage_token
    ),
    'webinar_registered:' || v_r.id
  );
  if public.email_pref(v_r.creator_id, 'notify_new_lead') then
    v_creator_email := public.email_creator_address(v_r.creator_id);
    if v_creator_email is not null then
      perform public.enqueue_email(
        v_r.creator_id, 'new_lead_creator', v_creator_email, '',
        jsonb_build_object(
          'source', 'webinar',
          'title', v_title,
          'starts_at', v_r.starts_at,
          'timezone', v_payload->>'timezone',
          'customer_name', v_r.customer_name,
          'customer_email', v_r.customer_email,
          'marketing_consent', v_r.marketing_consent
        ),
        'new_lead_creator:' || v_r.id
      );
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Triggers. Each one catches its own errors: email must never block the write that caused it.
-- ---------------------------------------------------------------------------

create or replace function public.email_on_appointment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if new.status = 'confirmed' and not new.is_paid
       and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
      -- Paid bookings are confirmed by fulfill_paid_order; the order receipt covers them.
      perform public.email_queue_booking_confirmed(new.id);
    elsif tg_op = 'UPDATE' and new.status = 'cancelled' and old.status = 'confirmed' and new.starts_at > now() then
      perform public.email_queue_booking_cancelled(new.id);
    end if;
  exception when others then
    raise warning 'email: appointment % not queued (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;

create or replace function public.email_on_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public.email_queue_order_fulfilled(new.id);
  exception when others then
    raise warning 'email: order % not queued (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;

create or replace function public.email_on_lead()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public.email_queue_lead(new.id);
  exception when others then
    raise warning 'email: lead % not queued (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;

create or replace function public.email_on_webinar_registration()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public.email_queue_webinar_registration(new.id);
  exception when others then
    raise warning 'email: registration % not queued (%)', new.id, sqlstate;
  end;
  return null;
end;
$$;

-- A fresh opt-in (consent ticked on a form after an unsubscribe) lifts the unsubscribe.
create or replace function public.email_on_consent_given()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if new.creator_id is not null then
      delete from public.email_suppressions as s
      where s.creator_id = new.creator_id
        and s.email = lower(new.customer_email)
        and s.reason = 'unsubscribe';
    end if;
  exception when others then
    raise warning 'email: consent sync failed (%)', sqlstate;
  end;
  return null;
end;
$$;

-- Erasure (manage link or creator) and record deletion: forget queued and sent mail about that person.
create or replace function public.email_forget_contact()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid := old.creator_id;
  v_email text := lower(old.customer_email);
  v_broadcasts uuid[];
  v_broadcast uuid;
begin
  begin
    if v_creator is null or v_email is null then
      return null;
    end if;
    with removed as (
      delete from public.email_outbox as o
      where o.creator_id = v_creator
        and (o.to_email = v_email or lower(o.payload->>'customer_email') = v_email)
      returning o.broadcast_id
    )
    select array_agg(distinct removed.broadcast_id) filter (where removed.broadcast_id is not null)
      into v_broadcasts
    from removed;
    foreach v_broadcast in array coalesce(v_broadcasts, '{}'::uuid[]) loop
      perform public.email_refresh_broadcast(v_broadcast);
    end loop;
    delete from public.email_suppressions as s where s.creator_id = v_creator and s.email = v_email;
  exception when others then
    raise warning 'email: forget failed (%)', sqlstate;
  end;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reminders (called by email-dispatch every minute)
-- ---------------------------------------------------------------------------

create or replace function public.enqueue_due_reminders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_item record;
  v_details record;
  v_block jsonb;
  v_join boolean;
begin
  -- 24 h reminder: sent once the session is within a day (and more than 2 h away), only if it was booked
  -- more than 25 h ahead. 1 h reminder: within the hour (more than 5 min away), only if booked over 2 h ahead.
  -- The dedupe key includes the start time, so a rescheduled webinar is reminded again.
  for v_item in
    select a.id, a.creator_id, a.block_id, a.title, a.starts_at, a.ends_at, a.timezone, a.customer_name,
           a.customer_email, a.manage_token, a.is_paid, windows.lead_label,
           'booking_reminder:' || windows.lead_label || ':' || a.id || ':' || floor(extract(epoch from a.starts_at))::bigint as dedupe_key
    from (values
            ('24h'::text, interval '24 hours', interval '2 hours', interval '25 hours'),
            ('1h'::text, interval '1 hour', interval '5 minutes', interval '2 hours')
         ) as windows(lead_label, lead_time, min_left, min_notice)
    join public.appointments as a
      on a.status = 'confirmed'
     and a.starts_at > now() + windows.min_left
     and a.starts_at <= now() + windows.lead_time
     and a.created_at <= a.starts_at - windows.min_notice
    where not exists (
      select 1 from public.email_outbox as o
      where o.dedupe_key = 'booking_reminder:' || windows.lead_label || ':' || a.id || ':' || floor(extract(epoch from a.starts_at))::bigint
    )
      and public.email_pref(a.creator_id, 'customer_reminders')
    order by a.starts_at
    limit 2000
  loop
    begin
      select * into v_details from public.get_block_private_details(v_item.creator_id, v_item.block_id);
      v_join := public.email_pref(v_item.creator_id, 'customer_join_links');
      perform public.enqueue_email(
        v_item.creator_id, 'booking_reminder', v_item.customer_email, v_item.customer_name,
        jsonb_build_object(
          'appointment_id', v_item.id,
          'lead', v_item.lead_label,
          'title', v_item.title,
          'starts_at', v_item.starts_at,
          'ends_at', v_item.ends_at,
          'timezone', v_item.timezone,
          'customer_name', v_item.customer_name,
          'location', nullif(v_details.location, ''),
          'meeting_url', case when v_join then v_details.meeting_url end,
          'manage_token', v_item.manage_token,
          'is_paid', v_item.is_paid
        ),
        v_item.dedupe_key
      );
      v_count := v_count + 1;
    exception when others then
      raise warning 'email: booking reminder % not queued (%)', v_item.id, sqlstate;
    end;
  end loop;

  for v_item in
    select r.id, r.creator_id, r.block_id, r.starts_at, r.customer_name, r.customer_email, r.manage_token, windows.lead_label,
           'webinar_reminder:' || windows.lead_label || ':' || r.id || ':' || floor(extract(epoch from r.starts_at))::bigint as dedupe_key
    from (values
            ('24h'::text, interval '24 hours', interval '2 hours', interval '25 hours'),
            ('1h'::text, interval '1 hour', interval '5 minutes', interval '2 hours')
         ) as windows(lead_label, lead_time, min_left, min_notice)
    join public.creator_webinar_registrations as r
      on r.starts_at > now() + windows.min_left
     and r.starts_at <= now() + windows.lead_time
     and r.created_at <= r.starts_at - windows.min_notice
    where not exists (
      select 1 from public.email_outbox as o
      where o.dedupe_key = 'webinar_reminder:' || windows.lead_label || ':' || r.id || ':' || floor(extract(epoch from r.starts_at))::bigint
    )
      and public.email_pref(r.creator_id, 'customer_reminders')
    order by r.starts_at
    limit 5000
  loop
    begin
      v_block := public.email_published_block(v_item.creator_id, v_item.block_id);
      -- Removed or hidden webinars get no reminder.
      if v_block is null or v_block->>'type' <> 'webinar' or v_block->>'active' <> 'true' then
        continue;
      end if;
      select * into v_details from public.get_block_private_details(v_item.creator_id, v_item.block_id);
      v_join := public.email_pref(v_item.creator_id, 'customer_join_links');
      perform public.enqueue_email(
        v_item.creator_id, 'webinar_reminder', v_item.customer_email, v_item.customer_name,
        jsonb_build_object(
          'registration_id', v_item.id,
          'lead', v_item.lead_label,
          'title', coalesce(nullif(trim(v_block->>'title'), ''), 'Webinar'),
          'starts_at', v_item.starts_at,
          'ends_at', v_item.starts_at + interval '60 minutes',
          'timezone', coalesce(nullif(v_block->>'timezone', ''), public.email_creator_timezone(v_item.creator_id)),
          'customer_name', v_item.customer_name,
          'meeting_url', case when v_join then v_details.meeting_url end,
          'manage_token', v_item.manage_token
        ),
        v_item.dedupe_key
      );
      v_count := v_count + 1;
    exception when others then
      raise warning 'email: webinar reminder % not queued (%)', v_item.id, sqlstate;
    end;
  end loop;

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Dispatch: claim, complete, maintenance (service_role only)
-- ---------------------------------------------------------------------------

-- Recounts an active broadcast from its outbox rows and closes it when nothing is left to send.
create or replace function public.email_refresh_broadcast(p_broadcast_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_broadcasts as b
  set sent_count = counts.sent,
      failed_count = counts.failed,
      skipped_count = counts.skipped,
      status = case when b.status in ('queued', 'sending') and counts.open = 0 then 'sent' else b.status end,
      sent_at = case when b.status in ('queued', 'sending') and counts.open = 0 then now() else b.sent_at end,
      updated_at = now()
  from (
    select count(*) filter (where o.status = 'sent')::integer as sent,
           count(*) filter (where o.status = 'failed')::integer as failed,
           count(*) filter (where o.status = 'skipped')::integer as skipped,
           count(*) filter (where o.status in ('pending', 'sending'))::integer as open
    from public.email_outbox as o
    where o.broadcast_id = p_broadcast_id
  ) as counts
  where b.id = p_broadcast_id
    and b.status in ('queued', 'sending', 'cancelled');
end;
$$;

create or replace function public.email_expire_pending()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_broadcasts uuid[];
  v_broadcast uuid;
begin
  with expired as (
    update public.email_outbox as o
    set status = 'skipped', last_error = 'expired', updated_at = now()
    where o.status = 'pending' and o.expires_at <= now()
    returning o.broadcast_id
  )
  select count(*)::integer, array_agg(distinct expired.broadcast_id) filter (where expired.broadcast_id is not null)
    into v_count, v_broadcasts
  from expired;
  foreach v_broadcast in array coalesce(v_broadcasts, '{}'::uuid[]) loop
    perform public.email_refresh_broadcast(v_broadcast);
  end loop;
  return v_count;
end;
$$;

create or replace function public.claim_email_batch(p_limit integer)
returns setof public.email_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_ids uuid[];
begin
  -- A dispatcher that died mid-send leaves rows in 'sending'. Resend dedupes the retry on Idempotency-Key.
  update public.email_outbox as o
  set status = case when o.attempts >= 5 then 'failed' else 'pending' end,
      last_error = case when o.attempts >= 5 then 'stuck_in_sending' else o.last_error end,
      next_attempt_at = now(),
      locked_at = null,
      updated_at = now()
  where o.status = 'sending' and o.locked_at < now() - interval '10 minutes';

  perform public.email_expire_pending();

  -- Transactional mail first: a large broadcast never delays a booking confirmation.
  select array_agg(picked.id) into v_ids
  from (
    select o.id
    from public.email_outbox as o
    where o.status = 'pending' and o.next_attempt_at <= now()
    order by (o.kind = 'broadcast'), o.next_attempt_at
    limit v_limit
    for update skip locked
  ) as picked;

  if v_ids is null then
    return;
  end if;

  update public.email_outbox as o
  set status = 'sending', locked_at = now(), attempts = o.attempts + 1, updated_at = now()
  where o.id = any (v_ids);

  update public.email_broadcasts as b
  set status = 'sending', updated_at = now()
  where b.status = 'queued'
    and b.id in (select o.broadcast_id from public.email_outbox as o where o.id = any (v_ids) and o.broadcast_id is not null);

  return query
  select o.* from public.email_outbox as o
  where o.id = any (v_ids)
  order by (o.kind = 'broadcast'), o.next_attempt_at;
end;
$$;

-- p_status: sent | retry (backoff 1, 4, 16, 64 min; failed after 5 attempts) | failed | skipped
--         | release (never attempted this run: back to pending without using an attempt).
create or replace function public.complete_email(
  p_id uuid,
  p_status text,
  p_provider_message_id text default null,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.email_outbox;
  v_error text := nullif(left(regexp_replace(coalesce(p_error, ''), '[^A-Za-z0-9_.:-]+', '_', 'g'), 200), '');
begin
  if p_status is null or p_status not in ('sent', 'retry', 'failed', 'skipped', 'release') then
    raise exception 'complete_email: unknown status' using errcode = '22023';
  end if;
  select * into v_row from public.email_outbox as o where o.id = p_id for update;
  if v_row.id is null or v_row.status <> 'sending' then
    return;
  end if;

  if p_status = 'sent' then
    update public.email_outbox as o
    set status = 'sent', sent_at = now(), locked_at = null, last_error = null,
        provider_message_id = nullif(left(regexp_replace(coalesce(p_provider_message_id, ''), '[^A-Za-z0-9_.:-]+', '', 'g'), 100), ''),
        updated_at = now()
    where o.id = p_id;
  elsif p_status = 'release' then
    update public.email_outbox as o
    set status = 'pending', attempts = greatest(o.attempts - 1, 0), next_attempt_at = now() + interval '1 minute',
        locked_at = null, updated_at = now()
    where o.id = p_id;
  elsif p_status = 'retry' and v_row.attempts < 5 then
    update public.email_outbox as o
    set status = 'pending',
        next_attempt_at = now() + least(interval '1 minute' * power(4, greatest(o.attempts - 1, 0)), interval '6 hours'),
        last_error = v_error, locked_at = null, updated_at = now()
    where o.id = p_id;
  else
    update public.email_outbox as o
    set status = case when p_status = 'skipped' then 'skipped' else 'failed' end,
        last_error = coalesce(v_error, case when p_status = 'retry' then 'max_attempts' end),
        locked_at = null, updated_at = now()
    where o.id = p_id;
  end if;

  if v_row.broadcast_id is not null then
    perform public.email_refresh_broadcast(v_row.broadcast_id);
  end if;
end;
$$;

-- Expires stale pending mail and keeps 30 days of history (DPDP: the outbox holds personal data).
create or replace function public.email_outbox_maintenance()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purged integer;
begin
  perform public.email_expire_pending();
  delete from public.email_outbox as o
  where o.id in (
    select old_rows.id from public.email_outbox as old_rows
    where old_rows.status in ('sent', 'failed', 'skipped') and old_rows.created_at < now() - interval '30 days'
    limit 5000
  );
  get diagnostics v_purged = row_count;
  return v_purged;
end;
$$;

create or replace function public.record_email_dispatch_run(p_configured boolean, p_sent integer default 0, p_error text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.email_dispatch_status as s (id, configured, last_run_at, last_sent_at, last_error, updated_at)
  values (
    true,
    coalesce(p_configured, false),
    now(),
    case when coalesce(p_sent, 0) > 0 then now() end,
    nullif(left(regexp_replace(coalesce(p_error, ''), '[^A-Za-z0-9_.:-]+', '_', 'g'), 200), ''),
    now()
  )
  on conflict (id) do update
  set configured = excluded.configured,
      last_run_at = excluded.last_run_at,
      last_sent_at = coalesce(excluded.last_sent_at, s.last_sent_at),
      last_error = excluded.last_error,
      updated_at = now();
$$;

-- What the dispatcher needs to render a creator's mail: name, page, timezone, and Reply-To.
create or replace function public.get_email_creator_context(p_creator_ids uuid[])
returns table (creator_id uuid, display_name text, handle text, timezone text, email text, reply_to_enabled boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(array_length(p_creator_ids, 1), 0) > 500 then
    raise exception 'Too many creators in one request.' using errcode = '22023';
  end if;
  return query
  select ids.id,
         coalesce(storefront.published_display_name, storefront.display_name, 'A creator'),
         coalesce(storefront.published_handle, storefront.handle),
         coalesce(storefront.timezone, 'Asia/Kolkata'),
         public.email_creator_address(ids.id),
         public.email_pref(ids.id, 'customer_reply_to')
  from (select distinct unnest(p_creator_ids) as id) as ids
  left join public.creator_storefronts as storefront on storefront.id = ids.id;
end;
$$;

create or replace function public.email_service_ready()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select status.configured and status.last_run_at > now() - interval '15 minutes' from public.email_dispatch_status as status limit 1),
    false
  );
$$;

-- ---------------------------------------------------------------------------
-- 8. Unsubscribe (email-unsubscribe verifies the HMAC token first)
-- ---------------------------------------------------------------------------

create or replace function public.email_unsubscribe(p_creator_id uuid, p_email text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text;
  v_broadcasts uuid[];
  v_broadcast uuid;
begin
  if p_creator_id is null or not public.email_is_valid_address(v_email) then
    raise exception 'This unsubscribe link isn''t valid.';
  end if;
  select coalesce(storefront.published_display_name, storefront.display_name) into v_name
  from public.creator_storefronts as storefront where storefront.id = p_creator_id;
  if not exists (select 1 from auth.users as u where u.id = p_creator_id) then
    -- The creator's account is gone, and so is everything they could send.
    return null;
  end if;

  insert into public.email_suppressions (creator_id, email, reason)
  values (p_creator_id, v_email, 'unsubscribe')
  on conflict (creator_id, email) do nothing;

  -- Unsubscribing withdraws marketing consent everywhere, like the manage page does.
  update public.creator_leads set marketing_consent = false
  where creator_id = p_creator_id and customer_email = v_email and marketing_consent;
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = p_creator_id and customer_email = v_email and marketing_consent;
  update public.orders set marketing_consent = false
  where creator_id = p_creator_id and lower(customer_email) = v_email and marketing_consent;

  with dropped as (
    update public.email_outbox as o
    set status = 'skipped', last_error = 'unsubscribed', updated_at = now()
    where o.creator_id = p_creator_id and o.to_email = v_email and o.kind = 'broadcast' and o.status = 'pending'
    returning o.broadcast_id
  )
  select array_agg(distinct dropped.broadcast_id) filter (where dropped.broadcast_id is not null)
    into v_broadcasts
  from dropped;
  foreach v_broadcast in array coalesce(v_broadcasts, '{}'::uuid[]) loop
    perform public.email_refresh_broadcast(v_broadcast);
  end loop;

  return coalesce(v_name, 'this creator');
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Marketing audience: consenting, non-suppressed contacts (same consent model as get_creator_contacts)
-- ---------------------------------------------------------------------------

create or replace function public.email_marketing_audience(p_creator_id uuid, p_tag text)
returns table (email text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  with people as (
    select lower(lead.customer_email) as email, lead.customer_name as name, lead.created_at, lead.marketing_consent as consent
    from public.creator_leads as lead
    where lead.creator_id = p_creator_id
    union all
    select lower(registration.customer_email), registration.customer_name, registration.created_at, registration.marketing_consent
    from public.creator_webinar_registrations as registration
    where registration.creator_id = p_creator_id
    union all
    select lower(o.customer_email), o.customer_name, o.created_at, o.marketing_consent
    from public.orders as o
    where o.creator_id = p_creator_id and o.status in ('paid', 'refunded', 'partially_refunded') and o.erased_at is null
  )
  select people.email, (array_agg(people.name order by people.created_at desc))[1]
  from people
  where public.email_is_valid_address(people.email)
    and not exists (
      select 1 from public.email_suppressions as s where s.creator_id = p_creator_id and s.email = people.email
    )
    and (
      p_tag is null
      or exists (
        select 1 from public.creator_contact_profiles as profile
        where profile.creator_id = p_creator_id and profile.email = people.email and p_tag = any (profile.tags)
      )
    )
  group by people.email
  having bool_or(people.consent);
$$;

-- ---------------------------------------------------------------------------
-- 10. Studio: settings and delivery status
-- ---------------------------------------------------------------------------

create or replace function public.get_email_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prefs public.email_preferences;
  v_status public.email_dispatch_status;
  v_identity record;
  v_delivery jsonb;
  v_used integer;
begin
  if v_uid is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  select * into v_prefs from public.email_preferences as prefs where prefs.creator_id = v_uid;
  select * into v_status from public.email_dispatch_status as status limit 1;
  select * into v_identity from public.email_creator_identity(v_uid);

  select jsonb_build_object(
    'sent_30d', count(*) filter (where o.status = 'sent'),
    'failed_30d', count(*) filter (where o.status = 'failed'),
    'skipped_30d', count(*) filter (where o.status = 'skipped'),
    'waiting', count(*) filter (where o.status in ('pending', 'sending')),
    'last_sent_at', max(o.sent_at),
    'last_failed_at', max(o.updated_at) filter (where o.status = 'failed')
  )
  into v_delivery
  from public.email_outbox as o
  where o.creator_id = v_uid and o.created_at > now() - interval '30 days';

  select count(*)::integer into v_used
  from public.email_broadcasts as b
  where b.creator_id = v_uid and b.queued_at > now() - interval '24 hours';

  return jsonb_build_object(
    'preferences', jsonb_build_object(
      'notify_new_sale', coalesce(v_prefs.notify_new_sale, true),
      'notify_new_booking', coalesce(v_prefs.notify_new_booking, true),
      'notify_new_lead', coalesce(v_prefs.notify_new_lead, true),
      'customer_reminders', coalesce(v_prefs.customer_reminders, true),
      'customer_join_links', coalesce(v_prefs.customer_join_links, true),
      'customer_reply_to', coalesce(v_prefs.customer_reply_to, true)
    ),
    'service', jsonb_build_object(
      'state', case
        when v_status.configured is not true then 'not_configured'
        when v_status.last_run_at < now() - interval '15 minutes' then 'stalled'
        else 'ready'
      end,
      'last_run_at', v_status.last_run_at
    ),
    'delivery', v_delivery,
    'suppressed_count', (select count(*) from public.email_suppressions as s where s.creator_id = v_uid),
    'account_email', jsonb_build_object('known', v_identity.email is not null, 'confirmed', v_identity.email_confirmed),
    'limits', jsonb_build_object(
      'broadcasts_per_day', 2,
      'broadcasts_left_today', greatest(2 - coalesce(v_used, 0), 0),
      'max_recipients', 5000,
      'tests_per_day', 10
    )
  );
end;
$$;

create or replace function public.update_email_preferences(p_preferences jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
begin
  if v_uid is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  if p_preferences is null or jsonb_typeof(p_preferences) <> 'object' then
    raise exception 'Send preferences as an object.' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_preferences) loop
    if v_key not in ('notify_new_sale', 'notify_new_booking', 'notify_new_lead', 'customer_reminders', 'customer_join_links', 'customer_reply_to')
       or jsonb_typeof(p_preferences->v_key) <> 'boolean' then
      raise exception 'Unknown email preference: %', left(v_key, 40) using errcode = '22023';
    end if;
  end loop;

  insert into public.email_preferences (creator_id) values (v_uid) on conflict (creator_id) do nothing;
  update public.email_preferences as prefs
  set notify_new_sale = coalesce((p_preferences->>'notify_new_sale')::boolean, prefs.notify_new_sale),
      notify_new_booking = coalesce((p_preferences->>'notify_new_booking')::boolean, prefs.notify_new_booking),
      notify_new_lead = coalesce((p_preferences->>'notify_new_lead')::boolean, prefs.notify_new_lead),
      customer_reminders = coalesce((p_preferences->>'customer_reminders')::boolean, prefs.customer_reminders),
      customer_join_links = coalesce((p_preferences->>'customer_join_links')::boolean, prefs.customer_join_links),
      customer_reply_to = coalesce((p_preferences->>'customer_reply_to')::boolean, prefs.customer_reply_to),
      updated_at = now()
  where prefs.creator_id = v_uid;

  return public.get_email_settings();
end;
$$;

-- Caps test sends (both kinds) at 10 per creator per day; they go to the account email only.
create or replace function public.email_queue_test(p_creator_id uuid, p_kind text, p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  if not public.email_service_ready() then
    raise exception 'Email sending isn''t set up yet.';
  end if;
  v_email := public.email_creator_address(p_creator_id);
  if v_email is null then
    raise exception 'We couldn''t find your account email address.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('email_test'), pg_catalog.hashtext(p_creator_id::text));
  if (
    select count(*) from public.email_outbox as o
    where o.creator_id = p_creator_id
      and (o.kind = 'test' or (o.kind = 'broadcast' and o.broadcast_id is null))
      and o.created_at > now() - interval '24 hours'
  ) >= 10 then
    raise exception 'You can send up to 10 test emails a day. Try again tomorrow.';
  end if;
  perform public.enqueue_email(p_creator_id, p_kind, v_email, '', p_payload, p_kind || '_test:' || gen_random_uuid());
end;
$$;

create or replace function public.send_test_email()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  perform public.email_queue_test(auth.uid(), 'test', '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Studio: broadcasts
-- ---------------------------------------------------------------------------

create or replace function public.get_broadcast_audiences()
returns table (tag text, recipient_count integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  return query
  with audience as (
    select people.email from public.email_marketing_audience(v_uid, null) as people
  ),
  tags as (
    select distinct unnest(profile.tags) as tag
    from public.creator_contact_profiles as profile
    where profile.creator_id = v_uid
  )
  select null::text, (select count(*) from audience)::integer
  union all
  (
    select tags.tag,
           (select count(*) from public.creator_contact_profiles as profile
            join audience on audience.email = profile.email
            where profile.creator_id = v_uid and tags.tag = any (profile.tags))::integer
    from tags
    order by 2 desc, 1
    limit 50
  );
end;
$$;

create or replace function public.save_email_broadcast(p_id uuid, p_subject text, p_body text, p_audience_tag text)
returns public.email_broadcasts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_subject text := trim(regexp_replace(coalesce(p_subject, ''), '[[:cntrl:]]+', ' ', 'g'));
  -- Plain text: keep line breaks and tabs, drop other control characters.
  v_body text := trim(regexp_replace(replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n'), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'));
  v_tag text := nullif(lower(trim(coalesce(p_audience_tag, ''))), '');
  v_row public.email_broadcasts;
begin
  if v_uid is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  if char_length(v_subject) not between 1 and 150 then
    raise exception 'Write a subject of up to 150 characters.';
  end if;
  if char_length(v_body) not between 1 and 20000 then
    raise exception 'Write a message of up to 20,000 characters.';
  end if;
  if v_tag is not null and (char_length(v_tag) > 30 or v_tag ~ '[[:cntrl:]]') then
    raise exception 'Choose a valid tag.';
  end if;

  if p_id is null then
    if (select count(*) from public.email_broadcasts as b where b.creator_id = v_uid and b.status = 'draft') >= 50 then
      raise exception 'You have 50 drafts. Delete some before writing a new one.';
    end if;
    insert into public.email_broadcasts (creator_id, subject, body, audience_tag)
    values (v_uid, v_subject, v_body, v_tag)
    returning * into v_row;
  else
    update public.email_broadcasts as b
    set subject = v_subject, body = v_body, audience_tag = v_tag, updated_at = now()
    where b.id = p_id and b.creator_id = v_uid and b.status = 'draft'
    returning * into v_row;
    if v_row.id is null then
      raise exception 'Only drafts can be edited.';
    end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.delete_email_broadcast(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  -- Only drafts: queued, sent and cancelled broadcasts are the record behind the daily cap.
  delete from public.email_broadcasts as b
  where b.id = p_id and b.creator_id = auth.uid() and b.status = 'draft';
  if not found then
    raise exception 'Only drafts can be deleted.';
  end if;
end;
$$;

create or replace function public.send_email_broadcast_test(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.email_broadcasts as b where b.id = p_id and b.creator_id = auth.uid()) then
    raise exception 'Broadcast not found.';
  end if;
  -- broadcast_id stays null on the outbox row: tests don't count towards the broadcast.
  perform public.email_queue_test(auth.uid(), 'broadcast', jsonb_build_object('broadcast_id', p_id, 'is_test', true));
end;
$$;

create or replace function public.queue_email_broadcast(p_id uuid)
returns public.email_broadcasts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.email_broadcasts;
  v_identity record;
  v_audience integer;
  v_queued integer;
begin
  if v_uid is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  -- One queue operation per creator at a time, so the daily cap can't be raced.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('email_broadcast'), pg_catalog.hashtext(v_uid::text));

  select * into v_row from public.email_broadcasts as b where b.id = p_id and b.creator_id = v_uid for update;
  if v_row.id is null then
    raise exception 'Broadcast not found.';
  end if;
  if v_row.status <> 'draft' then
    raise exception 'This broadcast has already been sent or cancelled.';
  end if;
  if not public.email_service_ready() then
    raise exception 'Email sending isn''t set up yet, so broadcasts can''t go out.';
  end if;
  select * into v_identity from public.email_creator_identity(v_uid);
  if v_identity.email is not null and v_identity.email_confirmed is not true then
    raise exception 'Confirm your account email address before sending a broadcast.';
  end if;
  if not exists (select 1 from public.creator_storefronts as storefront where storefront.id = v_uid and storefront.published) then
    raise exception 'Publish your page before sending a broadcast.';
  end if;
  if (
    select count(*) from public.email_broadcasts as b
    where b.creator_id = v_uid and b.queued_at > now() - interval '24 hours'
  ) >= 2 then
    raise exception 'You can send up to 2 broadcasts a day. Try again tomorrow.';
  end if;

  select count(*) into v_audience from public.email_marketing_audience(v_uid, v_row.audience_tag);
  if v_audience = 0 then
    raise exception 'Nobody in this audience has agreed to get updates yet.';
  end if;
  if v_audience > 5000 then
    raise exception 'Broadcasts can go to up to 5,000 people for now. This audience has %. Pick a tag to send to fewer.', v_audience;
  end if;

  insert into public.email_outbox (creator_id, kind, to_email, to_name, payload, dedupe_key, broadcast_id, expires_at)
  select v_uid, 'broadcast', people.email, left(coalesce(people.name, ''), 100),
         jsonb_build_object('broadcast_id', v_row.id),
         'broadcast:' || v_row.id || ':' || people.email,
         v_row.id,
         now() + interval '7 days'
  from public.email_marketing_audience(v_uid, v_row.audience_tag) as people
  on conflict (dedupe_key) do nothing;
  get diagnostics v_queued = row_count;

  update public.email_broadcasts as b
  set status = 'queued', queued_at = now(), recipient_count = v_queued, updated_at = now()
  where b.id = v_row.id
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.cancel_email_broadcast(p_id uuid)
returns public.email_broadcasts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.email_broadcasts;
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage email.' using errcode = '42501';
  end if;
  update public.email_broadcasts as b
  set status = 'cancelled', updated_at = now()
  where b.id = p_id and b.creator_id = auth.uid() and b.status in ('queued', 'sending')
  returning * into v_row;
  if v_row.id is null then
    raise exception 'Only a broadcast that is still sending can be cancelled.';
  end if;
  update public.email_outbox as o
  set status = 'skipped', last_error = 'cancelled', updated_at = now()
  where o.broadcast_id = p_id and o.status = 'pending';
  perform public.email_refresh_broadcast(p_id);
  select * into v_row from public.email_broadcasts as b where b.id = p_id;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. Triggers
-- ---------------------------------------------------------------------------

drop trigger if exists email_appointment_insert on public.appointments;
create trigger email_appointment_insert
  after insert on public.appointments
  for each row when (new.status = 'confirmed')
  execute function public.email_on_appointment();

drop trigger if exists email_appointment_status on public.appointments;
create trigger email_appointment_status
  after update of status on public.appointments
  for each row when (old.status is distinct from new.status)
  execute function public.email_on_appointment();

drop trigger if exists email_appointment_forget on public.appointments;
create trigger email_appointment_forget
  after delete on public.appointments
  for each row execute function public.email_forget_contact();

drop trigger if exists email_order_fulfilled on public.orders;
create trigger email_order_fulfilled
  after update of fulfillment_status on public.orders
  for each row when (new.fulfillment_status = 'fulfilled' and old.fulfillment_status is distinct from 'fulfilled')
  execute function public.email_on_order();

drop trigger if exists email_order_forget on public.orders;
create trigger email_order_forget
  after update of erased_at on public.orders
  for each row when (old.erased_at is null and new.erased_at is not null)
  execute function public.email_forget_contact();

drop trigger if exists email_order_consent on public.orders;
create trigger email_order_consent
  after insert or update of marketing_consent on public.orders
  for each row when (new.marketing_consent)
  execute function public.email_on_consent_given();

drop trigger if exists email_lead_insert on public.creator_leads;
create trigger email_lead_insert
  after insert on public.creator_leads
  for each row execute function public.email_on_lead();

drop trigger if exists email_lead_forget on public.creator_leads;
create trigger email_lead_forget
  after delete on public.creator_leads
  for each row execute function public.email_forget_contact();

drop trigger if exists email_lead_consent on public.creator_leads;
create trigger email_lead_consent
  after insert or update of marketing_consent on public.creator_leads
  for each row when (new.marketing_consent)
  execute function public.email_on_consent_given();

drop trigger if exists email_webinar_insert on public.creator_webinar_registrations;
create trigger email_webinar_insert
  after insert on public.creator_webinar_registrations
  for each row execute function public.email_on_webinar_registration();

drop trigger if exists email_webinar_forget on public.creator_webinar_registrations;
create trigger email_webinar_forget
  after delete on public.creator_webinar_registrations
  for each row execute function public.email_forget_contact();

drop trigger if exists email_webinar_consent on public.creator_webinar_registrations;
create trigger email_webinar_consent
  after insert or update of marketing_consent on public.creator_webinar_registrations
  for each row when (new.marketing_consent)
  execute function public.email_on_consent_given();

-- ---------------------------------------------------------------------------
-- 13. Grants
-- ---------------------------------------------------------------------------

-- Internal: no caller outside security definer code.
revoke all on function public.email_is_valid_address(text) from public, anon, authenticated;
revoke all on function public.email_creator_identity(uuid) from public, anon, authenticated;
revoke all on function public.email_creator_address(uuid) from public, anon, authenticated;
revoke all on function public.email_pref(uuid, text) from public, anon, authenticated;
revoke all on function public.email_published_block(uuid, text) from public, anon, authenticated;
revoke all on function public.email_creator_timezone(uuid) from public, anon, authenticated;
revoke all on function public.email_normalize_notice(jsonb) from public, anon, authenticated;
revoke all on function public.email_queue_booking_confirmed(uuid) from public, anon, authenticated;
revoke all on function public.email_queue_booking_cancelled(uuid) from public, anon, authenticated;
revoke all on function public.email_queue_order_fulfilled(uuid) from public, anon, authenticated;
revoke all on function public.email_queue_lead(uuid) from public, anon, authenticated;
revoke all on function public.email_queue_webinar_registration(uuid) from public, anon, authenticated;
revoke all on function public.email_on_appointment() from public, anon, authenticated;
revoke all on function public.email_on_order() from public, anon, authenticated;
revoke all on function public.email_on_lead() from public, anon, authenticated;
revoke all on function public.email_on_webinar_registration() from public, anon, authenticated;
revoke all on function public.email_on_consent_given() from public, anon, authenticated;
revoke all on function public.email_forget_contact() from public, anon, authenticated;
revoke all on function public.email_refresh_broadcast(uuid) from public, anon, authenticated;
revoke all on function public.email_expire_pending() from public, anon, authenticated;
revoke all on function public.email_service_ready() from public, anon, authenticated;
revoke all on function public.email_marketing_audience(uuid, text) from public, anon, authenticated;
revoke all on function public.email_queue_test(uuid, text, jsonb) from public, anon, authenticated;

-- Service role (Edge Functions).
revoke all on function public.enqueue_email(uuid, text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.enqueue_due_reminders() from public, anon, authenticated;
revoke all on function public.claim_email_batch(integer) from public, anon, authenticated;
revoke all on function public.complete_email(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.email_outbox_maintenance() from public, anon, authenticated;
revoke all on function public.record_email_dispatch_run(boolean, integer, text) from public, anon, authenticated;
revoke all on function public.get_email_creator_context(uuid[]) from public, anon, authenticated;
revoke all on function public.email_unsubscribe(uuid, text) from public, anon, authenticated;
grant execute on function public.enqueue_email(uuid, text, text, text, jsonb, text) to service_role;
grant execute on function public.enqueue_due_reminders() to service_role;
grant execute on function public.claim_email_batch(integer) to service_role;
grant execute on function public.complete_email(uuid, text, text, text) to service_role;
grant execute on function public.email_outbox_maintenance() to service_role;
grant execute on function public.record_email_dispatch_run(boolean, integer, text) to service_role;
grant execute on function public.get_email_creator_context(uuid[]) to service_role;
grant execute on function public.email_unsubscribe(uuid, text) to service_role;

-- Creators (studio).
revoke all on function public.get_email_settings() from public, anon;
revoke all on function public.update_email_preferences(jsonb) from public, anon;
revoke all on function public.send_test_email() from public, anon;
revoke all on function public.get_broadcast_audiences() from public, anon;
revoke all on function public.save_email_broadcast(uuid, text, text, text) from public, anon;
revoke all on function public.delete_email_broadcast(uuid) from public, anon;
revoke all on function public.send_email_broadcast_test(uuid) from public, anon;
revoke all on function public.queue_email_broadcast(uuid) from public, anon;
revoke all on function public.cancel_email_broadcast(uuid) from public, anon;
grant execute on function public.get_email_settings() to authenticated;
grant execute on function public.update_email_preferences(jsonb) to authenticated;
grant execute on function public.send_test_email() to authenticated;
grant execute on function public.get_broadcast_audiences() to authenticated;
grant execute on function public.save_email_broadcast(uuid, text, text, text) to authenticated;
grant execute on function public.delete_email_broadcast(uuid) to authenticated;
grant execute on function public.send_email_broadcast_test(uuid) to authenticated;
grant execute on function public.queue_email_broadcast(uuid) to authenticated;
grant execute on function public.cancel_email_broadcast(uuid) to authenticated;
