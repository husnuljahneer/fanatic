-- Platform: custom domains, tracking pixels, media kit, and the public lookups the host
-- worker uses for link previews.
--
-- Blast radius: additive only. New tables (creator_custom_domains, creator_tracking_pixels,
-- creator_media_kits, platform_reserved_domains) and new functions. No existing table, column,
-- grant or function changes, so the previous frontend and Edge Functions keep working.
-- get_published_storefront is untouched: pixel IDs and media kits have their own RPCs.
--
-- Safe to re-run (create if not exists / create or replace / drop policy if exists).
--
-- Rollback (no other object depends on these):
--   drop function if exists public.get_media_kit_stats(text), public.get_published_media_kit(text),
--     public.unpublish_creator_media_kit(), public.publish_creator_media_kit(),
--     public.sanitize_media_kit(jsonb, uuid), public.media_kit_url(jsonb, text),
--     public.get_published_tracking_pixels(text), public.resolve_custom_domain(text),
--     public.record_custom_domain_check(uuid, text, boolean, text), public.claim_custom_domain_check(uuid),
--     public.remove_creator_custom_domain(), public.set_creator_custom_domain(text),
--     public.is_valid_custom_domain(text);
--   drop table if exists public.creator_media_kits, public.creator_tracking_pixels,
--     public.creator_custom_domains, public.platform_reserved_domains;
-- Roll the frontend back first: the new Settings panels and /k/<handle> read these objects
-- (they degrade to a "missing update" message if the objects are gone).

-- ---------------------------------------------------------------------------
-- 1. Custom domains
-- ---------------------------------------------------------------------------

-- Domains (and their subdomains) a creator may never connect. Operators add the platform's
-- own hosts here (see supabase/README.md, "Custom domains").
create table if not exists public.platform_reserved_domains (
  suffix text primary key check (suffix ~ '^[a-z0-9.-]{2,253}$' and suffix = lower(suffix)),
  note text not null default ''
);
alter table public.platform_reserved_domains enable row level security;
revoke all on table public.platform_reserved_domains from public, anon, authenticated;
grant all on table public.platform_reserved_domains to service_role;

insert into public.platform_reserved_domains (suffix, note) values
  ('fanatic.page', 'platform'),
  ('supabase.co', 'backend'),
  ('supabase.in', 'backend'),
  ('supabase.com', 'backend'),
  ('razorpay.com', 'payments'),
  ('example.com', 'RFC 2606'),
  ('example.net', 'RFC 2606'),
  ('example.org', 'RFC 2606'),
  ('localhost', 'RFC 6761'),
  ('local', 'mDNS'),
  ('internal', 'private use'),
  ('test', 'RFC 6761'),
  ('example', 'RFC 6761'),
  ('invalid', 'RFC 6761'),
  ('onion', 'RFC 7686'),
  ('arpa', 'infrastructure'),
  ('home', 'private use'),
  ('lan', 'private use'),
  ('corp', 'private use')
on conflict (suffix) do nothing;

