-- Security hardening for storefront publishing, appointments, and public RPC abuse.
--
-- Ship together with the matching client change. After this migration the client
-- can no longer write published_* columns, the handle column, or
-- creator_webinar_details directly. It must call publish_creator_storefront()
-- and update_creator_profile_details() instead.
--
-- Rollback: re-grant table-level insert/update on creator_storefronts and
-- appointments, re-grant insert/update/delete on creator_webinar_details, and
-- drop the functions and triggers created below.

-- 1. Refuse to run if existing data already violates the published-handle invariant.
--    Every published_handle must be its owner's current handle or one of its own aliases,
--    and no two storefronts may share one.
do $$
begin
  if exists (
    select 1
    from public.creator_storefronts as storefront
    where storefront.published_handle is not null
    group by storefront.published_handle
    having count(*) > 1
  ) then
    raise exception 'Duplicate creator_storefronts.published_handle values exist. Resolve them before applying this migration.';
  end if;

  if exists (
    select 1
    from public.creator_storefronts as storefront
    where storefront.published_handle is not null
      and storefront.published_handle <> storefront.handle
      and not exists (
        select 1
        from public.creator_storefront_handle_aliases as alias
        where alias.handle = storefront.published_handle
          and alias.creator_id = storefront.id
      )
  ) then
    raise exception 'Some storefronts publish a handle they do not own. Inspect published_handle before applying this migration.';
  end if;
end;
$$;

drop index if exists public.creator_storefronts_published_handle_idx;
create unique index if not exists creator_storefronts_published_handle_key
  on public.creator_storefronts (published_handle)
  where published_handle is not null;

alter table public.creator_storefronts
  drop constraint if exists creator_storefronts_published_handle_format;
