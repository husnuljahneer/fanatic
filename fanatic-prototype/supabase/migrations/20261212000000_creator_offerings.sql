insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'creator-downloads',
  'creator-downloads',
  false,
  52428800,
  array['application/pdf', 'application/zip', 'audio/mp4', 'audio/mpeg', 'video/mp4']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Creators can read their own downloads" on storage.objects;
create policy "Creators can read their own downloads"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'creator-downloads'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Creators can upload their own downloads" on storage.objects;
create policy "Creators can upload their own downloads"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'creator-downloads'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Creators can update their own downloads" on storage.objects;
create policy "Creators can update their own downloads"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'creator-downloads'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'creator-downloads'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Creators can delete their own downloads" on storage.objects;
create policy "Creators can delete their own downloads"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'creator-downloads'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create table if not exists public.creator_leads (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 80),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  marketing_consent boolean not null default false,
  created_at timestamptz not null default now(),
  unique (creator_id, block_id, customer_email)
);

alter table public.creator_leads enable row level security;
drop policy if exists "Creators can read their own leads" on public.creator_leads;
create policy "Creators can read their own leads"
  on public.creator_leads for select
  to authenticated
  using (auth.uid() = creator_id);
drop policy if exists "Creators can delete their own leads" on public.creator_leads;
create policy "Creators can delete their own leads"
  on public.creator_leads for delete
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_leads from public, anon, authenticated;
grant select, delete on table public.creator_leads to authenticated;

create table if not exists public.creator_webinar_details (
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 80),
  meeting_url text not null check (meeting_url ~* '^https?://'),
  updated_at timestamptz not null default now(),
  primary key (creator_id, block_id)
);

alter table public.creator_webinar_details enable row level security;
drop policy if exists "Creators can manage their webinar details" on public.creator_webinar_details;
create policy "Creators can manage their webinar details"
  on public.creator_webinar_details for all
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);
revoke all on table public.creator_webinar_details from public, anon, authenticated;
grant select, insert, update, delete on table public.creator_webinar_details to authenticated;

create table if not exists public.creator_webinar_registrations (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 80),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  marketing_consent boolean not null default false,
  starts_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (creator_id, block_id, customer_email)
);

create index if not exists creator_webinar_registrations_creator_date_idx
  on public.creator_webinar_registrations (creator_id, starts_at desc);

alter table public.creator_webinar_registrations enable row level security;
drop policy if exists "Creators can read their webinar registrations" on public.creator_webinar_registrations;
create policy "Creators can read their webinar registrations"
  on public.creator_webinar_registrations for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_webinar_registrations from public, anon, authenticated;
grant select on table public.creator_webinar_registrations to authenticated;

create table if not exists public.creator_landing_pages (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  image_url text not null default '' check (image_url = '' or image_url ~* '^https?://'),
  cta_text text not null default 'Learn more' check (char_length(cta_text) between 1 and 40),
  cta_url text not null default '' check (cta_url = '' or cta_url ~* '^https?://'),
  design jsonb not null default '{}'::jsonb check (jsonb_typeof(design) = 'object'),
  published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (creator_id, slug)
);

create index if not exists creator_landing_pages_published_idx
  on public.creator_landing_pages (slug)
  where published = true;

alter table public.creator_landing_pages enable row level security;
drop policy if exists "Creators can read their own landing pages" on public.creator_landing_pages;
create policy "Creators can read their own landing pages"
  on public.creator_landing_pages for select
  to authenticated
  using (auth.uid() = creator_id);
drop policy if exists "Creators can create their own landing pages" on public.creator_landing_pages;
create policy "Creators can create their own landing pages"
  on public.creator_landing_pages for insert
  to authenticated
  with check (auth.uid() = creator_id);
drop policy if exists "Creators can update their own landing pages" on public.creator_landing_pages;
create policy "Creators can update their own landing pages"
  on public.creator_landing_pages for update
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);
drop policy if exists "Creators can delete their own landing pages" on public.creator_landing_pages;
create policy "Creators can delete their own landing pages"
  on public.creator_landing_pages for delete
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_landing_pages from public, anon, authenticated;
grant select, insert, update, delete on table public.creator_landing_pages to authenticated;