-- Strict hostname check. Input must already be lower-case ASCII: the studio converts IDNs to
-- punycode (xn--) before sending. No IPs, no single labels, no ports, no trailing dot,
-- no reserved "ab--" labels except xn--, nothing under a reserved suffix.
create or replace function public.is_valid_custom_domain(p_domain text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_domain is null
     or char_length(p_domain) not between 4 and 253
     or p_domain <> lower(p_domain)
     or p_domain !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$'
     or p_domain ~ '(^|\.)(?!xn)[a-z0-9]{2}--' then
    return false;
  end if;
  return not exists (
    select 1
    from public.platform_reserved_domains as reserved
    where p_domain = reserved.suffix
       or right(p_domain, char_length(reserved.suffix) + 1) = '.' || reserved.suffix
  );
end;
$$;

revoke all on function public.is_valid_custom_domain(text) from public, anon, authenticated;
grant execute on function public.is_valid_custom_domain(text) to authenticated, service_role;

-- One domain per creator. Several creators may *claim* the same domain, but only one can have it
-- verified at a time: verification needs a TXT record only the DNS owner can add, so a squatter
-- can't lock a domain away from its owner. When a new account proves control, the old one loses it.
create table if not exists public.creator_custom_domains (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  domain text not null check (char_length(domain) between 4 and 253 and domain = lower(domain) and domain ~ '^[a-z0-9.-]+$'),
  verification_token text not null check (verification_token ~ '^fanatic-verify-[0-9a-f]{32}$'),
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists creator_custom_domains_verified_key
  on public.creator_custom_domains (domain)
  where verified_at is not null;
create index if not exists creator_custom_domains_domain_idx
  on public.creator_custom_domains (domain);

alter table public.creator_custom_domains enable row level security;
drop policy if exists "Creators read their custom domain" on public.creator_custom_domains;
create policy "Creators read their custom domain"
  on public.creator_custom_domains for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_custom_domains from public, anon, authenticated;
grant select on table public.creator_custom_domains to authenticated;
grant all on table public.creator_custom_domains to service_role;

drop trigger if exists creator_custom_domains_touch_updated_at on public.creator_custom_domains;
create trigger creator_custom_domains_touch_updated_at before update on public.creator_custom_domains
  for each row execute function public.touch_updated_at();

create or replace function public.set_creator_custom_domain(p_domain text)
returns public.creator_custom_domains
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid := auth.uid();
  v_domain text := rtrim(lower(btrim(coalesce(p_domain, ''))), '.');
  v_row public.creator_custom_domains;
begin
  if v_creator_id is null then
    raise exception 'Sign in to connect a domain.' using errcode = '42501';
  end if;
  if not public.is_valid_custom_domain(v_domain) then
    raise exception 'Enter a domain you own, like links.yourname.in (no https:// or paths).';
  end if;
  if exists (
    select 1 from public.creator_custom_domains as other
    where other.domain = v_domain and other.creator_id <> v_creator_id and other.verified_at is not null
  ) then
    raise exception 'That domain is connected to another Fanatic page. Remove it there first, or verify it here to move it.';
  end if;

  select * into v_row from public.creator_custom_domains as current_row
  where current_row.creator_id = v_creator_id
  for update;

  if found and v_row.domain = v_domain then
    return v_row;
  end if;
  if found and v_row.updated_at > now() - interval '5 seconds' then
    raise exception 'Wait a few seconds before changing the domain again.';
  end if;

  insert into public.creator_custom_domains as stored (creator_id, domain, verification_token)
  values (v_creator_id, v_domain, 'fanatic-verify-' || replace(gen_random_uuid()::text, '-', ''))
  on conflict (creator_id) do update
    set domain = excluded.domain,
        verification_token = excluded.verification_token,
        verified_at = null,
        last_checked_at = null,
        last_error = null
  returning stored.* into v_row;
  return v_row;
end;
$$;

revoke all on function public.set_creator_custom_domain(text) from public, anon, authenticated;
grant execute on function public.set_creator_custom_domain(text) to authenticated;

create or replace function public.remove_creator_custom_domain()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to remove a domain.' using errcode = '42501';
  end if;
  delete from public.creator_custom_domains as stored where stored.creator_id = auth.uid();
end;
$$;

revoke all on function public.remove_creator_custom_domain() from public, anon, authenticated;
grant execute on function public.remove_creator_custom_domain() to authenticated;

-- verify-domain (service role): returns what to look up, at most once every 10 seconds per creator.
create or replace function public.claim_custom_domain_check(p_creator_id uuid)
returns table (domain text, verification_token text, verified_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.creator_custom_domains;
begin
  select * into v_row from public.creator_custom_domains as stored
  where stored.creator_id = p_creator_id
  for update;
  if not found then
    raise exception 'Add a domain first.';
  end if;
  if v_row.last_checked_at > now() - interval '10 seconds' then
    raise exception 'Wait a few seconds before checking again.';
  end if;
  update public.creator_custom_domains as stored
  set last_checked_at = now()
  where stored.creator_id = p_creator_id;
  return query select v_row.domain, v_row.verification_token, v_row.verified_at;
end;
$$;

revoke all on function public.claim_custom_domain_check(uuid) from public, anon, authenticated;
grant execute on function public.claim_custom_domain_check(uuid) to service_role;

-- verify-domain (service role): records a DNS check. Ignored if the creator changed the domain
-- meanwhile. A failed re-check of a verified domain keeps it verified (a DNS blip must not take a
-- live page down); proving control from another account moves the domain to that account.
create or replace function public.record_custom_domain_check(
  p_creator_id uuid,
  p_domain text,
  p_verified boolean,
  p_error text default null
)
returns public.creator_custom_domains
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.creator_custom_domains;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('custom-domain:' || coalesce(p_domain, '')));

  select * into v_row from public.creator_custom_domains as stored
  where stored.creator_id = p_creator_id and stored.domain = p_domain
  for update;
  if not found then
    return null;
  end if;

  if coalesce(p_verified, false) then
    update public.creator_custom_domains as other
    set verified_at = null,
        last_error = 'Verified by another Fanatic account.'
    where other.domain = p_domain
      and other.creator_id <> p_creator_id
      and other.verified_at is not null;

    update public.creator_custom_domains as stored
    set verified_at = coalesce(stored.verified_at, now()),
        last_error = null
    where stored.creator_id = p_creator_id
    returning stored.* into v_row;
  else
    update public.creator_custom_domains as stored
    set last_error = left(coalesce(nullif(btrim(p_error), ''), 'The TXT record was not found.'), 200)
    where stored.creator_id = p_creator_id
    returning stored.* into v_row;
  end if;
  return v_row;
end;
$$;

revoke all on function public.record_custom_domain_check(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.record_custom_domain_check(uuid, text, boolean, text) to service_role;

-- Host worker: Host header -> published handle. Verified domains of published pages only.
create or replace function public.resolve_custom_domain(p_host text)
returns table (handle text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_host text := rtrim(lower(left(coalesce(p_host, ''), 253)), '.');
begin
  if v_host !~ '^[a-z0-9.-]{4,253}$' then
    return;
  end if;
  return query
    select storefront.published_handle
    from public.creator_custom_domains as stored
    join public.creator_storefronts as storefront
      on storefront.id = stored.creator_id
     and storefront.published = true
     and storefront.published_handle is not null
    where stored.domain = v_host
      and stored.verified_at is not null
    limit 1;
end;
$$;

revoke all on function public.resolve_custom_domain(text) from public, anon, authenticated;
grant execute on function public.resolve_custom_domain(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tracking pixels (Meta Pixel, GA4). Loaded on public pages only after visitor consent.
-- ---------------------------------------------------------------------------

create table if not exists public.creator_tracking_pixels (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  meta_pixel_id text check (meta_pixel_id is null or meta_pixel_id ~ '^[0-9]{15,16}$'),
  ga4_measurement_id text check (ga4_measurement_id is null or ga4_measurement_id ~ '^G-[A-Z0-9]{6,15}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.creator_tracking_pixels enable row level security;
drop policy if exists "Creators read their tracking pixels" on public.creator_tracking_pixels;
create policy "Creators read their tracking pixels"
  on public.creator_tracking_pixels for select to authenticated
  using (auth.uid() = creator_id);
drop policy if exists "Creators add their tracking pixels" on public.creator_tracking_pixels;
create policy "Creators add their tracking pixels"
  on public.creator_tracking_pixels for insert to authenticated
  with check (auth.uid() = creator_id);
drop policy if exists "Creators update their tracking pixels" on public.creator_tracking_pixels;
create policy "Creators update their tracking pixels"
  on public.creator_tracking_pixels for update to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);
drop policy if exists "Creators remove their tracking pixels" on public.creator_tracking_pixels;
create policy "Creators remove their tracking pixels"
  on public.creator_tracking_pixels for delete to authenticated
  using (auth.uid() = creator_id);

revoke all on table public.creator_tracking_pixels from public, anon, authenticated;
grant select, delete on table public.creator_tracking_pixels to authenticated;
grant insert (creator_id, meta_pixel_id, ga4_measurement_id) on table public.creator_tracking_pixels to authenticated;
grant update (meta_pixel_id, ga4_measurement_id) on table public.creator_tracking_pixels to authenticated;
grant all on table public.creator_tracking_pixels to service_role;

drop trigger if exists creator_tracking_pixels_touch_updated_at on public.creator_tracking_pixels;
create trigger creator_tracking_pixels_touch_updated_at before update on public.creator_tracking_pixels
  for each row execute function public.touch_updated_at();

-- Public: pixel IDs of a published page (by current handle or an old alias). IDs are public by
-- nature (they ship in the page's scripts); nothing else about the creator is returned.
create or replace function public.get_published_tracking_pixels(p_storefront_handle text)
returns table (meta_pixel_id text, ga4_measurement_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select pixels.meta_pixel_id, pixels.ga4_measurement_id
  from public.creator_storefronts as storefront
  join public.creator_tracking_pixels as pixels on pixels.creator_id = storefront.id
  where storefront.published = true
    and (pixels.meta_pixel_id is not null or pixels.ga4_measurement_id is not null)
    and (
      storefront.published_handle = p_storefront_handle
      or exists (
        select 1 from public.creator_storefront_handle_aliases as alias
        where alias.handle = p_storefront_handle and alias.creator_id = storefront.id
      )
    )
  limit 1;
$$;

revoke all on function public.get_published_tracking_pixels(text) from public, anon, authenticated;
grant execute on function public.get_published_tracking_pixels(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Media kit (/k/<handle>): draft in `kit`, sanitised copy in `published_kit`.
-- ---------------------------------------------------------------------------

create table if not exists public.creator_media_kits (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  kit jsonb not null default '{}'::jsonb
    check (jsonb_typeof(kit) = 'object' and pg_catalog.octet_length(kit::text) <= 65536),
  published boolean not null default false,
  published_kit jsonb check (published_kit is null or jsonb_typeof(published_kit) = 'object'),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.creator_media_kits enable row level security;
drop policy if exists "Creators read their media kit" on public.creator_media_kits;
create policy "Creators read their media kit"
  on public.creator_media_kits for select to authenticated
  using (auth.uid() = creator_id);
drop policy if exists "Creators create their media kit" on public.creator_media_kits;
create policy "Creators create their media kit"
  on public.creator_media_kits for insert to authenticated
  with check (auth.uid() = creator_id);
drop policy if exists "Creators edit their media kit" on public.creator_media_kits;
create policy "Creators edit their media kit"
  on public.creator_media_kits for update to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);

-- Creators write the draft only; publishing goes through publish_creator_media_kit().
revoke all on table public.creator_media_kits from public, anon, authenticated;
grant select on table public.creator_media_kits to authenticated;
grant insert (creator_id, kit) on table public.creator_media_kits to authenticated;
grant update (kit) on table public.creator_media_kits to authenticated;
grant all on table public.creator_media_kits to service_role;

drop trigger if exists creator_media_kits_touch_updated_at on public.creator_media_kits;
create trigger creator_media_kits_touch_updated_at before update on public.creator_media_kits
  for each row execute function public.touch_updated_at();

-- An optional https link from a kit field. Raises with the field label when it isn't one.
create or replace function public.media_kit_url(p_value jsonb, p_label text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_url text := btrim(coalesce(p_value #>> '{}', ''));
begin
  if v_url = '' then
    return null;
  end if;
  if char_length(v_url) > 500 or v_url !~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]{1,5})?([/?#][^\s"<>\\]*)?$' then
    raise exception 'Use a full https:// link for %.', p_label;
  end if;
  return v_url;
end;
$$;

revoke all on function public.media_kit_url(jsonb, text) from public, anon, authenticated;

-- Builds the public copy of a kit from the draft: known fields only, trimmed, length-capped and
-- validated. Unknown keys are dropped, so nothing the browser adds reaches the public page.
create or replace function public.sanitize_media_kit(p_kit jsonb, p_creator_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kit jsonb := case when jsonb_typeof(p_kit) = 'object' then p_kit else '{}'::jsonb end;
  v_headline text := left(btrim(coalesce(v_kit->>'headline', '')), 120);
  v_platforms jsonb := '[]'::jsonb;
  v_collabs jsonb := '[]'::jsonb;
  v_packages jsonb := '[]'::jsonb;
  v_contact jsonb := jsonb_build_object('type', 'none');
  v_as_of text := btrim(coalesce(v_kit->>'asOf', ''));
  v_item jsonb;
  v_platform text;
  v_followers text;
  v_name text;
  v_price text;
  v_email text;
  v_block_id text;
  v_order constant text[] := array['instagram', 'youtube', 'tiktok', 'x', 'linkedin'];
begin
  if v_headline = '' then
    raise exception 'Add a headline before publishing your media kit.';
  end if;

  if jsonb_typeof(v_kit->'platforms') = 'array' then
    if jsonb_array_length(v_kit->'platforms') > 10 then
      raise exception 'Too many platforms in the media kit.';
    end if;
    foreach v_platform in array v_order loop
      select item into v_item
      from jsonb_array_elements(v_kit->'platforms') as entries(item)
      where jsonb_typeof(item) = 'object' and item->>'platform' = v_platform
      limit 1;
      continue when v_item is null;
      v_followers := btrim(coalesce(v_item->>'followers', ''));
      if v_followers = '' then
        v_item := null;
        continue;
      end if;
      if v_followers !~ '^[0-9]{1,10}$' or v_followers::bigint > 2000000000 then
        raise exception 'Enter follower counts as whole numbers.';
      end if;
      v_platforms := v_platforms || jsonb_build_object(
        'platform', v_platform,
        'followers', v_followers::bigint,
        'url', public.media_kit_url(v_item->'url', 'your ' || case v_platform
          when 'youtube' then 'YouTube' when 'tiktok' then 'TikTok' when 'x' then 'X'
          when 'linkedin' then 'LinkedIn' else 'Instagram' end || ' profile')
      );
      v_item := null;
    end loop;
  end if;

  if v_as_of <> '' then
    if v_as_of !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Use a valid "as of" date.';
    end if;
    begin
      if v_as_of::date > (now() at time zone 'UTC')::date + 1 or v_as_of::date < date '2000-01-01' then
        raise exception 'The "as of" date can''t be in the future.';
      end if;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'Use a valid "as of" date.';
    end;
  end if;

  if jsonb_typeof(v_kit->'collaborations') = 'array' then
    if jsonb_array_length(v_kit->'collaborations') > 20 then
      raise exception 'List up to 20 brand collaborations.';
    end if;
    for v_item in select item from jsonb_array_elements(v_kit->'collaborations') as entries(item) loop
      continue when jsonb_typeof(v_item) <> 'object';
      v_name := left(btrim(coalesce(v_item->>'name', '')), 80);
      continue when v_name = '';
      v_collabs := v_collabs || jsonb_build_object('name', v_name, 'url', public.media_kit_url(v_item->'url', v_name));
    end loop;
  end if;

  if jsonb_typeof(v_kit->'packages') = 'array' then
    if jsonb_array_length(v_kit->'packages') > 10 then
      raise exception 'List up to 10 packages.';
    end if;
    for v_item in select item from jsonb_array_elements(v_kit->'packages') as entries(item) loop
      continue when jsonb_typeof(v_item) <> 'object';
      v_name := left(btrim(coalesce(v_item->>'name', '')), 80);
      continue when v_name = '';
      v_price := btrim(coalesce(v_item->>'priceInr', ''));
      if v_price <> '' and (v_price !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' or v_price::numeric > 10000000) then
        raise exception 'Enter the rate for "%" in rupees, up to ₹1,00,00,000.', v_name;
      end if;
      v_packages := v_packages || jsonb_build_object(
        'name', v_name,
        'description', left(btrim(coalesce(v_item->>'description', '')), 300),
        'priceInr', case when v_price = '' then null else to_jsonb(v_price::numeric) end
      );
    end loop;
  end if;

  if v_kit->'contact'->>'type' = 'email' then
    v_email := lower(btrim(coalesce(v_kit->'contact'->>'email', '')));
    if char_length(v_email) > 254 or v_email !~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$' then
      raise exception 'Enter a valid contact email for brands.';
    end if;
    v_contact := jsonb_build_object('type', 'email', 'email', v_email);
  elsif v_kit->'contact'->>'type' = 'booking' then
    v_block_id := left(coalesce(v_kit->'contact'->>'blockId', ''), 80);
    if not exists (
      select 1
      from public.creator_storefronts as storefront,
           jsonb_array_elements(coalesce(storefront.published_blocks, '[]'::jsonb)) as entries(item)
      where storefront.id = p_creator_id
        and item->>'id' = v_block_id
        and item->>'type' = 'booking'
        and item->>'active' = 'true'
    ) then
      raise exception 'Publish the booking you chose for brand enquiries first.';
    end if;
    v_contact := jsonb_build_object('type', 'booking', 'blockId', v_block_id);
  end if;

  return jsonb_build_object(
    'headline', v_headline,
    'niche', left(btrim(coalesce(v_kit->>'niche', '')), 80),
    'audience', left(btrim(coalesce(v_kit->>'audience', '')), 600),
    'platforms', v_platforms,
    'asOf', nullif(v_as_of, ''),
    'collaborations', v_collabs,
    'packages', v_packages,
    'contact', v_contact,
    'showStats', coalesce((v_kit->'showStats') = 'true'::jsonb, false)
  );
end;
$$;

revoke all on function public.sanitize_media_kit(jsonb, uuid) from public, anon, authenticated;

create or replace function public.publish_creator_media_kit()
returns public.creator_media_kits
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid := auth.uid();
  v_row public.creator_media_kits;
begin
  if v_creator_id is null then
    raise exception 'Sign in to publish your media kit.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.creator_storefronts as storefront
    where storefront.id = v_creator_id and storefront.published = true
  ) then
    raise exception 'Publish your page first. The media kit lives at your page address.';
  end if;
  select * into v_row from public.creator_media_kits as stored
  where stored.creator_id = v_creator_id
  for update;
  if not found then
    raise exception 'Save your media kit before publishing.';
  end if;
  update public.creator_media_kits as stored
  set published_kit = public.sanitize_media_kit(stored.kit, v_creator_id),
      published = true,
      published_at = now()
  where stored.creator_id = v_creator_id
  returning stored.* into v_row;
  return v_row;
end;
$$;

revoke all on function public.publish_creator_media_kit() from public, anon, authenticated;
grant execute on function public.publish_creator_media_kit() to authenticated;

create or replace function public.unpublish_creator_media_kit()
returns public.creator_media_kits
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.creator_media_kits;
begin
  if auth.uid() is null then
    raise exception 'Sign in to update your media kit.' using errcode = '42501';
  end if;
  update public.creator_media_kits as stored
  set published = false
  where stored.creator_id = auth.uid()
  returning stored.* into v_row;
  if not found then
    raise exception 'You don''t have a media kit yet.';
  end if;
  return v_row;
end;
$$;

revoke all on function public.unpublish_creator_media_kit() from public, anon, authenticated;
grant execute on function public.unpublish_creator_media_kit() to authenticated;

-- Public: a published kit on a published page, by current handle or an old alias.
create or replace function public.get_published_media_kit(p_storefront_handle text)
returns table (
  handle text,
  display_name text,
  bio text,
  avatar_url text,
  accent text,
  kit jsonb,
  published_at timestamptz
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
    case when storefront.published_design->>'avatarUrl' ~ '^https://' then left(storefront.published_design->>'avatarUrl', 1000) end,
    case when storefront.published_design->>'accent' ~ '^#[0-9a-fA-F]{6}$' then storefront.published_design->>'accent' end,
    media_kit.published_kit,
    media_kit.published_at
  from public.creator_media_kits as media_kit
  join public.creator_storefronts as storefront
    on storefront.id = media_kit.creator_id
   and storefront.published = true
  where media_kit.published = true
    and media_kit.published_kit is not null
    and (
      storefront.published_handle = p_storefront_handle
      or exists (
        select 1 from public.creator_storefront_handle_aliases as alias
        where alias.handle = p_storefront_handle and alias.creator_id = storefront.id
      )
    )
  limit 1;
$$;

revoke all on function public.get_published_media_kit(text) from public, anon, authenticated;
grant execute on function public.get_published_media_kit(text) to anon, authenticated;

-- Public: 30-day totals for a published kit that opted in to showing stats. Two numbers only:
-- no daily series, sources or per-block breakdown.
create or replace function public.get_media_kit_stats(p_storefront_handle text)
returns table (page_views bigint, clicks bigint, period_days integer)
language sql
stable
security definer
set search_path = ''
as $$
  with target as (
    select storefront.id, coalesce(storefront.timezone, 'UTC') as timezone
    from public.creator_media_kits as media_kit
    join public.creator_storefronts as storefront
      on storefront.id = media_kit.creator_id
     and storefront.published = true
    where media_kit.published = true
      and media_kit.published_kit->'showStats' = 'true'::jsonb
      and (
        storefront.published_handle = p_storefront_handle
        or exists (
          select 1 from public.creator_storefront_handle_aliases as alias
          where alias.handle = p_storefront_handle and alias.creator_id = storefront.id
        )
      )
    limit 1
  )
  select
    coalesce(sum(analytics.event_count) filter (where analytics.event_type in ('page_view', 'landing_page_view')), 0)::bigint,
    coalesce(sum(analytics.event_count) filter (where analytics.event_type in ('content_click', 'social_click', 'landing_page_click')), 0)::bigint,
    30
  from target
  left join public.creator_storefront_analytics as analytics
    on analytics.creator_id = target.id
   and analytics.event_date >= (now() at time zone target.timezone)::date - 29
  group by target.id;
$$;

revoke all on function public.get_media_kit_stats(text) from public, anon, authenticated;
grant execute on function public.get_media_kit_stats(text) to anon, authenticated;
