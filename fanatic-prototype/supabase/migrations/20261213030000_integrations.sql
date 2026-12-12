-- Integrations: Google Calendar (busy sync + booking events with Google Meet), Instagram AutoDM,
-- and the AI design assistant's daily quota.
--
-- Everything here is inert until the Edge Functions get their secrets and a creator connects an
-- account: with no Google connection and no rows in creator_busy_blocks, booking behaves exactly
-- as before (proved in supabase/tests/80_integrations.sh against a copy of the previous function).
--
-- Tokens: OAuth tokens live in creator_integration_tokens, AES-256-GCM encrypted by the Edge
-- Functions (INTEGRATIONS_ENCRYPTION_KEY). That table has no client grants and no RLS policies:
-- anon and authenticated can never read it, even their own row.
--
-- Blast radius:
--   * Replaces get_available_appointment_slots (same signature and return type; adds a busy-block
--     filter that is skipped entirely while the creator has no busy blocks). reserve_creator_appointment
--     validates every free booking and paid hold through it, so both booking paths respect busy time.
--   * New BEFORE INSERT trigger on appointments: rejects a confirmed/held appointment that overlaps a
--     synced busy block (backstop for any insert path). No busy blocks: no-op.
--   * New AFTER trigger on appointments: queues Google Calendar jobs only when the creator has a
--     connected Google account. Otherwise no-op.
--   * Adds nullable appointments.google_event_id and appointments.google_meet_url.
--   * get_customer_record is replaced only if its body is still the 20261212030000_payments.sql
--     version (md5 guard), to also show a generated Google Meet link. If another migration changed
--     it, it is left alone and a NOTICE is raised.
--
-- Rollback (in this order; safe while the integration functions are undeployed):
--   drop trigger appointments_guard_busy_time, appointments_calendar_jobs on public.appointments;
--   drop the functions created below (including the 3-argument creator_time_is_busy helpers);
--   drop table instagram_comment_events, instagram_autodm_rules, integration_jobs,
--     creator_busy_blocks, integration_oauth_states, creator_integration_tokens,
--     creator_integrations, ai_design_usage;
--   re-run section 3 of 20261212020000_feature_gaps.sql (get_available_appointment_slots) and
--   section 6 of 20261212030000_payments.sql (get_customer_record);
--   alter table public.appointments drop column google_event_id, drop column google_meet_url.
-- Re-runnable: every statement is idempotent.

-- ---------------------------------------------------------------------------
-- 1. Connections and encrypted tokens
-- ---------------------------------------------------------------------------

create table if not exists public.creator_integrations (
  creator_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('google', 'instagram')),
  status text not null default 'connected' check (status in ('connected', 'needs_reconnect')),
  account_label text check (account_label is null or char_length(account_label) <= 200),
  external_account_id text check (external_account_id is null or external_account_id ~ '^[A-Za-z0-9_.-]{1,100}$'),
  external_user_id text check (external_user_id is null or external_user_id ~ '^[A-Za-z0-9_.-]{1,100}$'),
  scopes text not null default '' check (char_length(scopes) <= 1000),
  last_synced_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 200),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (creator_id, provider)
);

-- One Fanatic page per Instagram account, so webhook events route to exactly one creator.
create unique index if not exists creator_integrations_instagram_account_key
  on public.creator_integrations (external_account_id)
  where provider = 'instagram';
create index if not exists creator_integrations_google_sync_idx
  on public.creator_integrations (last_synced_at nulls first)
  where provider = 'google' and status = 'connected';

alter table public.creator_integrations enable row level security;
drop policy if exists "Creators read their integrations" on public.creator_integrations;
create policy "Creators read their integrations"
  on public.creator_integrations for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_integrations from public, anon, authenticated;
grant select on table public.creator_integrations to authenticated;
grant all on table public.creator_integrations to service_role;

drop trigger if exists creator_integrations_touch_updated_at on public.creator_integrations;
create trigger creator_integrations_touch_updated_at before update on public.creator_integrations
  for each row execute function public.touch_updated_at();

