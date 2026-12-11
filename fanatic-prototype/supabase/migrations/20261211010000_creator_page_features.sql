alter table public.creator_storefronts
  add column if not exists social_links jsonb not null default '[]'::jsonb
    check (jsonb_typeof(social_links) = 'array'),
  add column if not exists design jsonb not null default
    '{"background":"#f0e9de","text":"#243128","surface":"#fffdf9","accent":"#a46f54","font":"editorial","layout":"stack","buttonStyle":"card","corners":"soft","avatarUrl":""}'::jsonb
    check (jsonb_typeof(design) = 'object'),
  add column if not exists published_social_links jsonb
    check (published_social_links is null or jsonb_typeof(published_social_links) = 'array'),
  add column if not exists published_design jsonb
    check (published_design is null or jsonb_typeof(published_design) = 'object');

drop function if exists public.get_published_storefront(text);

create function public.get_published_storefront(p_storefront_handle text)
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
  where storefront.published_handle = p_storefront_handle
    and storefront.published = true;
$$;

revoke all on function public.get_published_storefront(text) from public;
grant execute on function public.get_published_storefront(text) to anon, authenticated;
