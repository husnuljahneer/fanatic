create table if not exists public.creator_storefronts (
  id uuid primary key references auth.users (id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  bio text not null default '' check (char_length(bio) <= 300),
  theme text not null default 'paper' check (theme in ('paper', 'ink')),
  blocks jsonb not null default '[]'::jsonb check (jsonb_typeof(blocks) = 'array'),
  published boolean not null default false,
  published_handle text,
  published_display_name text,
  published_bio text,
  published_theme text check (published_theme in ('paper', 'ink')),
  published_blocks jsonb check (published_blocks is null or jsonb_typeof(published_blocks) = 'array'),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists creator_storefronts_published_handle_idx
  on public.creator_storefronts (published_handle)
  where published = true;

alter table public.creator_storefronts enable row level security;

create policy "Creators can read their own storefront"
  on public.creator_storefronts for select
  to authenticated
  using (auth.uid() = id);

create policy "Creators can create their own storefront"
  on public.creator_storefronts for insert
  to authenticated
  with check (auth.uid() = id);

create policy "Creators can update their own storefront"
  on public.creator_storefronts for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.set_creator_storefront_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists creator_storefronts_updated_at on public.creator_storefronts;
create trigger creator_storefronts_updated_at
  before update on public.creator_storefronts
  for each row execute function public.set_creator_storefront_updated_at();

revoke all on table public.creator_storefronts from public, anon;
grant select, insert, update on public.creator_storefronts to authenticated;

create or replace function public.get_published_storefront(p_storefront_handle text)
returns table (
  handle text,
  display_name text,
  bio text,
  theme text,
  blocks jsonb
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
    storefront.published_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = p_storefront_handle
    and storefront.published = true;
$$;

revoke all on function public.get_published_storefront(text) from public;
grant execute on function public.get_published_storefront(text) to anon, authenticated;