create table if not exists public.creator_integration_tokens (
  creator_id uuid not null,
  provider text not null,
  -- "v1.<iv>.<ciphertext>" (base64url); the format check also stops plaintext tokens being stored by mistake.
  access_token_enc text check (access_token_enc is null or (char_length(access_token_enc) <= 8192 and access_token_enc ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22,}$')),
  refresh_token_enc text check (refresh_token_enc is null or (char_length(refresh_token_enc) <= 8192 and refresh_token_enc ~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22,}$')),
  access_expires_at timestamptz,
  refreshed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (creator_id, provider),
  foreign key (creator_id, provider) references public.creator_integrations (creator_id, provider) on delete cascade
);

alter table public.creator_integration_tokens enable row level security;
-- No policies on purpose: only service_role (which bypasses RLS) can read or write tokens.
revoke all on table public.creator_integration_tokens from public, anon, authenticated;
grant all on table public.creator_integration_tokens to service_role;

drop trigger if exists creator_integration_tokens_touch_updated_at on public.creator_integration_tokens;
create trigger creator_integration_tokens_touch_updated_at before update on public.creator_integration_tokens
  for each row execute function public.touch_updated_at();

-- OAuth state: single use, 10-minute TTL, holds the PKCE verifier server-side.
create table if not exists public.integration_oauth_states (
  state text primary key check (state ~ '^[0-9a-f]{64}$'),
  creator_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('google', 'instagram')),
  code_verifier text check (code_verifier is null or code_verifier ~ '^[A-Za-z0-9._~-]{43,128}$'),
  expires_at timestamptz not null default now() + interval '10 minutes',
  created_at timestamptz not null default now()
);
create index if not exists integration_oauth_states_creator_idx on public.integration_oauth_states (creator_id, provider);
alter table public.integration_oauth_states enable row level security;
revoke all on table public.integration_oauth_states from public, anon, authenticated;
grant all on table public.integration_oauth_states to service_role;

create or replace function public.create_integration_oauth_state(p_creator_id uuid, p_provider text, p_code_verifier text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state text := public.new_manage_token();
begin
  if p_creator_id is null or p_provider not in ('google', 'instagram') then
    raise exception 'Invalid connection request.' using errcode = '22023';
  end if;
  delete from public.integration_oauth_states where expires_at <= now();
  if (select count(*) from public.integration_oauth_states
      where creator_id = p_creator_id and provider = p_provider) >= 5 then
    raise exception 'Too many connection attempts. Wait a few minutes and try again.';
  end if;
  insert into public.integration_oauth_states (state, creator_id, provider, code_verifier)
  values (v_state, p_creator_id, p_provider, p_code_verifier);
  return v_state;
end;
$$;

revoke all on function public.create_integration_oauth_state(uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_integration_oauth_state(uuid, text, text) to service_role;

create or replace function public.consume_integration_oauth_state(p_state text, p_provider text)
returns table (creator_id uuid, code_verifier text)
language sql
security definer
set search_path = ''
as $$
  delete from public.integration_oauth_states as oauth_state
  where oauth_state.state = p_state
    and p_state ~ '^[0-9a-f]{64}$'
    and oauth_state.provider = p_provider
    and oauth_state.expires_at > now()
  returning oauth_state.creator_id, oauth_state.code_verifier;
$$;

revoke all on function public.consume_integration_oauth_state(text, text) from public, anon, authenticated;
grant execute on function public.consume_integration_oauth_state(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Google Calendar busy time
-- ---------------------------------------------------------------------------

create table if not exists public.creator_busy_blocks (
  id bigint generated always as identity primary key,
  creator_id uuid not null references auth.users (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  source text not null default 'google' check (source in ('google')),
  synced_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (ends_at - starts_at <= interval '62 days')
);
create index if not exists creator_busy_blocks_creator_time_idx
  on public.creator_busy_blocks (creator_id, starts_at, ends_at);

alter table public.creator_busy_blocks enable row level security;
drop policy if exists "Creators read their busy time" on public.creator_busy_blocks;
create policy "Creators read their busy time"
  on public.creator_busy_blocks for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_busy_blocks from public, anon, authenticated;
grant select on table public.creator_busy_blocks to authenticated;
grant all on table public.creator_busy_blocks to service_role;

-- Shared busy check (exposed to other security definer code, not to clients). Times only: no titles.
create or replace function public.creator_time_is_busy(
  p_creator_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_buffer_minutes integer default 0
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.creator_busy_blocks as busy
    where busy.creator_id = p_creator_id
      and busy.starts_at < p_ends_at + make_interval(mins => greatest(coalesce(p_buffer_minutes, 0), 0))
      and busy.ends_at + make_interval(mins => greatest(coalesce(p_buffer_minutes, 0), 0)) > p_starts_at
  );
$$;

revoke all on function public.creator_time_is_busy(uuid, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.creator_time_is_busy(uuid, timestamptz, timestamptz, integer) to service_role;

-- Replaces the creator's busy blocks inside [p_from, p_to) with a fresh free/busy read.
-- p_blocks: [{ "start": timestamptz, "end": timestamptz }], already merged by the caller.
create or replace function public.replace_creator_busy_blocks(
  p_creator_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_blocks jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_creator_id is null or p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '62 days' then
    raise exception 'Invalid busy window.' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_blocks), '') <> 'array' or jsonb_array_length(p_blocks) > 2000 then
    raise exception 'Invalid busy blocks.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('busy:' || p_creator_id::text));

  delete from public.creator_busy_blocks as busy
  where busy.creator_id = p_creator_id
    and ((busy.starts_at < p_to and busy.ends_at > p_from) or busy.ends_at < now() - interval '1 day');

  insert into public.creator_busy_blocks (creator_id, starts_at, ends_at, source)
  select p_creator_id, greatest(parsed.starts_at, p_from), least(parsed.ends_at, p_to), 'google'
  from (
    select (item->>'start')::timestamptz as starts_at, (item->>'end')::timestamptz as ends_at
    from jsonb_array_elements(p_blocks) as entries(item)
    where jsonb_typeof(item) = 'object'
      and coalesce(item->>'start', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
      and coalesce(item->>'end', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'
  ) as parsed
  where parsed.ends_at > parsed.starts_at
    and parsed.starts_at < p_to
    and parsed.ends_at > p_from;
  get diagnostics v_count = row_count;

  update public.creator_integrations
  set last_synced_at = now(), last_error = null
  where creator_id = p_creator_id and provider = 'google';
  return v_count;
end;
$$;

revoke all on function public.replace_creator_busy_blocks(uuid, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.replace_creator_busy_blocks(uuid, timestamptz, timestamptz, jsonb) to service_role;

-- Slot generator (from 20261212020000_feature_gaps.sql) plus one rule: slots that overlap a synced
-- busy block (with the booking's buffer) are hidden. Skipped entirely while the creator has none.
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
  v_has_busy boolean;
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
  v_has_busy := exists (
    select 1 from public.creator_busy_blocks as busy
    where busy.creator_id = v_creator_id and busy.ends_at > now() - interval '1 day'
  );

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
         )
         and (not v_has_busy or not exists (
           select 1
           from public.creator_busy_blocks as busy
           where busy.creator_id = v_creator_id
             and busy.starts_at < v_slot_end + make_interval(mins => v_buffer)
             and busy.ends_at + make_interval(mins => v_buffer) > v_slot_start
         )) then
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

-- Backstop for any insert path (free booking, paid hold, future checkout functions).
create or replace function public.guard_appointment_busy_time()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('confirmed', 'pending_payment')
     and public.creator_time_is_busy(new.creator_id, new.starts_at, new.ends_at, 0) then
    raise exception 'That appointment time is no longer available.';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_appointment_busy_time() from public, anon, authenticated;

drop trigger if exists appointments_guard_busy_time on public.appointments;
create trigger appointments_guard_busy_time
  before insert on public.appointments
  for each row execute function public.guard_appointment_busy_time();

-- ---------------------------------------------------------------------------
-- 3. Background jobs (processed by the integrations-cron Edge Function; never HTTP from SQL)
-- ---------------------------------------------------------------------------

create table if not exists public.integration_jobs (
  id uuid primary key default gen_random_uuid(),
  -- No FK to auth.users: jobs are queued from appointment triggers that can fire during an
  -- account-deletion cascade. Jobs for deleted creators are skipped and purged after 30 days.
  creator_id uuid not null,
  kind text not null check (kind in ('gcal_create_event', 'gcal_delete_event', 'ig_private_reply')),
  appointment_id uuid references public.appointments (id) on delete set null,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 4096),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists integration_jobs_dedupe_key on public.integration_jobs (dedupe_key);
create index if not exists integration_jobs_due_idx on public.integration_jobs (run_after) where status in ('pending', 'running');
create index if not exists integration_jobs_creator_kind_idx on public.integration_jobs (creator_id, kind, finished_at);

alter table public.integration_jobs enable row level security;
revoke all on table public.integration_jobs from public, anon, authenticated;
grant all on table public.integration_jobs to service_role;

drop trigger if exists integration_jobs_touch_updated_at on public.integration_jobs;
create trigger integration_jobs_touch_updated_at before update on public.integration_jobs
  for each row execute function public.touch_updated_at();

alter table public.appointments add column if not exists google_event_id text
  check (google_event_id is null or (char_length(google_event_id) between 5 and 1024 and google_event_id ~ '^[A-Za-z0-9_-]+$'));
alter table public.appointments add column if not exists google_meet_url text
  check (google_meet_url is null or google_meet_url ~ '^https://meet[.]google[.]com/[a-z0-9-]{3,64}$');

create or replace function public.enqueue_appointment_calendar_job()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Erasure or account deletion: remove the event (no email to the attendee).
    update public.integration_jobs
    set status = 'skipped', finished_at = now(), last_error = 'appointment_deleted'
    where dedupe_key = 'gcal:create:' || old.id::text and status = 'pending';
    if old.google_event_id is not null then
      insert into public.integration_jobs (creator_id, kind, payload, dedupe_key)
      values (old.creator_id, 'gcal_delete_event',
              jsonb_build_object('event_id', old.google_event_id, 'notify', false),
              'gcal:delete:' || old.id::text)
      on conflict (dedupe_key) do nothing;
    end if;
    return old;
  end if;

  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    if exists (
      select 1 from public.creator_integrations as integration
      where integration.creator_id = new.creator_id
        and integration.provider = 'google'
        and integration.status = 'connected'
    ) then
      insert into public.integration_jobs (creator_id, kind, appointment_id, dedupe_key)
      values (new.creator_id, 'gcal_create_event', new.id, 'gcal:create:' || new.id::text)
      on conflict (dedupe_key) do nothing;
    end if;
  elsif tg_op = 'UPDATE' and new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.integration_jobs
    set status = 'skipped', finished_at = now(), last_error = 'appointment_cancelled'
    where dedupe_key = 'gcal:create:' || new.id::text and status = 'pending';
    if new.google_event_id is not null or exists (
      select 1 from public.integration_jobs as job
      where job.dedupe_key = 'gcal:create:' || new.id::text and job.status = 'running'
    ) then
      insert into public.integration_jobs (creator_id, kind, appointment_id, payload, dedupe_key)
      values (new.creator_id, 'gcal_delete_event', new.id, jsonb_build_object('notify', true), 'gcal:delete:' || new.id::text)
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enqueue_appointment_calendar_job() from public, anon, authenticated;

drop trigger if exists appointments_calendar_jobs on public.appointments;
create trigger appointments_calendar_jobs
  after insert or update of status or delete on public.appointments
  for each row execute function public.enqueue_appointment_calendar_job();

-- Claims due jobs (pending, or running with an expired lock). Instagram replies are held back per
-- creator once p_ig_hourly_cap replies went out in the last hour (Meta's automated-DM limits).
create or replace function public.claim_integration_jobs(p_limit integer default 20, p_ig_hourly_cap integer default 180)
returns setof public.integration_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_cap integer := least(greatest(coalesce(p_ig_hourly_cap, 180), 0), 1000);
begin
  return query
  with locked as (
    select job.id, job.creator_id, job.kind, job.run_after
    from public.integration_jobs as job
    where (job.status = 'pending' and job.run_after <= now())
       or (job.status = 'running' and job.locked_until < now())
    order by job.run_after
    limit v_limit * 3
    for update skip locked
  ),
  ranked as (
    select locked.id, locked.creator_id, locked.kind, locked.run_after,
           row_number() over (partition by locked.creator_id, locked.kind order by locked.run_after) as position
    from locked
  ),
  allowed as (
    select ranked.id
    from ranked
    where ranked.kind <> 'ig_private_reply'
       or ranked.position <= v_cap - (
         select count(*)
         from public.integration_jobs as recent
         where recent.creator_id = ranked.creator_id
           and recent.kind = 'ig_private_reply'
           and ((recent.status = 'done' and recent.finished_at > now() - interval '1 hour')
                or (recent.status = 'running' and recent.locked_until >= now()))
       )
    order by ranked.run_after
    limit v_limit
  )
  update public.integration_jobs as job
  set status = 'running', attempts = job.attempts + 1, locked_until = now() + interval '5 minutes'
  from allowed
  where job.id = allowed.id
  returning job.*;
end;
$$;

revoke all on function public.claim_integration_jobs(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_integration_jobs(integer, integer) to service_role;

-- Idempotent: only a running job can finish. 'retry' backs off exponentially and gives up after 6 attempts.
create or replace function public.finish_integration_job(
  p_job_id uuid,
  p_result text,
  p_error text default null,
  p_retry_seconds integer default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.integration_jobs;
  v_result text := p_result;
  v_error text := left(nullif(regexp_replace(coalesce(p_error, ''), '[^A-Za-z0-9 _.:/-]', '', 'g'), ''), 200);
begin
  if p_result is null or p_result not in ('done', 'retry', 'failed', 'skipped') then
    raise exception 'Invalid job result.' using errcode = '22023';
  end if;
  select * into v_job from public.integration_jobs where id = p_job_id for update;
  if v_job.id is null then
    return 'missing';
  end if;
  if v_job.status <> 'running' then
    return v_job.status;
  end if;
  if v_result = 'retry' and v_job.attempts >= 6 then
    v_result := 'failed';
  end if;

  update public.integration_jobs
  set status = case when v_result = 'retry' then 'pending' else v_result end,
      run_after = case when v_result = 'retry'
                       then now() + make_interval(secs => least(greatest(coalesce(p_retry_seconds, (30 * power(2, v_job.attempts))::integer), 5), 21600))
                       else run_after end,
      locked_until = null,
      last_error = v_error,
      finished_at = case when v_result = 'retry' then null else now() end
  where id = p_job_id;

  if v_job.kind = 'ig_private_reply' and v_result <> 'retry' and v_job.payload->>'event_id' ~ '^[0-9a-f-]{36}$' then
    update public.instagram_comment_events
    set outcome = case
          when v_result = 'done' then 'sent'
          when v_result = 'failed' then 'failed'
          when v_error = 'expired' then 'expired'
          else 'skipped' end,
        error_code = case when v_result = 'done' then null else left(v_error, 80) end
    where id = (v_job.payload->>'event_id')::uuid;
  end if;
  return v_result;
end;
$$;

revoke all on function public.finish_integration_job(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.finish_integration_job(uuid, text, text, integer) to service_role;

-- Everything the cron needs to create or delete one booking's calendar event.
create or replace function public.get_calendar_job_context(p_appointment_id uuid)
returns table (
  creator_id uuid,
  status text,
  title text,
  customer_name text,
  customer_email text,
  customer_note text,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text,
  google_event_id text,
  google_meet_url text,
  location text,
  meeting_url text,
  creator_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select appointment.creator_id, appointment.status, appointment.title, appointment.customer_name,
         appointment.customer_email, appointment.customer_note, appointment.starts_at, appointment.ends_at,
         appointment.timezone, appointment.google_event_id, appointment.google_meet_url,
         details.location, details.meeting_url,
         coalesce(storefront.published_display_name, storefront.display_name)
  from public.appointments as appointment
  left join lateral public.get_block_private_details(appointment.creator_id, appointment.block_id) as details on true
  left join public.creator_storefronts as storefront on storefront.id = appointment.creator_id
  where appointment.id = p_appointment_id;
$$;

revoke all on function public.get_calendar_job_context(uuid) from public, anon, authenticated;
grant execute on function public.get_calendar_job_context(uuid) to service_role;

-- Stores (or with p_clear, removes) the Google event id and Meet link; returns the booking status
-- so the caller can delete an event created for a booking that was cancelled meanwhile.
create or replace function public.set_appointment_google_event(
  p_appointment_id uuid,
  p_event_id text,
  p_meet_url text,
  p_clear boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if not coalesce(p_clear, false) then
    if p_event_id is null or char_length(p_event_id) not between 5 and 1024 or p_event_id !~ '^[A-Za-z0-9_-]+$' then
      raise exception 'Invalid calendar event id.' using errcode = '22023';
    end if;
    if p_meet_url is not null and p_meet_url !~ '^https://meet[.]google[.]com/[a-z0-9-]{3,64}$' then
      raise exception 'Invalid Google Meet link.' using errcode = '22023';
    end if;
  end if;
  update public.appointments
  set google_event_id = case when coalesce(p_clear, false) then null else p_event_id end,
      google_meet_url = case when coalesce(p_clear, false) then null else coalesce(p_meet_url, google_meet_url) end
  where id = p_appointment_id
  returning status into v_status;
  return v_status;
end;
$$;

revoke all on function public.set_appointment_google_event(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.set_appointment_google_event(uuid, text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Instagram AutoDM
-- ---------------------------------------------------------------------------

-- Each item: 1..p_max_len characters, trimmed, no control characters, optionally lowercase.
create or replace function public.autodm_texts_valid(p_items text[], p_max_len integer, p_lowercase boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(bool_and(
    item is not null
    and char_length(item) between 1 and p_max_len
    and btrim(item) = item
    and item !~ '[[:cntrl:]]'
    and (not p_lowercase or item = lower(item))
  ), true)
  from unnest(p_items) as items(item);
$$;

create table if not exists public.instagram_autodm_rules (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  name text not null default '' check (char_length(name) <= 60 and name !~ '[[:cntrl:]]'),
  keywords text[] not null check (cardinality(keywords) between 1 and 10 and public.autodm_texts_valid(keywords, 30, true)),
  -- null = any post or reel
  media_id text check (media_id is null or media_id ~ '^[A-Za-z0-9_]{1,64}$'),
  media_label text check (media_label is null or (char_length(media_label) <= 120 and media_label !~ '[[:cntrl:]]')),
  dm_text text not null check (char_length(dm_text) between 1 and 900 and translate(dm_text, E'\n', '') !~ '[[:cntrl:]]'),
  -- Links only ever point at this creator's own Fanatic pages.
  link_kind text not null default 'page' check (link_kind in ('none', 'page', 'landing')),
  link_slug text check (link_slug is null or link_slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  public_replies text[] not null default '{}' check (cardinality(public_replies) <= 5 and public.autodm_texts_valid(public_replies, 150, false)),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (link_kind <> 'landing' or link_slug is not null)
);
create index if not exists instagram_autodm_rules_creator_idx on public.instagram_autodm_rules (creator_id, created_at);

alter table public.instagram_autodm_rules enable row level security;
drop policy if exists "Creators read their AutoDM rules" on public.instagram_autodm_rules;
create policy "Creators read their AutoDM rules"
  on public.instagram_autodm_rules for select to authenticated using (auth.uid() = creator_id);
drop policy if exists "Creators add AutoDM rules" on public.instagram_autodm_rules;
create policy "Creators add AutoDM rules"
  on public.instagram_autodm_rules for insert to authenticated with check (auth.uid() = creator_id);
drop policy if exists "Creators edit their AutoDM rules" on public.instagram_autodm_rules;
create policy "Creators edit their AutoDM rules"
  on public.instagram_autodm_rules for update to authenticated using (auth.uid() = creator_id) with check (auth.uid() = creator_id);
drop policy if exists "Creators delete their AutoDM rules" on public.instagram_autodm_rules;
create policy "Creators delete their AutoDM rules"
  on public.instagram_autodm_rules for delete to authenticated using (auth.uid() = creator_id);

revoke all on table public.instagram_autodm_rules from public, anon, authenticated;
grant select, delete on table public.instagram_autodm_rules to authenticated;
grant insert (creator_id, name, keywords, media_id, media_label, dm_text, link_kind, link_slug, public_replies, enabled)
  on table public.instagram_autodm_rules to authenticated;
grant update (name, keywords, media_id, media_label, dm_text, link_kind, link_slug, public_replies, enabled)
  on table public.instagram_autodm_rules to authenticated;
grant all on table public.instagram_autodm_rules to service_role;

create or replace function public.cap_instagram_autodm_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('autodm-rules:' || new.creator_id::text));
  if (select count(*) from public.instagram_autodm_rules where creator_id = new.creator_id) >= 25 then
    raise exception 'You can have up to 25 AutoDM rules.';
  end if;
  return new;
end;
$$;

revoke all on function public.cap_instagram_autodm_rules() from public, anon, authenticated;

drop trigger if exists instagram_autodm_rules_cap on public.instagram_autodm_rules;
create trigger instagram_autodm_rules_cap before insert on public.instagram_autodm_rules
  for each row execute function public.cap_instagram_autodm_rules();
drop trigger if exists instagram_autodm_rules_touch_updated_at on public.instagram_autodm_rules;
create trigger instagram_autodm_rules_touch_updated_at before update on public.instagram_autodm_rules
  for each row execute function public.touch_updated_at();

-- One row per matched comment, kept 30 days. Instagram-scoped ids only: no names, no comment text.
create table if not exists public.instagram_comment_events (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  comment_id text not null check (comment_id ~ '^[A-Za-z0-9_]{1,64}$'),
  media_id text check (media_id is null or media_id ~ '^[A-Za-z0-9_]{1,64}$'),
  commenter_id text not null check (commenter_id ~ '^[A-Za-z0-9_]{1,64}$'),
  rule_id uuid references public.instagram_autodm_rules (id) on delete set null,
  outcome text not null check (outcome in ('queued', 'sent', 'failed', 'skipped', 'deduped', 'expired', 'rate_limited', 'rule_off')),
  error_code text check (error_code is null or char_length(error_code) <= 80),
  commented_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index if not exists instagram_comment_events_comment_key on public.instagram_comment_events (comment_id);
create index if not exists instagram_comment_events_dedupe_idx on public.instagram_comment_events (rule_id, commenter_id, created_at desc);
create index if not exists instagram_comment_events_creator_idx on public.instagram_comment_events (creator_id, created_at desc);

alter table public.instagram_comment_events enable row level security;
revoke all on table public.instagram_comment_events from public, anon, authenticated;
grant all on table public.instagram_comment_events to service_role;

-- Called by instagram-webhook after it matched a comment to a rule. Idempotent per comment id;
-- one DM per commenter per rule per 24 hours; nothing for comments older than Meta's 7-day window.
create or replace function public.record_instagram_comment(
  p_account_id text,
  p_comment_id text,
  p_media_id text,
  p_commenter_id text,
  p_rule_id uuid,
  p_commented_at timestamptz,
  p_daily_cap integer default 1000
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_rule public.instagram_autodm_rules;
  v_outcome text;
  v_event_id uuid;
  v_commented_at timestamptz := least(coalesce(p_commented_at, now()), now());
begin
  if coalesce(p_account_id, '') !~ '^[A-Za-z0-9_.-]{1,100}$'
     or coalesce(p_comment_id, '') !~ '^[A-Za-z0-9_]{1,64}$'
     or coalesce(p_commenter_id, '') !~ '^[A-Za-z0-9_]{1,64}$'
     or (p_media_id is not null and p_media_id !~ '^[A-Za-z0-9_]{1,64}$') then
    raise exception 'Invalid Instagram ids.' using errcode = '22023';
  end if;

  select integration.creator_id into v_creator_id
  from public.creator_integrations as integration
  where integration.provider = 'instagram'
    and integration.external_account_id = p_account_id
    and integration.status = 'connected';
  if v_creator_id is null then
    return 'not_connected';
  end if;

  select * into v_rule from public.instagram_autodm_rules as rule
  where rule.id = p_rule_id and rule.creator_id = v_creator_id;
  if v_rule.id is null then
    return 'rule_missing';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('autodm:' || p_rule_id::text), pg_catalog.hashtext(p_commenter_id));

  if exists (select 1 from public.instagram_comment_events where comment_id = p_comment_id) then
    return 'duplicate';
  end if;

  v_outcome := case
    when not v_rule.enabled or (v_rule.media_id is not null and v_rule.media_id is distinct from p_media_id) then 'rule_off'
    when v_commented_at < now() - interval '7 days' + interval '10 minutes' then 'expired'
    when exists (
      select 1 from public.instagram_comment_events as event
      where event.rule_id = p_rule_id
        and event.commenter_id = p_commenter_id
        and event.outcome in ('queued', 'sent')
        and event.created_at > now() - interval '24 hours'
    ) then 'deduped'
    when (
      select count(*) from public.instagram_comment_events as event
      where event.creator_id = v_creator_id
        and event.outcome in ('queued', 'sent')
        and event.created_at > now() - interval '24 hours'
    ) >= least(greatest(coalesce(p_daily_cap, 1000), 1), 10000) then 'rate_limited'
    else 'queued'
  end;

  insert into public.instagram_comment_events (creator_id, comment_id, media_id, commenter_id, rule_id, outcome, commented_at)
  values (v_creator_id, p_comment_id, p_media_id, p_commenter_id, p_rule_id, v_outcome, v_commented_at)
  on conflict (comment_id) do nothing
  returning id into v_event_id;
  if v_event_id is null then
    return 'duplicate';
  end if;

  if v_outcome = 'queued' then
    insert into public.integration_jobs (creator_id, kind, payload, dedupe_key)
    values (v_creator_id, 'ig_private_reply', jsonb_build_object('event_id', v_event_id), 'ig:reply:' || p_comment_id)
    on conflict (dedupe_key) do nothing;
  end if;
  return v_outcome;
end;
$$;

revoke all on function public.record_instagram_comment(text, text, text, text, uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.record_instagram_comment(text, text, text, text, uuid, timestamptz, integer) to service_role;

-- What the cron needs to send one reply. link_path is a path on APP_URL, or null.
create or replace function public.get_instagram_job_context(p_event_id uuid)
returns table (
  creator_id uuid,
  connected boolean,
  account_id text,
  comment_id text,
  commented_at timestamptz,
  rule_enabled boolean,
  dm_text text,
  link_path text,
  public_replies text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select event.creator_id,
         integration.status = 'connected',
         integration.external_account_id,
         event.comment_id,
         event.commented_at,
         coalesce(rule.enabled, false),
         rule.dm_text,
         case
           when rule.link_kind = 'page' and storefront.published then '/s/' || storefront.published_handle
           when rule.link_kind = 'landing' and storefront.published and exists (
             select 1 from public.creator_landing_pages as landing
             where landing.creator_id = event.creator_id and landing.slug = rule.link_slug and landing.published
           ) then '/p/' || storefront.published_handle || '/' || rule.link_slug
         end,
         coalesce(rule.public_replies, '{}')
  from public.instagram_comment_events as event
  left join public.instagram_autodm_rules as rule on rule.id = event.rule_id
  left join public.creator_integrations as integration
    on integration.creator_id = event.creator_id and integration.provider = 'instagram'
  left join public.creator_storefronts as storefront on storefront.id = event.creator_id
  where event.id = p_event_id;
$$;

revoke all on function public.get_instagram_job_context(uuid) from public, anon, authenticated;
grant execute on function public.get_instagram_job_context(uuid) to service_role;

-- Studio activity: counts per rule and outcome (no commenter ids leave the database).
create or replace function public.get_instagram_autodm_activity(p_days integer default 30)
returns table (rule_id uuid, outcome text, events bigint, last_at timestamptz, last_error text)
language sql
stable
security definer
set search_path = ''
as $$
  select event.rule_id, event.outcome, count(*), max(event.created_at),
         (array_agg(event.error_code order by event.created_at desc) filter (where event.error_code is not null))[1]
  from public.instagram_comment_events as event
  where event.creator_id = auth.uid()
    and event.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 30))
  group by event.rule_id, event.outcome;
$$;

revoke all on function public.get_instagram_autodm_activity(integer) from public, anon;
grant execute on function public.get_instagram_autodm_activity(integer) to authenticated;

-- Disconnect: tokens and connection go; Google busy time goes (slots reopen at once);
-- queued work for that provider is skipped.
create or replace function public.disconnect_creator_integration(p_creator_id uuid, p_provider text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_provider not in ('google', 'instagram') then
    raise exception 'Invalid provider.' using errcode = '22023';
  end if;
  delete from public.creator_integrations where creator_id = p_creator_id and provider = p_provider;
  delete from public.integration_oauth_states where creator_id = p_creator_id and provider = p_provider;
  if p_provider = 'google' then
    delete from public.creator_busy_blocks where creator_id = p_creator_id;
  end if;
  update public.integration_jobs
  set status = 'skipped', finished_at = now(), locked_until = null, last_error = 'disconnected'
  where creator_id = p_creator_id
    and status = 'pending'
    and kind = any (case when p_provider = 'google' then array['gcal_create_event', 'gcal_delete_event'] else array['ig_private_reply'] end);
  if p_provider = 'instagram' then
    update public.instagram_comment_events
    set outcome = 'skipped', error_code = 'disconnected'
    where creator_id = p_creator_id and outcome = 'queued';
  end if;
end;
$$;

revoke all on function public.disconnect_creator_integration(uuid, text) from public, anon, authenticated;
grant execute on function public.disconnect_creator_integration(uuid, text) to service_role;

-- Meta deauthorize / data-deletion callbacks: the signed request names the Instagram user.
create or replace function public.forget_instagram_account(p_instagram_user_id text, p_erase boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_count integer := 0;
begin
  if coalesce(p_instagram_user_id, '') !~ '^[A-Za-z0-9_.-]{1,100}$' then
    raise exception 'Invalid Instagram user.' using errcode = '22023';
  end if;
  for v_creator_id in
    select integration.creator_id from public.creator_integrations as integration
    where integration.provider = 'instagram'
      and (integration.external_account_id = p_instagram_user_id or integration.external_user_id = p_instagram_user_id)
  loop
    perform public.disconnect_creator_integration(v_creator_id, 'instagram');
    if coalesce(p_erase, false) then
      delete from public.instagram_comment_events where creator_id = v_creator_id;
      delete from public.integration_jobs where creator_id = v_creator_id and kind = 'ig_private_reply';
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.forget_instagram_account(text, boolean) from public, anon, authenticated;
grant execute on function public.forget_instagram_account(text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 5. AI design assistant quota
-- ---------------------------------------------------------------------------

create table if not exists public.ai_design_usage (
  creator_id uuid not null references auth.users (id) on delete cascade,
  usage_date date not null,
  request_count integer not null default 0 check (request_count >= 0),
  primary key (creator_id, usage_date)
);
create index if not exists ai_design_usage_date_idx on public.ai_design_usage (usage_date);

alter table public.ai_design_usage enable row level security;
drop policy if exists "Creators read their AI usage" on public.ai_design_usage;
create policy "Creators read their AI usage"
  on public.ai_design_usage for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.ai_design_usage from public, anon, authenticated;
grant select on table public.ai_design_usage to authenticated;
grant all on table public.ai_design_usage to service_role;

-- Counts one request (UTC day). Returns requests left today, -1 when the creator's daily limit is
-- reached, -2 when the platform-wide daily limit (0 = none) is reached. Failed calls still count.
create or replace function public.consume_ai_design_quota(
  p_creator_id uuid,
  p_daily_limit integer,
  p_global_daily_limit integer default 0
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'UTC')::date;
  v_limit integer := least(greatest(coalesce(p_daily_limit, 20), 1), 1000);
  v_count integer;
begin
  if p_creator_id is null then
    raise exception 'Sign in to continue.' using errcode = '42501';
  end if;
  if coalesce(p_global_daily_limit, 0) > 0
     and (select coalesce(sum(request_count), 0) from public.ai_design_usage where usage_date = v_today) >= p_global_daily_limit then
    return -2;
  end if;
  insert into public.ai_design_usage as usage (creator_id, usage_date, request_count)
  values (p_creator_id, v_today, 1)
  on conflict (creator_id, usage_date)
  do update set request_count = usage.request_count + 1
  where usage.request_count < v_limit
  returning usage.request_count into v_count;
  if v_count is null then
    return -1;
  end if;
  return v_limit - v_count;
end;
$$;

revoke all on function public.consume_ai_design_quota(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_design_quota(uuid, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Retention (called by integrations-cron)
-- ---------------------------------------------------------------------------

create or replace function public.purge_integration_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_events integer;
  v_jobs integer;
  v_states integer;
  v_busy integer;
  v_usage integer;
begin
  delete from public.instagram_comment_events where created_at < now() - interval '30 days';
  get diagnostics v_events = row_count;
  delete from public.integration_jobs
  where (status in ('done', 'failed', 'skipped') and coalesce(finished_at, updated_at) < now() - interval '30 days')
     or created_at < now() - interval '60 days';
  get diagnostics v_jobs = row_count;
  delete from public.integration_oauth_states where expires_at < now();
  get diagnostics v_states = row_count;
  delete from public.creator_busy_blocks where ends_at < now() - interval '1 day';
  get diagnostics v_busy = row_count;
  delete from public.ai_design_usage where usage_date < (now() at time zone 'UTC')::date - 90;
  get diagnostics v_usage = row_count;
  return jsonb_build_object('events', v_events, 'jobs', v_jobs, 'states', v_states, 'busy', v_busy, 'usage', v_usage);
end;
$$;

revoke all on function public.purge_integration_data() from public, anon, authenticated;
grant execute on function public.purge_integration_data() to service_role;

-- ---------------------------------------------------------------------------
-- 7. Manage page shows a generated Google Meet link (guarded replace)
-- ---------------------------------------------------------------------------

do $guard$
declare
  v_source text;
begin
  select procedure.prosrc into v_source
  from pg_catalog.pg_proc as procedure
  where procedure.oid = to_regprocedure('public.get_customer_record(text)');

  if v_source is null
     or not (md5(v_source) = '8a7191febdbc736df44af7d42667bf0e' or position('google_meet_url' in v_source) > 0) then
    raise notice 'get_customer_record was changed by another migration: not replaced. Manage pages will not show generated Google Meet links until it reads appointments.google_meet_url.';
    return;
  end if;

  execute $ddl$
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
  v_order public.orders;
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
  creator_name := coalesce(v_store.published_display_name, v_store.display_name, 'the creator');
  creator_handle := coalesce(v_store.published_handle, v_store.handle);
  can_cancel := false;
  is_paid := false;

  if v_ref.record_type = 'appointment' then
    select * into v_appointment from public.appointments as a where a.id = v_ref.record_id;
    v_block_id := v_appointment.block_id;
    title := v_appointment.title;
    status := case when v_appointment.status = 'pending_payment' then 'awaiting_payment' else v_appointment.status end;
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
  elsif v_ref.record_type = 'webinar' then
    select * into v_registration from public.creator_webinar_registrations as r where r.id = v_ref.record_id;
    v_block_id := v_registration.block_id;
    starts_at := v_registration.starts_at;
    status := case when v_registration.starts_at > now() then 'registered' else 'ended' end;
    customer_name := v_registration.customer_name;
    customer_email := v_registration.customer_email;
    marketing_consent := v_registration.marketing_consent;
    is_paid := exists (select 1 from public.orders as o where o.registration_id = v_registration.id and o.status = 'paid');
  else
    select * into v_order from public.orders as o where o.id = v_ref.record_id;
    v_block_id := v_order.block_id;
    title := v_order.title;
    status := case when v_order.status = 'paid' and v_order.fulfillment_status = 'failed' then 'refund_pending'
                   when v_order.status = 'created' then 'awaiting_payment'
                   else v_order.status end;
    customer_name := v_order.customer_name;
    customer_email := v_order.customer_email;
    marketing_consent := v_order.marketing_consent;
    is_paid := v_order.status in ('paid', 'partially_refunded');
    -- Only paid downloads resolve to 'order'; bookings/webinars hand out their own record's token.
    if v_order.block_type <> 'download' then
      record_type := 'order_' || v_order.block_type;
    end if;
    return next;
    return;
  end if;

  select entries.item into v_block
  from jsonb_array_elements(coalesce(v_store.published_blocks, '[]'::jsonb)) as entries(item)
  where entries.item->>'id' = v_block_id
  limit 1;

  select * into v_details from public.get_block_private_details(v_ref.creator_id, v_block_id);
  location := v_details.location;
  replay_url := v_details.replay_url;

  if v_ref.record_type = 'appointment' then
    -- The block's own link wins; otherwise the Google Meet link created for this booking (integrations).
    meeting_url := case when v_appointment.status = 'confirmed' then coalesce(v_details.meeting_url, v_appointment.google_meet_url) end;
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
$ddl$;

  revoke all on function public.get_customer_record(text) from public;
  grant execute on function public.get_customer_record(text) to anon, authenticated;
end;
$guard$;
