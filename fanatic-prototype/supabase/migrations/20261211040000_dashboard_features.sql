create table if not exists public.creator_storefront_handle_aliases (
  handle text primary key check (handle ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  creator_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.creator_storefront_handle_aliases enable row level security;
revoke all on table public.creator_storefront_handle_aliases from public, anon, authenticated;

create or replace function public.preserve_creator_storefront_handle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(new.handle));

  if exists (
    select 1
    from public.creator_storefront_handle_aliases as alias
    where alias.handle = new.handle
      and alias.creator_id <> new.id
  ) or exists (
    select 1
    from public.creator_storefronts as storefront
    where storefront.handle = new.handle
      and storefront.id <> new.id
  ) then
    raise unique_violation using message = 'That page address is already in use.';
  end if;

  if tg_op = 'UPDATE' and old.handle is distinct from new.handle then
    insert into public.creator_storefront_handle_aliases (handle, creator_id)
    values (old.handle, old.id)
    on conflict (handle) do nothing;
  end if;

  return new;
end;
$$;

revoke all on function public.preserve_creator_storefront_handle() from public, anon, authenticated;

drop trigger if exists creator_storefront_handle_aliases on public.creator_storefronts;
create trigger creator_storefront_handle_aliases
  before insert or update of handle on public.creator_storefronts
  for each row execute function public.preserve_creator_storefront_handle();

create or replace function public.get_published_storefront(p_storefront_handle text)
returns table (
  handle text,
  display_name text,
  bio text,
  theme text,
  blocks jsonb,
  social_links jsonb,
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
    storefront.published_bio,
    storefront.published_theme,
    storefront.published_blocks,
    coalesce(storefront.published_social_links, '[]'::jsonb),
    coalesce(
      storefront.published_design,
      '{"background":"#f0e9de","text":"#243128","surface":"#fffdf9","accent":"#a46f54","font":"editorial","layout":"stack","buttonStyle":"card","corners":"soft","avatarUrl":""}'::jsonb
    )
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
    );
$$;

revoke all on function public.get_published_storefront(text) from public;
grant execute on function public.get_published_storefront(text) to anon, authenticated;

create index if not exists appointments_creator_created_at_idx
  on public.appointments (creator_id, created_at desc);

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
    count(*) filter (
      where appointment.status = 'confirmed'
        and appointment.starts_at >= now()
    ),
    max(appointment.starts_at),
    max(appointment.created_at)
  from public.appointments as appointment
  where appointment.creator_id = auth.uid()
  group by lower(appointment.customer_email)
  order by max(appointment.created_at) desc;
$$;

revoke all on function public.get_creator_customer_summary() from public, anon;
grant execute on function public.get_creator_customer_summary() to authenticated;

create or replace function public.get_creator_booking_count(p_days integer default 30)
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*)
  from public.appointments as appointment
  where appointment.creator_id = auth.uid()
    and appointment.status = 'confirmed'
    and appointment.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 90)));
$$;

revoke all on function public.get_creator_booking_count(integer) from public, anon;
grant execute on function public.get_creator_booking_count(integer) to authenticated;

create table if not exists public.creator_storefront_analytics (
  creator_id uuid not null references auth.users (id) on delete cascade,
  event_type text not null check (event_type in ('page_view', 'content_click', 'social_click')),
  block_id text not null default '',
  event_date date not null,
  event_count integer not null default 0 check (event_count >= 0),
  primary key (creator_id, event_type, block_id, event_date)
);

alter table public.creator_storefront_analytics enable row level security;
create policy "Creators can read their own storefront analytics"
  on public.creator_storefront_analytics for select
  to authenticated
  using (auth.uid() = creator_id);

revoke all on table public.creator_storefront_analytics from public, anon, authenticated;
grant select on table public.creator_storefront_analytics to authenticated;

create or replace function public.record_creator_storefront_event(
  p_storefront_handle text,
  p_event_type text,
  p_block_id text default null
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
begin
  if p_event_type not in ('page_view', 'content_click', 'social_click')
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

  insert into public.creator_storefront_analytics (
    creator_id,
    event_type,
    block_id,
    event_date,
    event_count
  )
  values (
    v_creator_id,
    p_event_type,
    v_block_id,
    (now() at time zone 'UTC')::date,
    1
  )
  on conflict (creator_id, event_type, block_id, event_date)
  do update set event_count = public.creator_storefront_analytics.event_count + 1;
end;
$$;

revoke all on function public.record_creator_storefront_event(text, text, text) from public;
grant execute on function public.record_creator_storefront_event(text, text, text) to anon, authenticated;