create or replace function public.set_creator_landing_page_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists creator_landing_pages_updated_at on public.creator_landing_pages;
create trigger creator_landing_pages_updated_at
  before update on public.creator_landing_pages
  for each row execute function public.set_creator_landing_page_updated_at();

alter table public.creator_storefront_analytics
  add column if not exists source text not null default '';
alter table public.creator_storefront_analytics
  drop constraint if exists creator_storefront_analytics_event_type_check;
alter table public.creator_storefront_analytics
  add constraint creator_storefront_analytics_event_type_check
  check (event_type in (
    'page_view',
    'content_click',
    'social_click',
    'lead_submit',
    'download',
    'webinar_registration',
    'landing_page_view',
    'landing_page_click'
  ));
alter table public.creator_storefront_analytics
  drop constraint if exists creator_storefront_analytics_source_check;
alter table public.creator_storefront_analytics
  add constraint creator_storefront_analytics_source_check
  check (char_length(source) <= 80);
alter table public.creator_storefront_analytics
  drop constraint if exists creator_storefront_analytics_pkey;
alter table public.creator_storefront_analytics
  add primary key (creator_id, event_type, block_id, event_date, source);

drop function if exists public.record_creator_storefront_event(text, text, text);
create function public.record_creator_storefront_event(
  p_storefront_handle text,
  p_event_type text,
  p_block_id text default null,
  p_source text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_social_links jsonb;
  v_block_id text := coalesce(p_block_id, '');
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
begin
  if p_event_type is null
     or p_event_type not in ('page_view', 'content_click', 'social_click', 'landing_page_view', 'landing_page_click')
     or char_length(v_block_id) > 80
     or (p_event_type = 'page_view' and v_block_id <> '')
     or (p_event_type <> 'page_view' and v_block_id = '') then
    raise exception 'Invalid storefront analytics event.';
  end if;

  select storefront.id, storefront.published_blocks, storefront.published_social_links
    into v_creator_id, v_blocks, v_social_links
  from public.creator_storefronts as storefront
  where storefront.published = true
    and (
      storefront.published_handle = p_storefront_handle
      or exists (
        select 1
        from public.creator_storefront_handle_aliases as alias
        where alias.handle = p_storefront_handle
          and alias.creator_id = storefront.id
      )
    )
  limit 1;

  if v_creator_id is null then
    return;
  end if;

  if p_event_type = 'content_click'
     and not exists (
       select 1
       from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
       where item->>'id' = v_block_id
         and item->>'active' = 'true'
     ) then
    return;
  end if;

  if p_event_type = 'social_click'
     and not exists (
       select 1
       from jsonb_array_elements(coalesce(v_social_links, '[]'::jsonb)) as entries(item)
       where item->>'id' = v_block_id
     ) then
    return;
  end if;

  if p_event_type in ('landing_page_view', 'landing_page_click')
     and not exists (
       select 1
       from public.creator_landing_pages as landing_page
       where landing_page.creator_id = v_creator_id
         and landing_page.slug = v_block_id
         and landing_page.published = true
     ) then
    return;
  end if;

  insert into public.creator_storefront_analytics (
    creator_id,
    event_type,
    block_id,
    event_date,
    event_count,
    source
  )
  values (
    v_creator_id,
    p_event_type,
    v_block_id,
    (now() at time zone 'UTC')::date,
    1,
    v_source
  )
  on conflict (creator_id, event_type, block_id, event_date, source)
  do update set event_count = public.creator_storefront_analytics.event_count + 1;
end;
$$;

revoke all on function public.record_creator_storefront_event(text, text, text, text) from public;
grant execute on function public.record_creator_storefront_event(text, text, text, text) to anon, authenticated;

create or replace function public.get_published_landing_page(
  p_storefront_handle text,
  p_slug text
)
returns table (
  creator_handle text,
  creator_name text,
  slug text,
  title text,
  description text,
  image_url text,
  cta_text text,
  cta_url text,
  design jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    storefront.published_handle,
    storefront.published_display_name,
    landing_page.slug,
    landing_page.title,
    landing_page.description,
    landing_page.image_url,
    landing_page.cta_text,
    landing_page.cta_url,
    landing_page.design
  from public.creator_landing_pages as landing_page
  join public.creator_storefronts as storefront
    on storefront.id = landing_page.creator_id
   and storefront.published = true
  where landing_page.slug = p_slug
    and landing_page.published = true
    and (
      storefront.published_handle = p_storefront_handle
      or exists (
        select 1
        from public.creator_storefront_handle_aliases as alias
        where alias.handle = p_storefront_handle
          and alias.creator_id = storefront.id
      )
    )
  limit 1;
$$;

revoke all on function public.get_published_landing_page(text, text) from public;
grant execute on function public.get_published_landing_page(text, text) to anon, authenticated;

create or replace function public.capture_creator_lead(
  p_storefront_handle text,
  p_block_id text,
  p_customer_name text,
  p_customer_email text,
  p_marketing_consent boolean default false,
  p_source text default null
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
  v_lead_id uuid;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_inserted integer := 0;
begin
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(trim(coalesce(p_customer_email, ''))) not between 3 and 254
     or trim(coalesce(p_customer_email, '')) !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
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

  insert into public.creator_leads (
    creator_id,
    block_id,
    customer_name,
    customer_email,
    marketing_consent
  )
  values (
    v_creator_id,
    p_block_id,
    trim(p_customer_name),
    lower(trim(p_customer_email)),
    coalesce(p_marketing_consent, false)
  )
  on conflict (creator_id, block_id, customer_email)
  do nothing
  returning id into v_lead_id;

  get diagnostics v_inserted = row_count;

  if v_inserted = 0 then
    update public.creator_leads
    set customer_name = trim(p_customer_name),
        marketing_consent = marketing_consent or coalesce(p_marketing_consent, false)
    where creator_id = v_creator_id
      and block_id = p_block_id
      and customer_email = lower(trim(p_customer_email))
    returning id into v_lead_id;
  end if;

  if v_inserted > 0 then
    insert into public.creator_storefront_analytics (
      creator_id,
      event_type,
      block_id,
      event_date,
      event_count,
      source
    )
    values (
      v_creator_id,
      'lead_submit',
      p_block_id,
      (now() at time zone 'UTC')::date,
      1,
      v_source
    )
    on conflict (creator_id, event_type, block_id, event_date, source)
    do update set event_count = public.creator_storefront_analytics.event_count + 1;
  end if;

  return v_lead_id;
end;
$$;

revoke all on function public.capture_creator_lead(text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.capture_creator_lead(text, text, text, text, boolean, text) to service_role;

create or replace function public.record_creator_download_event(
  p_creator_id uuid,
  p_block_id text,
  p_source text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_blocks jsonb;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
begin
  select storefront.published_blocks
    into v_blocks
  from public.creator_storefronts as storefront
  where storefront.id = p_creator_id
    and storefront.published = true;

  if not found or v_blocks is null then
    raise exception 'This download is not available.';
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
    where item->>'id' = p_block_id
      and item->>'type' = 'download'
      and item->>'active' = 'true'
  ) then
    raise exception 'This download is not available.';
  end if;

  insert into public.creator_storefront_analytics (
    creator_id,
    event_type,
    block_id,
    event_date,
    event_count,
    source
  )
  values (
    p_creator_id,
    'download',
    p_block_id,
    (now() at time zone 'UTC')::date,
    1,
    v_source
  )
  on conflict (creator_id, event_type, block_id, event_date, source)
  do update set event_count = public.creator_storefront_analytics.event_count + 1;
end;
$$;

revoke all on function public.record_creator_download_event(uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_creator_download_event(uuid, text, text) to service_role;

create or replace function public.register_creator_webinar(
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
  capacity integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_blocks jsonb;
  v_block jsonb;
  v_starts_at timestamptz;
  v_timezone text;
  v_capacity integer;
  v_meeting_url text;
  v_registration_id uuid;
  v_attendee_count integer;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_inserted integer := 0;
begin
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(trim(coalesce(p_customer_email, ''))) not between 3 and 254
     or trim(coalesce(p_customer_email, '')) !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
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

  if coalesce(v_block->>'capacity', '') !~ '^[1-9][0-9]{0,2}$' then
    raise exception 'This webinar has invalid capacity settings.';
  end if;
  v_capacity := (v_block->>'capacity')::integer;
  if v_capacity > 500 then
    raise exception 'This webinar has invalid capacity settings.';
  end if;

  v_timezone := v_block->>'timezone';
  if v_timezone is null or not exists (
    select 1 from pg_catalog.pg_timezone_names where name = v_timezone
  ) then
    raise exception 'This webinar timezone is invalid.';
  end if;

  begin
    v_starts_at := (v_block->>'startsAt')::timestamptz;
  exception
    when invalid_datetime_format or datetime_field_overflow then
      raise exception 'This webinar start time is invalid.';
  end;
  if v_starts_at <= now() then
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

  select registration.id
    into v_registration_id
  from public.creator_webinar_registrations as registration
  where registration.creator_id = v_creator_id
    and registration.block_id = p_block_id
    and registration.customer_email = lower(trim(p_customer_email));

  if v_registration_id is not null then
    update public.creator_webinar_registrations
    set customer_name = trim(p_customer_name),
        marketing_consent = marketing_consent or coalesce(p_marketing_consent, false)
    where id = v_registration_id;
    select count(*)::integer
      into v_attendee_count
    from public.creator_webinar_registrations as registration
    where registration.creator_id = v_creator_id
      and registration.block_id = p_block_id;
    return query select v_registration_id, v_meeting_url, v_starts_at, v_timezone, v_attendee_count, v_capacity;
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_creator_id::text),
    pg_catalog.hashtext(p_block_id)
  );

  select registration.id
    into v_registration_id
  from public.creator_webinar_registrations as registration
  where registration.creator_id = v_creator_id
    and registration.block_id = p_block_id
    and registration.customer_email = lower(trim(p_customer_email));

  if v_registration_id is not null then
    update public.creator_webinar_registrations
    set customer_name = trim(p_customer_name),
        marketing_consent = marketing_consent or coalesce(p_marketing_consent, false)
    where id = v_registration_id;
    select count(*)::integer
      into v_attendee_count
    from public.creator_webinar_registrations as registration
    where registration.creator_id = v_creator_id
      and registration.block_id = p_block_id;
    return query select v_registration_id, v_meeting_url, v_starts_at, v_timezone, v_attendee_count, v_capacity;
    return;
  end if;

  select count(*)::integer
    into v_attendee_count
  from public.creator_webinar_registrations as registration
  where registration.creator_id = v_creator_id
    and registration.block_id = p_block_id;

  if v_attendee_count >= v_capacity then
    raise exception 'This webinar is full.';
  end if;

  insert into public.creator_webinar_registrations (
    creator_id,
    block_id,
    customer_name,
    customer_email,
    marketing_consent,
    starts_at
  )
  values (
    v_creator_id,
    p_block_id,
    trim(p_customer_name),
    lower(trim(p_customer_email)),
    coalesce(p_marketing_consent, false),
    v_starts_at
  )
  on conflict (creator_id, block_id, customer_email) do nothing
  returning id into v_registration_id;

  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    v_attendee_count := v_attendee_count + 1;
    insert into public.creator_storefront_analytics (
      creator_id,
      event_type,
      block_id,
      event_date,
      event_count,
      source
    )
    values (
      v_creator_id,
      'webinar_registration',
      p_block_id,
      (now() at time zone 'UTC')::date,
      1,
      v_source
    )
    on conflict (creator_id, event_type, block_id, event_date, source)
    do update set event_count = public.creator_storefront_analytics.event_count + 1;
  else
    select registration.id
      into v_registration_id
    from public.creator_webinar_registrations as registration
    where registration.creator_id = v_creator_id
      and registration.block_id = p_block_id
      and registration.customer_email = lower(trim(p_customer_email));
  end if;

  return query select v_registration_id, v_meeting_url, v_starts_at, v_timezone, v_attendee_count, v_capacity;
end;
$$;

revoke all on function public.register_creator_webinar(text, text, text, text, boolean, text) from public;
grant execute on function public.register_creator_webinar(text, text, text, text, boolean, text) to anon, authenticated;

create or replace function public.get_creator_webinar_summary()
returns table (
  block_id text,
  registration_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select registration.block_id, count(*)
  from public.creator_webinar_registrations as registration
  where registration.creator_id = auth.uid()
  group by registration.block_id;
$$;

revoke all on function public.get_creator_webinar_summary() from public, anon;
grant execute on function public.get_creator_webinar_summary() to authenticated;
