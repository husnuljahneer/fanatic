-- Feature gaps: booking engine, customer self-service (DPDP), unpublish, creator timezone,
-- unified contacts, landing page address stability, webinar schedule sync.
-- Apply after 20261212010000_security_hardening.sql, together with the matching client.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Reads an integer from a JSON value (number or numeric string), clamped to a range.
-- plpgsql (not SQL) so a bad literal can never be constant-folded into a cast error.
create or replace function public.jsonb_int_between(p_value jsonb, p_min integer, p_max integer, p_default integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := p_value #>> '{}';
  v_int integer;
begin
  if p_value is null or jsonb_typeof(p_value) not in ('number', 'string') or coalesce(v_text, '') !~ '^[0-9]{1,6}$' then
    return p_default;
  end if;
  v_int := v_text::integer;
  if v_int between p_min and p_max then
    return v_int;
  end if;
  return p_default;
end;
$$;

revoke all on function public.jsonb_int_between(jsonb, integer, integer, integer) from public, anon, authenticated;

create or replace function public.new_manage_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
$$;

-- ---------------------------------------------------------------------------
-- 1. Creator timezone (analytics days, defaults)
-- ---------------------------------------------------------------------------

alter table public.creator_storefronts
  add column if not exists timezone text not null default 'Asia/Kolkata';

create or replace function public.validate_creator_storefront_timezone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Choose a valid timezone.' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists creator_storefronts_timezone on public.creator_storefronts;
create trigger creator_storefronts_timezone
  before insert or update of timezone on public.creator_storefronts
  for each row execute function public.validate_creator_storefront_timezone();

grant update (timezone) on table public.creator_storefronts to authenticated;

-- Analytics rows use the creator's local day, and sources stay bounded (replaces the earlier trigger body).
create or replace function public.cap_creator_analytics_sources()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_timezone text;
begin
  select storefront.timezone into v_timezone
  from public.creator_storefronts as storefront
  where storefront.id = new.creator_id;
  new.event_date := (now() at time zone coalesce(v_timezone, 'UTC'))::date;

  if new.source not in ('', 'other')
     and not exists (
       select 1
       from public.creator_storefront_analytics as analytics
       where analytics.creator_id = new.creator_id
         and analytics.event_date = new.event_date
         and analytics.source = new.source
     )
     and (
       select count(distinct analytics.source)
       from public.creator_storefront_analytics as analytics
       where analytics.creator_id = new.creator_id
         and analytics.event_date = new.event_date
     ) >= 50 then
    new.source := 'other';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Unpublish
-- ---------------------------------------------------------------------------

create or replace function public.unpublish_creator_storefront()
returns public.creator_storefronts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_storefront public.creator_storefronts;
begin
  if auth.uid() is null then
    raise exception 'Sign in to update your page.' using errcode = '42501';
  end if;
  update public.creator_storefronts as storefront
  set published = false
  where storefront.id = auth.uid()
  returning storefront.* into v_storefront;
  if not found then
    raise exception 'Create your storefront first.';
  end if;
  return v_storefront;
end;
$$;

revoke all on function public.unpublish_creator_storefront() from public, anon;
grant execute on function public.unpublish_creator_storefront() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Appointments: payment holds, customer manage links, cancellation metadata
-- ---------------------------------------------------------------------------

alter table public.appointments drop constraint if exists appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check
  check (status in ('confirmed', 'cancelled', 'pending_payment', 'expired'));

alter table public.appointments add column if not exists hold_expires_at timestamptz;
alter table public.appointments add column if not exists is_paid boolean not null default false;
alter table public.appointments add column if not exists cancelled_at timestamptz;
alter table public.appointments add column if not exists cancelled_by text;
alter table public.appointments drop constraint if exists appointments_cancelled_by_check;
alter table public.appointments
  add constraint appointments_cancelled_by_check check (cancelled_by is null or cancelled_by in ('creator', 'customer'));
alter table public.appointments add column if not exists manage_token text not null default public.new_manage_token();
create unique index if not exists appointments_manage_token_key on public.appointments (manage_token);
create index if not exists appointments_creator_active_idx
  on public.appointments (creator_id, starts_at)
  where status in ('confirmed', 'pending_payment');

create or replace function public.stamp_appointment_cancellation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    new.cancelled_at := now();
    new.cancelled_by := coalesce(new.cancelled_by, 'creator');
  end if;
  return new;
end;
$$;

drop trigger if exists appointments_stamp_cancellation on public.appointments;
create trigger appointments_stamp_cancellation
  before update of status on public.appointments
  for each row execute function public.stamp_appointment_cancellation();

-- Slot generator: buffers, minimum notice, daily cap, booking window, blocked dates,
-- longer sessions, and paid holds that have not expired.
create or replace function public.get_available_appointment_slots(
  p_storefront_handle text,
  p_block_id text,
  p_days integer default 14
)
returns table (
  slot_date date,
  slot_start timestamptz,
  duration_minutes integer,
  timezone text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_block jsonb;
  v_availability jsonb;
  v_day_schedule jsonb;
  v_timezone text;
  v_duration integer;
  v_buffer integer;
  v_notice integer;
  v_max_per_day integer;
  v_window integer;
  v_blocked jsonb;
  v_days integer;
  v_offset integer;
  v_local_day date;
  v_start_text text;
  v_end_text text;
  v_local_start timestamp;
  v_local_end timestamp;
  v_slot_start timestamptz;
  v_slot_end timestamptz;
  v_dow integer;
  v_earliest timestamptz;
  v_day_count integer;
begin
  select storefront.id, storefront.published_blocks
    into v_creator_id, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = p_storefront_handle
    and storefront.published = true;

  if v_creator_id is null or coalesce(jsonb_typeof(v_blocks), '') <> 'array' then
    return;
  end if;

  select item
    into v_block
  from jsonb_array_elements(v_blocks) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'booking'
    and item->>'active' = 'true'
  limit 1;

  if v_block is null or coalesce(v_block->>'access', 'free') not in ('free', 'paid') then
    return;
  end if;

  v_availability := v_block->'availability';
  if coalesce(jsonb_typeof(v_availability->'weekly'), '') <> 'array' then
    return;
  end if;

  v_timezone := v_availability->>'timezone';
  if v_timezone is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_timezone) then
    return;
  end if;

  v_duration := case
    when v_availability->>'durationMinutes' in ('15', '30', '45', '60', '90', '120')
      then (v_availability->>'durationMinutes')::integer
    else 0
  end;
  if v_duration = 0 then
    return;
  end if;

  v_buffer := public.jsonb_int_between(v_availability->'bufferMinutes', 0, 120, 0);
  v_notice := public.jsonb_int_between(v_availability->'minNoticeMinutes', 0, 20160, 0);
  v_max_per_day := public.jsonb_int_between(v_availability->'maxPerDay', 0, 50, 0);
  v_window := public.jsonb_int_between(v_availability->'windowDays', 1, 60, 14);
  v_blocked := case
    when jsonb_typeof(v_availability->'blockedDates') = 'array' then v_availability->'blockedDates'
    else '[]'::jsonb
  end;
  v_days := least(greatest(1, coalesce(p_days, 14)), v_window, 60);
  v_earliest := greatest(now(), now() + make_interval(mins => v_notice));

  for v_offset in 0..(v_days - 1) loop
    v_local_day := (now() at time zone v_timezone)::date + v_offset;
    if v_blocked ? v_local_day::text then
      continue;
    end if;

    v_dow := extract(isodow from v_local_day)::integer;
    v_day_schedule := null;

    select item
      into v_day_schedule
    from jsonb_array_elements(v_availability->'weekly') as entries(item)
    where item->>'day' = v_dow::text
      and item->>'enabled' = 'true'
    limit 1;

    if v_day_schedule is null then
      continue;
    end if;

    v_start_text := v_day_schedule->>'start';
    v_end_text := v_day_schedule->>'end';
    if coalesce(v_start_text, '') !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
       or coalesce(v_end_text, '') !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then
      continue;
    end if;

    v_local_start := v_local_day + v_start_text::time;
    v_local_end := v_local_day + v_end_text::time;
    if v_local_end <= v_local_start then
      continue;
    end if;

    if v_max_per_day > 0 then
      select count(*)
        into v_day_count
      from public.appointments as appointment
      where appointment.creator_id = v_creator_id
        and appointment.block_id = p_block_id
        and (appointment.status = 'confirmed'
             or (appointment.status = 'pending_payment' and appointment.hold_expires_at > now()))
        and (appointment.starts_at at time zone v_timezone)::date = v_local_day;
      if v_day_count >= v_max_per_day then
        continue;
      end if;
    end if;

    while v_local_start + make_interval(mins => v_duration) <= v_local_end loop
      v_slot_start := v_local_start at time zone v_timezone;
      v_slot_end := (v_local_start + make_interval(mins => v_duration)) at time zone v_timezone;

      if v_slot_start >= v_earliest
         and not exists (
           select 1
           from public.appointments as appointment
           where appointment.creator_id = v_creator_id
             and (appointment.status = 'confirmed'
                  or (appointment.status = 'pending_payment' and appointment.hold_expires_at > now()))
             and appointment.starts_at < v_slot_end + make_interval(mins => v_buffer)
             and appointment.ends_at + make_interval(mins => v_buffer) > v_slot_start
         ) then
        slot_date := v_local_day;
        slot_start := v_slot_start;
        duration_minutes := v_duration;
        timezone := v_timezone;
        return next;
      end if;

      v_local_start := v_local_start + make_interval(mins => v_duration);
    end loop;
  end loop;
end;
$$;

revoke all on function public.get_available_appointment_slots(text, text, integer) from public;
grant execute on function public.get_available_appointment_slots(text, text, integer) to anon, authenticated;

-- Shared reservation path for free bookings (confirmed now) and paid bookings (15-minute hold).
create or replace function public.reserve_creator_appointment(
  p_storefront_handle text,
  p_block_id text,
  p_slot_start timestamptz,
  p_customer_name text,
  p_customer_email text,
  p_customer_note text,
  p_paid boolean
)
returns public.appointments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_block jsonb;
  v_timezone text;
  v_duration integer;
  v_row public.appointments;
  v_customer_email text := lower(trim(coalesce(p_customer_email, '')));
  v_max_upcoming_per_email constant integer := 3;
begin
  if p_slot_start is null then
    raise exception 'Choose an available appointment time.';
  end if;

  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(v_customer_email) not between 3 and 254
     or v_customer_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or char_length(coalesce(p_customer_note, '')) > 500 then
    raise exception 'Enter a valid name, email, and note.';
  end if;

  select storefront.id, storefront.published_blocks
    into v_creator_id, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = p_storefront_handle
    and storefront.published = true;

  if v_creator_id is null or coalesce(jsonb_typeof(v_blocks), '') <> 'array' then
    raise exception 'This creator page is not available.';
  end if;

  select item
    into v_block
  from jsonb_array_elements(v_blocks) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'booking'
    and item->>'active' = 'true'
  limit 1;

  if v_block is null then
    raise exception 'This appointment is not available.';
  end if;
  if p_paid and coalesce(v_block->>'access', 'free') <> 'paid' then
    raise exception 'This appointment is not available for paid booking.';
  end if;
  if not p_paid and coalesce(v_block->>'access', 'free') <> 'free' then
    raise exception 'This appointment requires payment.';
  end if;

  v_timezone := v_block #>> '{availability,timezone}';
  if v_timezone is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_timezone) then
    raise exception 'This appointment timezone is invalid.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_creator_id::text),
    pg_catalog.hashtext(((p_slot_start at time zone v_timezone)::date)::text)
  );

  update public.appointments
  set status = 'expired'
  where creator_id = v_creator_id
    and status = 'pending_payment'
    and hold_expires_at <= now();

  if (
    select count(*)
    from public.appointments as appointment
    where appointment.creator_id = v_creator_id
      and appointment.customer_email = v_customer_email
      and (appointment.status = 'confirmed'
           or (appointment.status = 'pending_payment' and appointment.hold_expires_at > now()))
      and appointment.ends_at > now()
  ) >= v_max_upcoming_per_email then
    raise exception 'You already have % upcoming bookings with this creator.', v_max_upcoming_per_email;
  end if;

  select slots.duration_minutes
    into v_duration
  from public.get_available_appointment_slots(p_storefront_handle, p_block_id, 60) as slots
  where slots.slot_start = p_slot_start
  limit 1;

  if v_duration is null then
    raise exception 'That appointment time is no longer available.';
  end if;

  insert into public.appointments (
    creator_id, block_id, title, customer_name, customer_email, customer_note,
    starts_at, ends_at, timezone, status, hold_expires_at, is_paid
  )
  values (
    v_creator_id,
    p_block_id,
    coalesce(nullif(trim(v_block->>'title'), ''), 'Appointment'),
    trim(p_customer_name),
    v_customer_email,
    coalesce(p_customer_note, ''),
    p_slot_start,
    p_slot_start + make_interval(mins => v_duration),
    v_timezone,
    case when p_paid then 'pending_payment' else 'confirmed' end,
    case when p_paid then now() + interval '15 minutes' end,
    p_paid
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.reserve_creator_appointment(text, text, timestamptz, text, text, text, boolean) from public, anon, authenticated;

create or replace function public.get_block_private_details(p_creator_id uuid, p_block_id text)
returns table (meeting_url text, location text, replay_url text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select details.meeting_url
     from public.creator_webinar_details as details
     where details.creator_id = p_creator_id and details.block_id = p_block_id),
    (select left(coalesce(entries.item->>'location', ''), 200)
     from public.creator_storefronts as storefront,
          jsonb_array_elements(coalesce(storefront.published_blocks, '[]'::jsonb)) as entries(item)
     where storefront.id = p_creator_id and entries.item->>'id' = p_block_id
     limit 1),
    (select case when coalesce(entries.item->>'replayUrl', '') ~* '^https?://[^[:space:]]+$' then entries.item->>'replayUrl' end
     from public.creator_storefronts as storefront,
          jsonb_array_elements(coalesce(storefront.published_blocks, '[]'::jsonb)) as entries(item)
     where storefront.id = p_creator_id and entries.item->>'id' = p_block_id
     limit 1);
$$;

revoke all on function public.get_block_private_details(uuid, text) from public, anon, authenticated;

drop function if exists public.create_creator_appointment(text, text, timestamptz, text, text, text);
create function public.create_creator_appointment(
  p_storefront_handle text,
  p_block_id text,
  p_slot_start timestamptz,
  p_customer_name text,
  p_customer_email text,
  p_customer_note text default ''
)
returns table (
  appointment_id uuid,
  manage_token text,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text,
  meeting_url text,
  location text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_row public.appointments;
  v_details record;
begin
  v_row := public.reserve_creator_appointment(
    p_storefront_handle, p_block_id, p_slot_start, p_customer_name, p_customer_email, p_customer_note, false
  );
  select * into v_details from public.get_block_private_details(v_row.creator_id, v_row.block_id);
  return query select v_row.id, v_row.manage_token, v_row.starts_at, v_row.ends_at, v_row.timezone,
    v_details.meeting_url, v_details.location;
end;
$$;

revoke all on function public.create_creator_appointment(text, text, timestamptz, text, text, text) from public;
grant execute on function public.create_creator_appointment(text, text, timestamptz, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Leads and webinar registrations get manage links too
-- ---------------------------------------------------------------------------

alter table public.creator_leads add column if not exists manage_token text not null default public.new_manage_token();
create unique index if not exists creator_leads_manage_token_key on public.creator_leads (manage_token);
alter table public.creator_webinar_registrations add column if not exists manage_token text not null default public.new_manage_token();
create unique index if not exists creator_webinar_registrations_manage_token_key on public.creator_webinar_registrations (manage_token);

drop function if exists public.capture_creator_lead(text, text, text, text, boolean, text);
create function public.capture_creator_lead(
  p_storefront_handle text,
  p_block_id text,
  p_customer_name text,
  p_customer_email text,
  p_marketing_consent boolean default false,
  p_source text default null
)
returns table (lead_id uuid, manage_token text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_block jsonb;
  v_lead public.creator_leads;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_email text := lower(trim(coalesce(p_customer_email, '')));
begin
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(v_email) not between 3 and 254
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or char_length(coalesce(p_block_id, '')) not between 1 and 80 then
    raise exception 'Enter a valid name and email address.';
  end if;

  select storefront.id, storefront.published_blocks
    into v_creator_id, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published = true
    and storefront.published_handle = p_storefront_handle
  limit 1;

  if v_creator_id is null then
    raise exception 'This creator page is not available.';
  end if;

  select item
    into v_block
  from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'download'
    and item->>'access' = 'lead'
    and item->>'active' = 'true'
    and coalesce(item->>'filePath', '') <> '';

  if v_block is null then
    raise exception 'This free resource is not available.';
  end if;

  insert into public.creator_leads (creator_id, block_id, customer_name, customer_email, marketing_consent)
  values (v_creator_id, p_block_id, trim(p_customer_name), v_email, coalesce(p_marketing_consent, false))
  on conflict (creator_id, block_id, customer_email) do nothing
  returning * into v_lead;

  if v_lead.id is not null then
    insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
    values (v_creator_id, 'lead_submit', p_block_id, (now() at time zone 'UTC')::date, 1, v_source)
    on conflict (creator_id, event_type, block_id, event_date, source)
    do update set event_count = public.creator_storefront_analytics.event_count + 1;
  else
    -- Consent given again counts as a fresh opt-in; it is never silently set from true to false here.
    update public.creator_leads as lead
    set customer_name = trim(p_customer_name),
        marketing_consent = lead.marketing_consent or coalesce(p_marketing_consent, false)
    where lead.creator_id = v_creator_id
      and lead.block_id = p_block_id
      and lead.customer_email = v_email
    returning * into v_lead;
  end if;

  return query select v_lead.id, v_lead.manage_token;
end;
$$;

revoke all on function public.capture_creator_lead(text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.capture_creator_lead(text, text, text, text, boolean, text) to service_role;

-- Free webinar registration. Paid webinars register only after payment (see payments migration).
drop function if exists public.register_creator_webinar(text, text, text, text, boolean, text);
create function public.register_creator_webinar(
  p_storefront_handle text,
  p_block_id text,
  p_customer_name text,
  p_customer_email text,
  p_marketing_consent boolean default false,
  p_source text default null
)
returns table (
  registration_id uuid,
  meeting_url text,
  starts_at timestamptz,
  timezone text,
  attendee_count integer,
  capacity integer,
  manage_token text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_block jsonb;
  v_starts_at timestamptz;
  v_timezone text;
  v_capacity integer;
  v_meeting_url text;
  v_registration public.creator_webinar_registrations;
  v_attendee_count integer;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_email text := lower(trim(coalesce(p_customer_email, '')));
begin
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(v_email) not between 3 and 254
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or char_length(coalesce(p_block_id, '')) not between 1 and 80 then
    raise exception 'Enter a valid name and email address.';
  end if;

  select storefront.id, storefront.published_blocks
    into v_creator_id, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published = true
    and storefront.published_handle = p_storefront_handle
  limit 1;

  if v_creator_id is null then
    raise exception 'This creator page is not available.';
  end if;

  select item
    into v_block
  from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'webinar'
    and item->>'active' = 'true';

  if v_block is null then
    raise exception 'This webinar is not available.';
  end if;
  if coalesce(v_block->>'access', 'free') = 'paid' then
    raise exception 'This webinar requires payment.';
  end if;

  v_capacity := public.jsonb_int_between(v_block->'capacity', 1, 500, 0);
  if v_capacity = 0 then
    raise exception 'This webinar has invalid capacity settings.';
  end if;

  v_timezone := v_block->>'timezone';
  if v_timezone is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_timezone) then
    raise exception 'This webinar timezone is invalid.';
  end if;

  begin
    v_starts_at := (v_block->>'startsAt')::timestamptz;
  exception
    when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
      raise exception 'This webinar start time is invalid.';
  end;
  if v_starts_at is null or v_starts_at <= now() then
    raise exception 'Registration for this webinar is closed.';
  end if;

  select details.meeting_url
    into v_meeting_url
  from public.creator_webinar_details as details
  where details.creator_id = v_creator_id
    and details.block_id = p_block_id;

  if v_meeting_url is null then
    raise exception 'The creator has not set a meeting link for this webinar.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_creator_id::text),
    pg_catalog.hashtext(p_block_id)
  );

  select * into v_registration
  from public.creator_webinar_registrations as registration
  where registration.creator_id = v_creator_id
    and registration.block_id = p_block_id
    and registration.customer_email = v_email;

  if v_registration.id is not null then
    update public.creator_webinar_registrations as registration
    set customer_name = trim(p_customer_name),
        marketing_consent = registration.marketing_consent or coalesce(p_marketing_consent, false)
    where registration.id = v_registration.id;
  else
    select count(*)::integer
      into v_attendee_count
    from public.creator_webinar_registrations as registration
    where registration.creator_id = v_creator_id
      and registration.block_id = p_block_id;

    if v_attendee_count >= v_capacity then
      raise exception 'This webinar is full.';
    end if;

    insert into public.creator_webinar_registrations (
      creator_id, block_id, customer_name, customer_email, marketing_consent, starts_at
    )
    values (
      v_creator_id, p_block_id, trim(p_customer_name), v_email, coalesce(p_marketing_consent, false), v_starts_at
    )
    returning * into v_registration;

    insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
    values (v_creator_id, 'webinar_registration', p_block_id, (now() at time zone 'UTC')::date, 1, v_source)
    on conflict (creator_id, event_type, block_id, event_date, source)
    do update set event_count = public.creator_storefront_analytics.event_count + 1;
  end if;

  select count(*)::integer
    into v_attendee_count
  from public.creator_webinar_registrations as registration
  where registration.creator_id = v_creator_id
    and registration.block_id = p_block_id;

  registration_id := v_registration.id;
  meeting_url := v_meeting_url;
  starts_at := v_starts_at;
  timezone := v_timezone;
  attendee_count := v_attendee_count;
  capacity := v_capacity;
  manage_token := v_registration.manage_token;
  return next;
end;
$$;

revoke all on function public.register_creator_webinar(text, text, text, text, boolean, text) from public;
grant execute on function public.register_creator_webinar(text, text, text, text, boolean, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Customer self-service via manage link (DPDP: access, withdraw consent, erase)
-- ---------------------------------------------------------------------------

create or replace function public.resolve_manage_token(p_token text)
returns table (record_type text, record_id uuid, creator_id uuid, customer_email text)
language sql
stable
security definer
set search_path = ''
as $$
  select 'appointment', appointment.id, appointment.creator_id, appointment.customer_email
  from public.appointments as appointment
  where p_token ~ '^[0-9a-f]{64}$' and appointment.manage_token = p_token
  union all
  select 'download', lead.id, lead.creator_id, lead.customer_email
  from public.creator_leads as lead
  where p_token ~ '^[0-9a-f]{64}$' and lead.manage_token = p_token
  union all
  select 'webinar', registration.id, registration.creator_id, registration.customer_email
  from public.creator_webinar_registrations as registration
  where p_token ~ '^[0-9a-f]{64}$' and registration.manage_token = p_token
  limit 1;
$$;

revoke all on function public.resolve_manage_token(text) from public, anon, authenticated;

create or replace function public.get_customer_record(p_token text)
returns table (
  record_type text,
  title text,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text,
  creator_name text,
  creator_handle text,
  customer_name text,
  customer_email text,
  marketing_consent boolean,
  meeting_url text,
  location text,
  replay_url text,
  can_cancel boolean,
  is_paid boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_ref record;
  v_store record;
  v_details record;
  v_appointment public.appointments;
  v_lead public.creator_leads;
  v_registration public.creator_webinar_registrations;
  v_block jsonb;
  v_block_id text;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    return;
  end if;

  select storefront.published_display_name, storefront.display_name, storefront.published_handle,
         storefront.handle, storefront.published_blocks
    into v_store
  from public.creator_storefronts as storefront
  where storefront.id = v_ref.creator_id;

  record_type := v_ref.record_type;
  creator_name := coalesce(v_store.published_display_name, v_store.display_name);
  creator_handle := coalesce(v_store.published_handle, v_store.handle);
  can_cancel := false;
  is_paid := false;

  if v_ref.record_type = 'appointment' then
    select * into v_appointment from public.appointments as a where a.id = v_ref.record_id;
    v_block_id := v_appointment.block_id;
    title := v_appointment.title;
    status := v_appointment.status;
    starts_at := v_appointment.starts_at;
    ends_at := v_appointment.ends_at;
    timezone := v_appointment.timezone;
    customer_name := v_appointment.customer_name;
    customer_email := v_appointment.customer_email;
    is_paid := v_appointment.is_paid;
    can_cancel := v_appointment.status = 'confirmed' and v_appointment.starts_at > now() and not v_appointment.is_paid;
  elsif v_ref.record_type = 'download' then
    select * into v_lead from public.creator_leads as l where l.id = v_ref.record_id;
    v_block_id := v_lead.block_id;
    status := 'signed_up';
    customer_name := v_lead.customer_name;
    customer_email := v_lead.customer_email;
    marketing_consent := v_lead.marketing_consent;
  else
    select * into v_registration from public.creator_webinar_registrations as r where r.id = v_ref.record_id;
    v_block_id := v_registration.block_id;
    starts_at := v_registration.starts_at;
    status := case when v_registration.starts_at > now() then 'registered' else 'ended' end;
    customer_name := v_registration.customer_name;
    customer_email := v_registration.customer_email;
    marketing_consent := v_registration.marketing_consent;
  end if;

  select entries.item into v_block
  from jsonb_array_elements(coalesce(v_store.published_blocks, '[]'::jsonb)) as entries(item)
  where entries.item->>'id' = v_block_id
  limit 1;

  select * into v_details from public.get_block_private_details(v_ref.creator_id, v_block_id);
  location := v_details.location;
  replay_url := v_details.replay_url;

  if v_ref.record_type = 'appointment' then
    meeting_url := case when status = 'confirmed' then v_details.meeting_url end;
  elsif v_ref.record_type = 'download' then
    title := coalesce(nullif(trim(v_block->>'title'), ''), 'Free download');
  else
    title := coalesce(nullif(trim(v_block->>'title'), ''), 'Webinar');
    timezone := v_block->>'timezone';
    meeting_url := case when starts_at > now() - interval '6 hours' then v_details.meeting_url end;
  end if;

  return next;
end;
$$;

revoke all on function public.get_customer_record(text) from public;
grant execute on function public.get_customer_record(text) to anon, authenticated;

create or replace function public.cancel_customer_appointment(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.appointments as appointment
  set status = 'cancelled',
      cancelled_by = 'customer'
  where p_token ~ '^[0-9a-f]{64}$'
    and appointment.manage_token = p_token
    and appointment.status = 'confirmed'
    and appointment.starts_at > now()
    and not appointment.is_paid;
  if not found then
    raise exception 'This booking can no longer be cancelled online. Contact the creator.';
  end if;
end;
$$;

revoke all on function public.cancel_customer_appointment(text) from public;
grant execute on function public.cancel_customer_appointment(text) to anon, authenticated;

create or replace function public.withdraw_customer_consent(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref record;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    raise exception 'This link is no longer valid.';
  end if;
  update public.creator_leads set marketing_consent = false
  where creator_id = v_ref.creator_id and customer_email = lower(v_ref.customer_email);
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = v_ref.creator_id and customer_email = lower(v_ref.customer_email);
end;
$$;

revoke all on function public.withdraw_customer_consent(text) from public;
grant execute on function public.withdraw_customer_consent(text) to anon, authenticated;

-- Deletes everything this creator holds about the person. Paid order records are kept
-- (and anonymised) by the payments migration's version of this function.
create or replace function public.erase_contact_for_creator(p_creator_id uuid, p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_total integer := 0;
  v_count integer;
begin
  delete from public.appointments where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_leads where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_webinar_registrations where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_contact_profiles where creator_id = p_creator_id and email = v_email;
  return v_total;
end;
$$;

create or replace function public.erase_customer_data(p_token text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref record;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    raise exception 'This link is no longer valid.';
  end if;
  return public.erase_contact_for_creator(v_ref.creator_id, v_ref.customer_email);
end;
$$;

revoke all on function public.erase_customer_data(text) from public;
grant execute on function public.erase_customer_data(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Unified contacts for creators
-- ---------------------------------------------------------------------------

create table if not exists public.creator_contact_profiles (
  creator_id uuid not null references auth.users (id) on delete cascade,
  email text not null check (char_length(email) between 3 and 254 and email = lower(email)),
  tags text[] not null default '{}' check (cardinality(tags) <= 10),
  note text not null default '' check (char_length(note) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (creator_id, email)
);

alter table public.creator_contact_profiles enable row level security;
drop policy if exists "Creators manage their contact profiles" on public.creator_contact_profiles;
create policy "Creators manage their contact profiles"
  on public.creator_contact_profiles for all
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);
revoke all on table public.creator_contact_profiles from public, anon, authenticated;
grant select, insert, update, delete on table public.creator_contact_profiles to authenticated;

-- erase_contact_for_creator references this table, so grant after it exists.
revoke all on function public.erase_contact_for_creator(uuid, text) from public, anon, authenticated;

create or replace function public.get_creator_contacts()
returns table (
  email text,
  name text,
  sources text[],
  booking_count bigint,
  upcoming_count bigint,
  download_count bigint,
  webinar_count bigint,
  marketing_consent boolean,
  first_seen timestamptz,
  last_seen timestamptz,
  tags text[],
  note text
)
language sql
stable
security invoker
set search_path = ''
as $$
  with contacts as (
    select lower(appointment.customer_email) as email, appointment.customer_name as name, 'booking' as source,
           appointment.created_at, (appointment.status = 'confirmed' and appointment.starts_at >= now()) as upcoming,
           null::boolean as consent
    from public.appointments as appointment
    where appointment.creator_id = auth.uid() and appointment.status in ('confirmed', 'cancelled')
    union all
    select lower(lead.customer_email), lead.customer_name, 'download', lead.created_at, false, lead.marketing_consent
    from public.creator_leads as lead
    where lead.creator_id = auth.uid()
    union all
    select lower(registration.customer_email), registration.customer_name, 'webinar', registration.created_at, false,
           registration.marketing_consent
    from public.creator_webinar_registrations as registration
    where registration.creator_id = auth.uid()
  )
  select
    contacts.email,
    (array_agg(contacts.name order by contacts.created_at desc))[1],
    array_agg(distinct contacts.source),
    count(*) filter (where contacts.source = 'booking'),
    count(*) filter (where contacts.upcoming),
    count(*) filter (where contacts.source = 'download'),
    count(*) filter (where contacts.source = 'webinar'),
    coalesce(bool_or(contacts.consent), false),
    min(contacts.created_at),
    max(contacts.created_at),
    coalesce(profile.tags, '{}'),
    coalesce(profile.note, '')
  from contacts
  left join public.creator_contact_profiles as profile
    on profile.creator_id = auth.uid() and profile.email = contacts.email
  group by contacts.email, profile.tags, profile.note
  order by max(contacts.created_at) desc;
$$;

revoke all on function public.get_creator_contacts() from public, anon;
grant execute on function public.get_creator_contacts() to authenticated;

create or replace function public.delete_creator_contact(p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage contacts.' using errcode = '42501';
  end if;
  return public.erase_contact_for_creator(auth.uid(), p_email);
end;
$$;

revoke all on function public.delete_creator_contact(text) from public, anon;
grant execute on function public.delete_creator_contact(text) to authenticated;

create or replace function public.withdraw_creator_contact_consent(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage contacts.' using errcode = '42501';
  end if;
  update public.creator_leads set marketing_consent = false
  where creator_id = auth.uid() and customer_email = lower(trim(p_email));
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = auth.uid() and customer_email = lower(trim(p_email));
end;
$$;

revoke all on function public.withdraw_creator_contact_consent(text) from public, anon;
grant execute on function public.withdraw_creator_contact_consent(text) to authenticated;

-- Customer summary ignores payment holds and expired holds.
create or replace function public.get_creator_customer_summary()
returns table (
  customer_email text,
  customer_name text,
  appointment_count bigint,
  upcoming_count bigint,
  last_appointment timestamptz,
  last_booked_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    lower(appointment.customer_email),
    (array_agg(appointment.customer_name order by appointment.created_at desc))[1],
    count(*),
    count(*) filter (where appointment.status = 'confirmed' and appointment.starts_at >= now()),
    max(appointment.starts_at),
    max(appointment.created_at)
  from public.appointments as appointment
  where appointment.creator_id = auth.uid()
    and appointment.status in ('confirmed', 'cancelled')
  group by lower(appointment.customer_email)
  order by max(appointment.created_at) desc;
$$;

create or replace function public.get_creator_booking_counts_by_block(p_days integer default 30)
returns table (block_id text, booking_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select appointment.block_id, count(*)
  from public.appointments as appointment
  where appointment.creator_id = auth.uid()
    and appointment.status = 'confirmed'
    and appointment.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)))
  group by appointment.block_id;
$$;

revoke all on function public.get_creator_booking_counts_by_block(integer) from public, anon;
grant execute on function public.get_creator_booking_counts_by_block(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Publish: booking meeting links, webinar schedule sync
-- ---------------------------------------------------------------------------

create or replace function public.publish_creator_storefront()
returns public.creator_storefronts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid := auth.uid();
  v_storefront public.creator_storefronts;
  v_item jsonb;
  v_starts_at timestamptz;
begin
  if v_creator_id is null then
    raise exception 'Sign in to publish your page.' using errcode = '42501';
  end if;

  select * into v_storefront
  from public.creator_storefronts as storefront
  where storefront.id = v_creator_id
  for update;

  if not found then
    raise exception 'Create your storefront before publishing.';
  end if;

  if jsonb_array_length(v_storefront.blocks) > 100 then
    raise exception 'Your page can have at most 100 blocks.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_storefront.blocks) as entries(item)
    where jsonb_typeof(entries.item) <> 'object'
       or char_length(coalesce(entries.item->>'id', '')) not between 1 and 80
  ) then
    raise exception 'Your page has an invalid block. Remove it and try again.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_storefront.blocks) as entries(item)
    where entries.item->>'type' = 'webinar'
      and entries.item->>'active' = 'true'
      and coalesce(trim(entries.item->>'meetingUrl'), '') !~* '^https?://[^[:space:]]+$'
  ) then
    raise exception 'Each visible webinar needs a valid meeting link.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_storefront.blocks) as entries(item)
    where entries.item->>'type' = 'booking'
      and coalesce(trim(entries.item->>'meetingUrl'), '') <> ''
      and trim(entries.item->>'meetingUrl') !~* '^https?://[^[:space:]]+$'
  ) then
    raise exception 'Use a full https:// meeting link for your booking, or leave it empty.';
  end if;

  -- Private meeting links (webinars and bookings) change only when the page is published.
  insert into public.creator_webinar_details (creator_id, block_id, meeting_url, updated_at)
  select distinct on (entries.item->>'id')
    v_creator_id, entries.item->>'id', trim(entries.item->>'meetingUrl'), now()
  from jsonb_array_elements(v_storefront.blocks) as entries(item)
  where entries.item->>'type' in ('webinar', 'booking')
    and entries.item->>'active' = 'true'
    and coalesce(trim(entries.item->>'meetingUrl'), '') <> ''
  on conflict (creator_id, block_id)
  do update set meeting_url = excluded.meeting_url,
                updated_at = excluded.updated_at
  where public.creator_webinar_details.meeting_url is distinct from excluded.meeting_url;

  delete from public.creator_webinar_details as details
  where details.creator_id = v_creator_id
    and not exists (
      select 1
      from jsonb_array_elements(v_storefront.blocks) as entries(item)
      where entries.item->>'type' in ('webinar', 'booking')
        and entries.item->>'active' = 'true'
        and entries.item->>'id' = details.block_id
        and coalesce(trim(entries.item->>'meetingUrl'), '') <> ''
    );

  -- Keep registrations in step with a rescheduled webinar.
  for v_item in
    select entries.item
    from jsonb_array_elements(v_storefront.blocks) as entries(item)
    where entries.item->>'type' = 'webinar'
  loop
    begin
      v_starts_at := (v_item->>'startsAt')::timestamptz;
    exception
      when others then v_starts_at := null;
    end;
    if v_starts_at is not null then
      update public.creator_webinar_registrations as registration
      set starts_at = v_starts_at
      where registration.creator_id = v_creator_id
        and registration.block_id = v_item->>'id'
        and registration.starts_at is distinct from v_starts_at;
    end if;
  end loop;

  update public.creator_storefronts as storefront
  set published = true,
      published_handle = storefront.handle,
      published_display_name = storefront.display_name,
      published_bio = storefront.bio,
      published_theme = storefront.theme,
      published_blocks = (
        select coalesce(jsonb_agg(entries.item - 'meetingUrl' order by entries.ord), '[]'::jsonb)
        from jsonb_array_elements(storefront.blocks) with ordinality as entries(item, ord)
      ),
      published_social_links = storefront.social_links,
      published_design = storefront.design,
      published_at = now()
  where storefront.id = v_creator_id
  returning storefront.* into v_storefront;

  return v_storefront;
end;
$$;

revoke all on function public.publish_creator_storefront() from public, anon;
grant execute on function public.publish_creator_storefront() to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Landing pages: first-publish timestamp, address frozen once published
-- ---------------------------------------------------------------------------

create or replace function public.guard_creator_landing_page()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.published_at is not null and new.slug is distinct from old.slug then
      raise exception 'This page has been published, so its address is fixed and existing links keep working. Create a new page for a new address.'
        using errcode = '23514';
    end if;
    new.published_at := coalesce(old.published_at, case when new.published then now() end);
  else
    new.published_at := case when new.published then now() end;
  end if;
  return new;
end;
$$;

drop trigger if exists creator_landing_pages_guard on public.creator_landing_pages;
create trigger creator_landing_pages_guard
  before insert or update on public.creator_landing_pages
  for each row execute function public.guard_creator_landing_page();
