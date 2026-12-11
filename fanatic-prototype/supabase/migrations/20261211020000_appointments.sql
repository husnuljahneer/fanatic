create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null,
  title text not null,
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) <= 254),
  customer_note text not null default '' check (char_length(customer_note) <= 500),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create unique index if not exists appointments_creator_slot_unique
  on public.appointments (creator_id, starts_at)
  where status = 'confirmed';

alter table public.appointments enable row level security;

create policy "Creators can read their appointments"
  on public.appointments for select
  to authenticated
  using (auth.uid() = creator_id);

create policy "Creators can cancel their appointments"
  on public.appointments for update
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);

revoke all on table public.appointments from public, anon, authenticated;
grant select, update on public.appointments to authenticated;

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
  v_days integer := greatest(1, least(coalesce(p_days, 14), 31));
  v_last_offset integer;
  v_offset integer;
  v_local_day date;
  v_start_text text;
  v_end_text text;
  v_local_start timestamp;
  v_local_end timestamp;
  v_slot_start timestamptz;
  v_slot_end timestamptz;
  v_dow integer;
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

  if v_block is null or coalesce(v_block->>'access', 'free') <> 'free' then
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
    when v_availability->>'durationMinutes' in ('15', '30', '45', '60')
      then (v_availability->>'durationMinutes')::integer
    else 0
  end;
  if v_duration = 0 then
    return;
  end if;

  v_last_offset := v_days - 1;
  for v_offset in 0..v_last_offset loop
    v_local_day := (now() at time zone v_timezone)::date + v_offset;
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
    if v_start_text !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
       or v_end_text !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then
      continue;
    end if;

    v_local_start := v_local_day + v_start_text::time;
    v_local_end := v_local_day + v_end_text::time;
    if v_local_end <= v_local_start then
      continue;
    end if;

    while v_local_start + make_interval(mins => v_duration) <= v_local_end loop
      v_slot_start := v_local_start at time zone v_timezone;
      v_slot_end := (v_local_start + make_interval(mins => v_duration)) at time zone v_timezone;

      if v_slot_start > now()
         and not exists (
           select 1
           from public.appointments as appointment
           where appointment.creator_id = v_creator_id
             and appointment.status = 'confirmed'
             and appointment.starts_at < v_slot_end
             and appointment.ends_at > v_slot_start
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

create or replace function public.create_creator_appointment(
  p_storefront_handle text,
  p_block_id text,
  p_slot_start timestamptz,
  p_customer_name text,
  p_customer_email text,
  p_customer_note text default ''
)
returns uuid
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
  v_appointment_id uuid;
begin
  if p_slot_start is null then
    raise exception 'Choose an available appointment time.';
  end if;

  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(trim(coalesce(p_customer_email, ''))) not between 3 and 254
     or trim(coalesce(p_customer_email, '')) !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or char_length(coalesce(p_customer_note, '')) > 500 then
    raise exception 'Enter a valid name, email, and note.';
  end if;

  select storefront.id, storefront.published_blocks
    into v_creator_id, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = p_storefront_handle
    and storefront.published = true;

  if v_creator_id is null then
    raise exception 'This creator page is not available.';
  end if;

  if coalesce(jsonb_typeof(v_blocks), '') <> 'array' then
    raise exception 'This creator page is not available.';
  end if;

  select item
    into v_block
  from jsonb_array_elements(v_blocks) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'booking'
    and item->>'active' = 'true'
  limit 1;

  if v_block is null or coalesce(v_block->>'access', 'free') <> 'free' then
    raise exception 'This appointment is not available for free booking.';
  end if;

  v_timezone := v_block #>> '{availability,timezone}';
  if v_timezone is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_timezone) then
    raise exception 'This appointment timezone is invalid.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_creator_id::text),
    pg_catalog.hashtext(((p_slot_start at time zone v_timezone)::date)::text)
  );

  select slots.duration_minutes
    into v_duration
  from public.get_available_appointment_slots(p_storefront_handle, p_block_id, 31) as slots
  where slots.slot_start = p_slot_start
  limit 1;

  if v_duration is null then
    raise exception 'That appointment time is no longer available.';
  end if;

  insert into public.appointments (
    creator_id,
    block_id,
    title,
    customer_name,
    customer_email,
    customer_note,
    starts_at,
    ends_at,
    timezone
  )
  values (
    v_creator_id,
    p_block_id,
    coalesce(nullif(trim(v_block->>'title'), ''), 'Appointment'),
    trim(p_customer_name),
    lower(trim(p_customer_email)),
    coalesce(p_customer_note, ''),
    p_slot_start,
    p_slot_start + make_interval(mins => v_duration),
    v_timezone
  )
  returning id into v_appointment_id;

  return v_appointment_id;
end;
$$;

revoke all on function public.get_available_appointment_slots(text, text, integer) from public;
grant execute on function public.get_available_appointment_slots(text, text, integer) to anon, authenticated;

revoke all on function public.create_creator_appointment(text, text, timestamptz, text, text, text) from public;
grant execute on function public.create_creator_appointment(text, text, timestamptz, text, text, text) to anon, authenticated;