alter table public.creator_storefronts
  add constraint creator_storefronts_published_handle_format
  check (published_handle is null or published_handle ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$');

-- Bound draft payload sizes. NOT VALID: enforced on new writes without rescanning existing rows.
alter table public.creator_storefronts
  drop constraint if exists creator_storefronts_payload_size;
alter table public.creator_storefronts
  add constraint creator_storefronts_payload_size
  check (
    pg_catalog.octet_length(blocks::text) <= 524288
    and pg_catalog.octet_length(social_links::text) <= 32768
    and pg_catalog.octet_length(design::text) <= 131072
  ) not valid;

-- 2. Creators may write only draft columns. Publishing and handle changes go through
--    the security-definer functions below.
revoke insert, update on table public.creator_storefronts from authenticated;
grant insert (id, handle, display_name, bio, theme, blocks, social_links, design)
  on table public.creator_storefronts to authenticated;
grant update (display_name, bio, theme, blocks, social_links, design)
  on table public.creator_storefronts to authenticated;

create or replace function public.set_creator_hero_details(p_blocks jsonb, p_title text, p_copy text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_blocks is null or jsonb_typeof(p_blocks) <> 'array' then p_blocks
    else (
      select coalesce(
        jsonb_agg(
          case
            when jsonb_typeof(entries.item) = 'object' and entries.item->>'type' = 'hero'
              then entries.item || jsonb_build_object('title', p_title, 'copy', p_copy)
            else entries.item
          end
          order by entries.ord
        ),
        '[]'::jsonb
      )
      from jsonb_array_elements(p_blocks) with ordinality as entries(item, ord)
    )
  end;
$$;

revoke all on function public.set_creator_hero_details(jsonb, text, text) from public, anon, authenticated;

create or replace function public.publish_creator_storefront()
returns public.creator_storefronts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid := auth.uid();
  v_storefront public.creator_storefronts;
begin
  if v_creator_id is null then
    raise exception 'Sign in to publish your page.' using errcode = '42501';
  end if;

  select *
    into v_storefront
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

  -- Private meeting links change only when the page is published.
  insert into public.creator_webinar_details (creator_id, block_id, meeting_url, updated_at)
  select distinct on (entries.item->>'id')
    v_creator_id,
    entries.item->>'id',
    trim(entries.item->>'meetingUrl'),
    now()
  from jsonb_array_elements(v_storefront.blocks) as entries(item)
  where entries.item->>'type' = 'webinar'
    and entries.item->>'active' = 'true'
  on conflict (creator_id, block_id)
  do update set meeting_url = excluded.meeting_url,
                updated_at = excluded.updated_at
  where public.creator_webinar_details.meeting_url is distinct from excluded.meeting_url;

  delete from public.creator_webinar_details as details
  where details.creator_id = v_creator_id
    and not exists (
      select 1
      from jsonb_array_elements(v_storefront.blocks) as entries(item)
      where entries.item->>'type' = 'webinar'
        and entries.item->>'active' = 'true'
        and entries.item->>'id' = details.block_id
    );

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

-- Settings changes to name, handle, and bio go live immediately on a published page,
-- but only those fields. Other draft blocks stay unpublished.
create or replace function public.update_creator_profile_details(
  p_handle text,
  p_display_name text,
  p_bio text
)
returns public.creator_storefronts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid := auth.uid();
  v_handle text := lower(trim(coalesce(p_handle, '')));
  v_display_name text := trim(coalesce(p_display_name, ''));
  v_bio text := trim(coalesce(p_bio, ''));
  v_storefront public.creator_storefronts;
begin
  if v_creator_id is null then
    raise exception 'Sign in to update your page.' using errcode = '42501';
  end if;

  -- Table check constraints validate handle format, name length, and bio length.
  -- The handle alias trigger rejects addresses owned by another creator.
  update public.creator_storefronts as storefront
  set handle = v_handle,
      display_name = v_display_name,
      bio = v_bio,
      blocks = public.set_creator_hero_details(storefront.blocks, v_display_name, v_bio),
      published_handle = case when storefront.published then v_handle else storefront.published_handle end,
      published_display_name = case when storefront.published then v_display_name else storefront.published_display_name end,
      published_bio = case when storefront.published then v_bio else storefront.published_bio end,
      published_blocks = case
        when storefront.published then public.set_creator_hero_details(storefront.published_blocks, v_display_name, v_bio)
        else storefront.published_blocks
      end
  where storefront.id = v_creator_id
  returning storefront.* into v_storefront;

  if not found then
    raise exception 'Create your storefront before updating its details.';
  end if;

  return v_storefront;
end;
$$;

revoke all on function public.update_creator_profile_details(text, text, text) from public, anon;
grant execute on function public.update_creator_profile_details(text, text, text) to authenticated;

-- 3. Handle availability, used by signup before an account exists.
create or replace function public.is_creator_handle_available(p_handle text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_handle, '') ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'
    and not exists (
      select 1
      from public.creator_storefronts as storefront
      where storefront.handle = p_handle
        and storefront.id is distinct from auth.uid()
    )
    and not exists (
      select 1
      from public.creator_storefront_handle_aliases as alias
      where alias.handle = p_handle
        and alias.creator_id is distinct from auth.uid()
    );
$$;

revoke all on function public.is_creator_handle_available(text) from public;
grant execute on function public.is_creator_handle_available(text) to anon, authenticated;

-- 4. Webinar meeting links are written only by publish_creator_storefront().
drop policy if exists "Creators can manage their webinar details" on public.creator_webinar_details;
drop policy if exists "Creators can read their webinar details" on public.creator_webinar_details;
create policy "Creators can read their webinar details"
  on public.creator_webinar_details for select
  to authenticated
  using (auth.uid() = creator_id);
revoke insert, update, delete on table public.creator_webinar_details from authenticated;

-- 5. Creators can only cancel confirmed appointments, not edit customer data.
revoke update on table public.appointments from authenticated;
grant update (status) on table public.appointments to authenticated;

drop policy if exists "Creators can cancel their appointments" on public.appointments;
create policy "Creators can cancel their appointments"
  on public.appointments for update
  to authenticated
  using (auth.uid() = creator_id and status = 'confirmed')
  with check (auth.uid() = creator_id and status = 'cancelled');

-- 6. Cap upcoming bookings per customer email per creator.
create index if not exists appointments_creator_email_upcoming_idx
  on public.appointments (creator_id, customer_email, ends_at)
  where status = 'confirmed';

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

  if (
    select count(*)
    from public.appointments as appointment
    where appointment.creator_id = v_creator_id
      and appointment.customer_email = v_customer_email
      and appointment.status = 'confirmed'
      and appointment.ends_at > now()
  ) >= v_max_upcoming_per_email then
    raise exception 'You already have % upcoming bookings with this creator.', v_max_upcoming_per_email;
  end if;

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
    v_customer_email,
    coalesce(p_customer_note, ''),
    p_slot_start,
    p_slot_start + make_interval(mins => v_duration),
    v_timezone
  )
  returning id into v_appointment_id;

  return v_appointment_id;
end;
$$;

revoke all on function public.create_creator_appointment(text, text, timestamptz, text, text, text) from public;
grant execute on function public.create_creator_appointment(text, text, timestamptz, text, text, text) to anon, authenticated;

-- 7. Bound analytics growth. After 50 distinct sources per creator per day, new sources
--    are counted as 'other'. A BEFORE INSERT trigger runs before ON CONFLICT resolution,
--    so every RPC that records analytics is covered.
create index if not exists creator_storefront_analytics_creator_day_source_idx
  on public.creator_storefront_analytics (creator_id, event_date, source);

create or replace function public.cap_creator_analytics_sources()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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

revoke all on function public.cap_creator_analytics_sources() from public, anon, authenticated;

drop trigger if exists creator_storefront_analytics_cap_sources on public.creator_storefront_analytics;
create trigger creator_storefront_analytics_cap_sources
  before insert on public.creator_storefront_analytics
  for each row execute function public.cap_creator_analytics_sources();
