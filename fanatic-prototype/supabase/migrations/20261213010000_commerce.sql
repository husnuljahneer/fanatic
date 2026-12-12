-- Commerce: discount codes, order bumps, thank-you offers, paid Q&A ("Ask me"), GST invoices.
--
-- Money model (unchanged): one Razorpay order per checkout, one transfer of the creator's share.
-- An order bump is a CHILD ORDER ROW (orders.parent_order_id) so every offer sold keeps its own
-- row, title, block id, fee split and refund ledger: Income, CSV exports, contacts and analytics
-- stay per offer without UI changes. The parent row carries the Razorpay ids and
-- checkout_total_paise (parent + children); children never carry Razorpay ids (they are unique).
--
-- New write paths are service-role only (Edge Functions), except: creators manage their own
-- discount codes through RLS, save their tax profile and answer questions through RPCs.
-- Anonymous visitors get: preview_discount_code (failed attempts capped per creator),
-- get_checkout_options, and token-scoped reads for the manage page.
--
-- Blast radius:
--   * orders: check constraints relaxed (amount_paise >= 0, creator_amount_paise >= 0, block_type adds
--     'question'); new nullable columns. Old prepare_paid_order / fulfill_paid_order /
--     record_order_refund are untouched, so the previous Edge Functions keep working.
--   * ₹0 orders (100%-off codes) are status 'paid' with amount 0 and no Razorpay ids; the previous
--     Income view lists them as ₹0 sales.
--   * New AFTER UPDATE trigger on orders (erasure and full refunds cascade to questions,
--     invoices and redemptions).
--
-- Rollback (in this order): drop trigger orders_commerce_after_update; drop the functions created
-- below; drop tables order_invoices, creator_invoice_counters, creator_tax_profiles,
-- creator_questions, discount_redemptions, discount_code_attempts; drop the new orders columns;
-- drop discount_codes. Restoring the old orders checks requires deleting/archiving ₹0 and
-- 'question' orders first. Safe to re-run.

-- ---------------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------------

-- Price text from a published block ("499", "499.50") -> paise, or null.
create or replace function public.commerce_price_paise(p_price text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := trim(coalesce(p_price, ''));
begin
  if v_text !~ '^[0-9]{1,7}([.][0-9]{1,2})?$' then
    return null;
  end if;
  return round(v_text::numeric * 100)::integer;
end;
$$;

revoke all on function public.commerce_price_paise(text) from public, anon, authenticated;

-- GST state codes (01-38) plus 97 (Other Territory).
create or replace function public.commerce_valid_state_code(p_code text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_code ~ '^[0-9]{2}$' and (p_code::integer between 1 and 38 or p_code = '97'), false);
$$;

revoke all on function public.commerce_valid_state_code(text) from public, anon, authenticated;

-- GSTIN: 2-digit state + PAN (5 letters, 4 digits, 1 letter) + entity code + 'Z' + mod-36 check character.
create or replace function public.is_valid_gstin(p_gstin text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_chars constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  v_sum integer := 0;
  v_product integer;
  v_index integer;
begin
  if p_gstin is null or p_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
     or not public.commerce_valid_state_code(substr(p_gstin, 1, 2)) then
    return false;
  end if;
  for v_index in 1..14 loop
    v_product := (strpos(v_chars, substr(p_gstin, v_index, 1)) - 1) * (case when v_index % 2 = 0 then 2 else 1 end);
    v_sum := v_sum + (v_product / 36) + (v_product % 36);
  end loop;
  return substr(v_chars, ((36 - (v_sum % 36)) % 36) + 1, 1) = substr(p_gstin, 15, 1);
end;
$$;

revoke all on function public.is_valid_gstin(text) from public, anon;
grant execute on function public.is_valid_gstin(text) to authenticated, service_role;

-- Indian financial year (April-March, IST) of a timestamp: the starting calendar year.
create or replace function public.commerce_fy_start(p_at timestamptz)
returns integer
language sql
immutable
set search_path = ''
as $$
  select extract(year from (p_at at time zone 'Asia/Kolkata'))::integer
       - case when extract(month from (p_at at time zone 'Asia/Kolkata')) < 4 then 1 else 0 end;
$$;

revoke all on function public.commerce_fy_start(timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Orders: bumps, discounts, ₹0 orders, questions
-- ---------------------------------------------------------------------------

alter table public.orders drop constraint if exists orders_block_type_check;
alter table public.orders
  add constraint orders_block_type_check check (block_type in ('booking', 'download', 'webinar', 'question')) not valid;
alter table public.orders validate constraint orders_block_type_check;

-- ₹0 orders (100%-off codes) never reach Razorpay. Paid rows are still >= ₹1 because prices are.
alter table public.orders drop constraint if exists orders_amount_paise_check;
alter table public.orders
  add constraint orders_amount_paise_check check (amount_paise between 0 and 50000000) not valid;
alter table public.orders validate constraint orders_amount_paise_check;
alter table public.orders drop constraint if exists orders_creator_amount_paise_check;
alter table public.orders
  add constraint orders_creator_amount_paise_check check (creator_amount_paise >= 0) not valid;
alter table public.orders validate constraint orders_creator_amount_paise_check;

alter table public.orders
  add column if not exists parent_order_id uuid references public.orders (id),
  add column if not exists list_price_paise integer check (list_price_paise is null or list_price_paise between 0 and 50000000),
  add column if not exists discount_paise integer not null default 0 check (discount_paise between 0 and 50000000),
  add column if not exists discount_code_id uuid,
  add column if not exists discount_code text check (discount_code is null or discount_code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  add column if not exists buyer_state_code text check (buyer_state_code is null or buyer_state_code ~ '^[0-9]{2}$'),
  add column if not exists checkout_total_paise integer check (checkout_total_paise is null or checkout_total_paise between 0 and 100000000);

create index if not exists orders_parent_idx on public.orders (parent_order_id) where parent_order_id is not null;
create index if not exists orders_discount_code_idx on public.orders (discount_code_id) where discount_code_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Discount codes
-- ---------------------------------------------------------------------------

create table if not exists public.discount_codes (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  kind text not null check (kind in ('percent', 'fixed')),
  percent_off integer check (percent_off between 1 and 100),
  amount_off_paise integer check (amount_off_paise between 100 and 50000000),
  applies_to text not null default 'all' check (applies_to in ('all', 'blocks')),
  block_ids text[] not null default '{}' check (cardinality(block_ids) <= 100),
  max_redemptions integer check (max_redemptions is null or max_redemptions between 1 and 100000),
  once_per_email boolean not null default false,
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean not null default true,
  redemption_count integer not null default 0 check (redemption_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint discount_codes_value check (
    (kind = 'percent' and percent_off is not null and amount_off_paise is null)
    or (kind = 'fixed' and amount_off_paise is not null and percent_off is null)
  ),
  constraint discount_codes_window check (starts_at is null or ends_at is null or ends_at > starts_at),
  -- Free-making codes must be capped. Fixed codes that reach ₹0 on a cheaper offer are refused at checkout unless capped.
  constraint discount_codes_free_capped check (not (kind = 'percent' and percent_off = 100) or max_redemptions is not null),
  constraint discount_codes_scope check (applies_to = 'all' or cardinality(block_ids) >= 1)
);

create unique index if not exists discount_codes_creator_code_key on public.discount_codes (creator_id, code);

alter table public.orders drop constraint if exists orders_discount_code_id_fkey;
alter table public.orders
  add constraint orders_discount_code_id_fkey foreign key (discount_code_id) references public.discount_codes (id) on delete set null;

create or replace function public.normalize_discount_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.code := upper(trim(coalesce(new.code, '')));
  new.block_ids := coalesce((
    select array_agg(distinct trim(item)) from unnest(new.block_ids) as items(item)
    where char_length(trim(coalesce(item, ''))) between 1 and 80
  ), '{}');
  if tg_op = 'UPDATE' then
    new.creator_id := old.creator_id;
    new.updated_at := now();
  elsif (select count(*) from public.discount_codes where creator_id = new.creator_id) >= 200 then
    raise exception 'You can have at most 200 discount codes. Delete unused ones first.';
  end if;
  return new;
end;
$$;

drop trigger if exists discount_codes_normalize on public.discount_codes;
create trigger discount_codes_normalize before insert or update on public.discount_codes
  for each row execute function public.normalize_discount_code();

alter table public.discount_codes enable row level security;
drop policy if exists "Creators read their discount codes" on public.discount_codes;
create policy "Creators read their discount codes" on public.discount_codes
  for select to authenticated using (auth.uid() = creator_id);
drop policy if exists "Creators add discount codes" on public.discount_codes;
create policy "Creators add discount codes" on public.discount_codes
  for insert to authenticated with check (auth.uid() = creator_id and redemption_count = 0);
drop policy if exists "Creators edit their discount codes" on public.discount_codes;
create policy "Creators edit their discount codes" on public.discount_codes
  for update to authenticated using (auth.uid() = creator_id) with check (auth.uid() = creator_id);
-- Used codes are deactivated, not deleted: orders and redemptions keep pointing at them.
drop policy if exists "Creators delete unused discount codes" on public.discount_codes;
create policy "Creators delete unused discount codes" on public.discount_codes
  for delete to authenticated using (auth.uid() = creator_id and redemption_count = 0);

revoke all on table public.discount_codes from public, anon, authenticated;
grant select, delete on table public.discount_codes to authenticated;
grant insert (creator_id, code, kind, percent_off, amount_off_paise, applies_to, block_ids, max_redemptions, once_per_email, starts_at, ends_at, active)
  on table public.discount_codes to authenticated;
grant update (code, kind, percent_off, amount_off_paise, applies_to, block_ids, max_redemptions, once_per_email, starts_at, ends_at, active)
  on table public.discount_codes to authenticated;
grant all on table public.discount_codes to service_role;

-- One row per fulfilled order that used a code. Written only under a row lock on the code.
create table if not exists public.discount_redemptions (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.discount_codes (id) on delete cascade,
  creator_id uuid not null references auth.users (id) on delete cascade,
  order_id uuid not null unique references public.orders (id),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  discount_paise integer not null check (discount_paise >= 0),
  created_at timestamptz not null default now()
);
create index if not exists discount_redemptions_code_email_idx on public.discount_redemptions (code_id, lower(customer_email));

alter table public.discount_redemptions enable row level security;
drop policy if exists "Creators read their redemptions" on public.discount_redemptions;
create policy "Creators read their redemptions" on public.discount_redemptions
  for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.discount_redemptions from public, anon, authenticated;
grant select on table public.discount_redemptions to authenticated;
grant all on table public.discount_redemptions to service_role;

-- Failed code lookups per creator per 10-minute window (no IPs, no visitor ids).
create table if not exists public.discount_code_attempts (
  creator_id uuid not null references auth.users (id) on delete cascade,
  window_start timestamptz not null,
  failures integer not null default 0,
  primary key (creator_id, window_start)
);
alter table public.discount_code_attempts enable row level security;
revoke all on table public.discount_code_attempts from public, anon, authenticated;
grant all on table public.discount_code_attempts to service_role;

-- Effect of a code on a price. Mirrors applyDiscount in src/commerce.js.
-- A total between 1 and 99 paise is raised to ₹1 (Razorpay's minimum); only exactly ₹0 is free.
create or replace function public.commerce_code_discount(p_code public.discount_codes, p_price_paise integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_discount integer;
begin
  if p_code.id is null or p_price_paise is null or p_price_paise <= 0 then
    return 0;
  end if;
  v_discount := case when p_code.kind = 'percent'
                     then round(p_price_paise::numeric * p_code.percent_off / 100)::integer
                     else least(p_code.amount_off_paise, p_price_paise) end;
  v_discount := least(greatest(v_discount, 0), p_price_paise);
  if p_price_paise - v_discount between 1 and 99 then
    v_discount := p_price_paise - 100;
  end if;
  return greatest(v_discount, 0);
end;
$$;

revoke all on function public.commerce_code_discount(public.discount_codes, integer) from public, anon, authenticated;

-- Null when the code can be used on this offer now, else an internal reason (never shown to visitors).
create or replace function public.commerce_code_problem(p_code public.discount_codes, p_block_id text, p_price_paise integer, p_email text)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_code.id is null or not p_code.active then
    return 'unknown';
  end if;
  if (p_code.starts_at is not null and p_code.starts_at > now()) or (p_code.ends_at is not null and p_code.ends_at <= now()) then
    return 'expired';
  end if;
  if p_code.applies_to = 'blocks' and not (p_block_id = any (p_code.block_ids)) then
    return 'wrong_offer';
  end if;
  if p_code.max_redemptions is not null and p_code.redemption_count >= p_code.max_redemptions then
    return 'exhausted';
  end if;
  if p_price_paise - public.commerce_code_discount(p_code, p_price_paise) = 0 and p_code.max_redemptions is null then
    return 'uncapped_free';
  end if;
  if p_email is not null and p_code.once_per_email and exists (
    select 1 from public.discount_redemptions as r
    where r.code_id = p_code.id and lower(r.customer_email) = lower(p_email)
  ) then
    return 'used_by_email';
  end if;
  return null;
end;
$$;

revoke all on function public.commerce_code_problem(public.discount_codes, text, integer, text) from public, anon, authenticated;

-- The published, active, paid native offer a visitor can check out.
create or replace function public.commerce_published_offer(p_storefront_handle text, p_block_id text)
returns table (creator_id uuid, handle text, blocks jsonb, block jsonb, price_paise integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_variable
begin
  select storefront.id, storefront.published_handle, storefront.published_blocks
    into creator_id, handle, blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = lower(coalesce(p_storefront_handle, ''))
    and storefront.published = true;
  if creator_id is null then
    raise exception 'This creator page is not available.';
  end if;
  select entries.item into block
  from jsonb_array_elements(coalesce(blocks, '[]'::jsonb)) as entries(item)
  where entries.item->>'id' = p_block_id
    and entries.item->>'type' in ('booking', 'download', 'webinar', 'question')
    and entries.item->>'active' = 'true'
    and entries.item->>'access' = 'paid'
  limit 1;
  if block is null then
    raise exception 'This offer is not available.';
  end if;
  price_paise := public.commerce_price_paise(block->>'price');
  if price_paise is null or price_paise < 100 or price_paise > 50000000 then
    raise exception 'This offer does not have a valid price.';
  end if;
  return next;
end;
$$;

revoke all on function public.commerce_published_offer(text, text) from public, anon, authenticated;

-- Public: what a code would do to an offer. Unknown, expired, used-up and not-applicable codes all
-- get the same answer, and failures are capped per creator, so codes can't be enumerated cheaply.
-- Returns a row instead of raising so the failure count is kept.
create or replace function public.preview_discount_code(p_storefront_handle text, p_block_id text, p_code text)
returns table (valid boolean, message text, list_price_paise integer, discount_paise integer, total_paise integer, code text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_offer record;
  v_code text := upper(trim(coalesce(p_code, '')));
  v_row public.discount_codes;
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / 600) * 600);
  v_failures integer;
  v_discount integer;
begin
  select * into v_offer from public.commerce_published_offer(p_storefront_handle, p_block_id);

  select coalesce(sum(attempt.failures), 0) into v_failures
  from public.discount_code_attempts as attempt
  where attempt.creator_id = v_offer.creator_id and attempt.window_start >= v_window - interval '10 minutes';
  if v_failures >= 30 then
    return query select false, 'Too many code attempts on this page. Wait a few minutes and try again.', v_offer.price_paise, 0, v_offer.price_paise, null::text;
    return;
  end if;

  if v_code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$' then
    select * into v_row from public.discount_codes as dc where dc.creator_id = v_offer.creator_id and dc.code = v_code;
  end if;
  if public.commerce_code_problem(v_row, p_block_id, v_offer.price_paise, null) is not null then
    insert into public.discount_code_attempts as attempt (creator_id, window_start, failures)
    values (v_offer.creator_id, v_window, 1)
    on conflict (creator_id, window_start) do update set failures = attempt.failures + 1;
    delete from public.discount_code_attempts as attempt
    where attempt.creator_id = v_offer.creator_id and attempt.window_start < now() - interval '1 day';
    return query select false, 'This code isn''t valid for this offer.', v_offer.price_paise, 0, v_offer.price_paise, null::text;
    return;
  end if;

  v_discount := public.commerce_code_discount(v_row, v_offer.price_paise);
  return query select true,
    case when v_offer.price_paise = v_discount then 'Code applied: this offer is free.'
         when v_row.kind = 'percent' and v_offer.price_paise - v_discount > 100 then format('Code applied: %s%% off.', v_row.percent_off)
         else 'Code applied.' end,
    v_offer.price_paise, v_discount, v_offer.price_paise - v_discount, v_row.code;
end;
$$;

revoke all on function public.preview_discount_code(text, text, text) from public;
grant execute on function public.preview_discount_code(text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. GST: tax profiles, per-FY invoice counters, invoices
-- ---------------------------------------------------------------------------

create table if not exists public.creator_tax_profiles (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  gst_registered boolean not null default false,
  gstin text check (gstin is null or public.is_valid_gstin(gstin)),
  legal_name text check (legal_name is null or char_length(legal_name) between 2 and 120),
  address text check (address is null or char_length(address) between 5 and 400),
  state_code text check (state_code is null or public.commerce_valid_state_code(state_code)),
  invoice_prefix text not null default 'FAN' check (invoice_prefix ~ '^[A-Z0-9]{1,3}$'),
  sac_code text check (sac_code is null or sac_code ~ '^[0-9]{4,8}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint creator_tax_profiles_registered check (
    not gst_registered
    or (gstin is not null and legal_name is not null and address is not null and state_code is not null
        and substr(gstin, 1, 2) = state_code)
  )
);

alter table public.creator_tax_profiles enable row level security;
drop policy if exists "Creators read their tax profile" on public.creator_tax_profiles;
create policy "Creators read their tax profile" on public.creator_tax_profiles
  for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.creator_tax_profiles from public, anon, authenticated;
grant select on table public.creator_tax_profiles to authenticated;
grant all on table public.creator_tax_profiles to service_role;

drop trigger if exists creator_tax_profiles_touch_updated_at on public.creator_tax_profiles;
create trigger creator_tax_profiles_touch_updated_at before update on public.creator_tax_profiles
  for each row execute function public.touch_updated_at();

create or replace function public.save_creator_tax_profile(
  p_gst_registered boolean,
  p_gstin text,
  p_legal_name text,
  p_address text,
  p_state_code text,
  p_invoice_prefix text,
  p_sac_code text
)
returns public.creator_tax_profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_gstin text := nullif(upper(regexp_replace(coalesce(p_gstin, ''), '[[:space:]]', '', 'g')), '');
  v_name text := nullif(trim(coalesce(p_legal_name, '')), '');
  v_address text := nullif(trim(coalesce(p_address, '')), '');
  v_state text := nullif(trim(coalesce(p_state_code, '')), '');
  v_prefix text := coalesce(nullif(upper(trim(coalesce(p_invoice_prefix, ''))), ''), 'FAN');
  v_sac text := nullif(trim(coalesce(p_sac_code, '')), '');
  v_row public.creator_tax_profiles;
begin
  if v_uid is null then
    raise exception 'Sign in to save tax details.' using errcode = '42501';
  end if;
  if v_gstin is not null and not public.is_valid_gstin(v_gstin) then
    raise exception 'That GSTIN doesn''t look right. Check the 15 characters, including the last check character.';
  end if;
  if v_state is not null and not public.commerce_valid_state_code(v_state) then
    raise exception 'Choose your state.';
  end if;
  if v_name is not null and char_length(v_name) not between 2 and 120 then
    raise exception 'Enter your legal name (2 to 120 characters).';
  end if;
  if v_address is not null and char_length(v_address) not between 5 and 400 then
    raise exception 'Enter your registered address (5 to 400 characters).';
  end if;
  if v_prefix !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'Use 1 to 3 letters or digits for the invoice prefix.';
  end if;
  if v_sac is not null and v_sac !~ '^[0-9]{4,8}$' then
    raise exception 'The SAC code should be 4 to 8 digits, or leave it empty.';
  end if;
  if coalesce(p_gst_registered, false) then
    if v_gstin is null or v_name is null or v_address is null then
      raise exception 'Enter your GSTIN, legal name and registered address to issue GST invoices.';
    end if;
    v_state := coalesce(v_state, substr(v_gstin, 1, 2));
    if substr(v_gstin, 1, 2) <> v_state then
      raise exception 'Your GSTIN starts with state code %, but you chose %. They must match.', substr(v_gstin, 1, 2), v_state;
    end if;
  end if;

  insert into public.creator_tax_profiles as profile (creator_id, gst_registered, gstin, legal_name, address, state_code, invoice_prefix, sac_code)
  values (v_uid, coalesce(p_gst_registered, false), v_gstin, v_name, v_address, v_state, v_prefix, v_sac)
  on conflict (creator_id) do update
  set gst_registered = excluded.gst_registered, gstin = excluded.gstin, legal_name = excluded.legal_name,
      address = excluded.address, state_code = excluded.state_code, invoice_prefix = excluded.invoice_prefix,
      sac_code = excluded.sac_code
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function public.save_creator_tax_profile(boolean, text, text, text, text, text, text) from public, anon;
grant execute on function public.save_creator_tax_profile(boolean, text, text, text, text, text, text) to authenticated;

-- Gapless numbering: the counter row is locked and bumped in the fulfilment transaction.
create table if not exists public.creator_invoice_counters (
  creator_id uuid not null references auth.users (id) on delete cascade,
  fy_start integer not null check (fy_start between 2000 and 2999),
  last_number integer not null default 0 check (last_number >= 0),
  primary key (creator_id, fy_start)
);
alter table public.creator_invoice_counters enable row level security;
revoke all on table public.creator_invoice_counters from public, anon, authenticated;
grant all on table public.creator_invoice_counters to service_role;

create table if not exists public.order_invoices (
  id uuid primary key default gen_random_uuid(),
  -- Tax records outlive the creator account, like orders.
  creator_id uuid references auth.users (id) on delete set null,
  order_id uuid not null unique references public.orders (id),
  invoice_number text not null check (char_length(invoice_number) between 1 and 20),
  fy_start integer not null,
  sequence_number integer not null check (sequence_number >= 1),
  issued_at timestamptz not null default now(),
  supplier_gstin text not null,
  supplier_legal_name text not null,
  supplier_address text not null,
  supplier_state_code text not null,
  sac_code text,
  buyer_name text not null,
  buyer_email text not null,
  place_of_supply text not null check (place_of_supply ~ '^[0-9]{2}$'),
  tax_rate_bps integer not null default 1800 check (tax_rate_bps between 0 and 2800),
  taxable_paise integer not null check (taxable_paise >= 0),
  cgst_paise integer not null default 0 check (cgst_paise >= 0),
  sgst_paise integer not null default 0 check (sgst_paise >= 0),
  igst_paise integer not null default 0 check (igst_paise >= 0),
  total_paise integer not null check (total_paise > 0),
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  constraint order_invoices_sum check (taxable_paise + cgst_paise + sgst_paise + igst_paise = total_paise),
  constraint order_invoices_split check (igst_paise = 0 or (cgst_paise = 0 and sgst_paise = 0))
);
create unique index if not exists order_invoices_number_key on public.order_invoices (creator_id, fy_start, sequence_number);
create index if not exists order_invoices_creator_issued_idx on public.order_invoices (creator_id, issued_at desc);

alter table public.order_invoices enable row level security;
drop policy if exists "Creators read their invoices" on public.order_invoices;
create policy "Creators read their invoices" on public.order_invoices
  for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.order_invoices from public, anon, authenticated;
grant select on table public.order_invoices to authenticated;
grant all on table public.order_invoices to service_role;

-- GST-inclusive price -> taxable value + tax. Mirrors splitGst in src/commerce.js.
create or replace function public.commerce_split_gst(p_amount_paise integer, p_intra_state boolean, p_rate_bps integer default 1800)
returns table (taxable_paise integer, cgst_paise integer, sgst_paise integer, igst_paise integer)
language plpgsql
immutable
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_tax integer;
begin
  taxable_paise := round(p_amount_paise::numeric * 10000 / (10000 + p_rate_bps))::integer;
  v_tax := p_amount_paise - taxable_paise;
  if p_intra_state then
    cgst_paise := v_tax / 2;
    sgst_paise := v_tax - cgst_paise;
    igst_paise := 0;
  else
    cgst_paise := 0;
    sgst_paise := 0;
    igst_paise := v_tax;
  end if;
  return next;
end;
$$;

revoke all on function public.commerce_split_gst(integer, boolean, integer) from public, anon, authenticated;

-- Issues one invoice per paid checkout (parent + add-ons) when the creator is GST registered.
create or replace function public.commerce_issue_invoice(p_parent_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parent public.orders;
  v_profile public.creator_tax_profiles;
  v_fy integer;
  v_seq integer;
  v_place text;
  v_intra boolean;
  v_lines jsonb := '[]'::jsonb;
  v_line record;
  v_split record;
  v_taxable integer := 0;
  v_cgst integer := 0;
  v_sgst integer := 0;
  v_igst integer := 0;
  v_total integer := 0;
begin
  select * into v_parent from public.orders where id = p_parent_id;
  if v_parent.id is null or v_parent.creator_id is null or v_parent.parent_order_id is not null
     or exists (select 1 from public.order_invoices where order_id = p_parent_id) then
    return;
  end if;
  select * into v_profile from public.creator_tax_profiles where creator_id = v_parent.creator_id and gst_registered;
  if v_profile.creator_id is null then
    return;
  end if;

  v_place := coalesce(v_parent.buyer_state_code, v_profile.state_code);
  v_intra := v_place = v_profile.state_code;
  for v_line in
    select o.id, o.title, o.block_type, o.amount_paise
    from public.orders as o
    where (o.id = p_parent_id or o.parent_order_id = p_parent_id)
      and o.status in ('paid', 'partially_refunded') and o.fulfillment_status = 'fulfilled'
    order by o.parent_order_id nulls first, o.created_at
  loop
    select * into v_split from public.commerce_split_gst(v_line.amount_paise, v_intra, 1800);
    v_lines := v_lines || jsonb_build_object(
      'order_id', v_line.id, 'title', v_line.title, 'block_type', v_line.block_type,
      'amount_paise', v_line.amount_paise, 'taxable_paise', v_split.taxable_paise,
      'cgst_paise', v_split.cgst_paise, 'sgst_paise', v_split.sgst_paise, 'igst_paise', v_split.igst_paise
    );
    v_taxable := v_taxable + v_split.taxable_paise;
    v_cgst := v_cgst + v_split.cgst_paise;
    v_sgst := v_sgst + v_split.sgst_paise;
    v_igst := v_igst + v_split.igst_paise;
    v_total := v_total + v_line.amount_paise;
  end loop;
  if v_total <= 0 then
    return;
  end if;

  v_fy := public.commerce_fy_start(coalesce(v_parent.paid_at, now()));
  insert into public.creator_invoice_counters (creator_id, fy_start) values (v_parent.creator_id, v_fy)
  on conflict (creator_id, fy_start) do nothing;
  update public.creator_invoice_counters
  set last_number = last_number + 1
  where creator_id = v_parent.creator_id and fy_start = v_fy
  returning last_number into v_seq;

  insert into public.order_invoices (
    creator_id, order_id, invoice_number, fy_start, sequence_number, issued_at,
    supplier_gstin, supplier_legal_name, supplier_address, supplier_state_code, sac_code,
    buyer_name, buyer_email, place_of_supply, tax_rate_bps,
    taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, lines
  )
  values (
    v_parent.creator_id, p_parent_id,
    -- 16 characters at most (GST invoice rule): FAN/26-27/000123
    v_profile.invoice_prefix || '/' || lpad((v_fy % 100)::text, 2, '0') || '-' || lpad(((v_fy + 1) % 100)::text, 2, '0') || '/' || lpad(v_seq::text, 6, '0'),
    v_fy, v_seq, coalesce(v_parent.paid_at, now()),
    v_profile.gstin, v_profile.legal_name, v_profile.address, v_profile.state_code, v_profile.sac_code,
    v_parent.customer_name, v_parent.customer_email, v_place, 1800,
    v_taxable, v_cgst, v_sgst, v_igst, v_total, v_lines
  );
end;
$$;

revoke all on function public.commerce_issue_invoice(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Paid questions ("Ask me" / Priority DM)
-- ---------------------------------------------------------------------------

create table if not exists public.creator_questions (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  order_id uuid not null unique references public.orders (id),
  block_id text not null check (char_length(block_id) between 1 and 80),
  title text not null check (char_length(title) between 1 and 200),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  question text not null check (char_length(question) between 1 and 2000),
  answer text check (answer is null or char_length(answer) between 1 and 10000),
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'open', 'answered', 'refunded')),
  reply_window_hours integer not null check (reply_window_hours in (24, 48, 72, 168)),
  asked_at timestamptz,
  due_at timestamptz,
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists creator_questions_inbox_idx on public.creator_questions (creator_id, status, due_at);

drop trigger if exists creator_questions_touch_updated_at on public.creator_questions;
create trigger creator_questions_touch_updated_at before update on public.creator_questions
  for each row execute function public.touch_updated_at();

alter table public.creator_questions enable row level security;
drop policy if exists "Creators read their paid questions" on public.creator_questions;
create policy "Creators read their paid questions" on public.creator_questions
  for select to authenticated using (auth.uid() = creator_id and status <> 'awaiting_payment');
revoke all on table public.creator_questions from public, anon, authenticated;
grant select on table public.creator_questions to authenticated;
grant all on table public.creator_questions to service_role;

create or replace function public.commerce_reply_hours(p_value text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_value when '24h' then 24 when '72h' then 72 when '7d' then 168 else 48 end;
$$;

revoke all on function public.commerce_reply_hours(text) from public, anon, authenticated;

create or replace function public.answer_creator_question(p_question_id uuid, p_answer text)
returns public.creator_questions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_answer text := trim(coalesce(p_answer, ''));
  v_row public.creator_questions;
  v_first boolean;
  v_creator_name text;
begin
  if v_uid is null then
    raise exception 'Sign in to answer questions.' using errcode = '42501';
  end if;
  if char_length(v_answer) not between 1 and 10000 then
    raise exception 'Write an answer of up to 10,000 characters.';
  end if;
  select * into v_row from public.creator_questions where id = p_question_id and creator_id = v_uid for update;
  if v_row.id is null or v_row.status = 'awaiting_payment' then
    raise exception 'Question not found.';
  end if;
  v_first := v_row.answered_at is null;

  update public.creator_questions
  set answer = v_answer,
      status = case when status = 'refunded' then 'refunded' else 'answered' end,
      answered_at = coalesce(answered_at, now())
  where id = v_row.id
  returning * into v_row;

  -- Email contract owned by the email migration; skipped until it is applied.
  if v_first and to_regprocedure('public.enqueue_email(uuid,text,text,text,jsonb,text)') is not null then
    select coalesce(storefront.published_display_name, storefront.display_name, 'The creator') into v_creator_name
    from public.creator_storefronts as storefront where storefront.id = v_uid;
    perform public.enqueue_email(
      v_uid,
      'notice',
      v_row.customer_email,
      v_row.customer_name,
      jsonb_build_object(
        'subject', left(coalesce(v_creator_name, 'The creator') || ' answered your question', 150),
        'heading', 'Your answer is here',
        'lines', jsonb_build_array(
          left(coalesce(v_creator_name, 'The creator') || ' answered your question about ' || v_row.title || '.', 400),
          'You asked: ' || left(v_row.question, 600),
          v_row.answer,
          'You can read it again from the private manage link in your purchase confirmation.'
        ),
        'cta_label', null,
        'cta_url', null,
        'reply_to_creator', false
      ),
      'question-answered:' || v_row.id::text
    );
  end if;
  return v_row;
end;
$$;

revoke all on function public.answer_creator_question(uuid, text) from public, anon;
grant execute on function public.answer_creator_question(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Checkout (new path). prepare_paid_order stays for the previous create-checkout.
-- ---------------------------------------------------------------------------

-- The add-on a main offer points at: a paid download on the same page with a file.
create or replace function public.commerce_bump_for(p_creator_id uuid, p_blocks jsonb, p_block jsonb)
returns table (block_id text, title text, price_paise integer, list_price_paise integer, file_path text, file_name text)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_target jsonb;
begin
  if coalesce(p_block->>'bumpBlockId', '') = '' or p_block->>'bumpBlockId' = p_block->>'id' then
    return;
  end if;
  select entries.item into v_target
  from jsonb_array_elements(coalesce(p_blocks, '[]'::jsonb)) as entries(item)
  where entries.item->>'id' = p_block->>'bumpBlockId'
    and entries.item->>'type' = 'download'
    and entries.item->>'access' = 'paid'
  limit 1;
  if v_target is null or coalesce(v_target->>'filePath', '') !~ ('^' || p_creator_id::text || '/[A-Za-z0-9._-]{1,180}$') then
    return;
  end if;
  list_price_paise := public.commerce_price_paise(v_target->>'price');
  price_paise := coalesce(public.commerce_price_paise(nullif(trim(coalesce(p_block->>'bumpPrice', '')), '')), list_price_paise);
  if price_paise is null or price_paise < 100 or price_paise > 50000000 then
    return;
  end if;
  block_id := v_target->>'id';
  title := left(coalesce(nullif(trim(v_target->>'title'), ''), 'Add-on'), 200);
  file_path := v_target->>'filePath';
  file_name := left(regexp_replace(coalesce(v_target->>'fileName', 'download'), '[\r\n"]', '', 'g'), 180);
  return next;
end;
$$;

revoke all on function public.commerce_bump_for(uuid, jsonb, jsonb) from public, anon, authenticated;

-- Public: what the checkout form needs to show. Bumps are validated here so the browser only
-- offers add-ons that create-checkout will accept.
create or replace function public.get_checkout_options(p_storefront_handle text, p_block_id text)
returns table (
  gst_registered boolean,
  creator_state_code text,
  accepts_codes boolean,
  bump_block_id text,
  bump_title text,
  bump_price_paise integer,
  bump_list_price_paise integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_offer record;
  v_bump record;
begin
  select * into v_offer from public.commerce_published_offer(p_storefront_handle, p_block_id);
  select coalesce(profile.gst_registered, false), case when profile.gst_registered then profile.state_code end
    into gst_registered, creator_state_code
  from public.creator_tax_profiles as profile where profile.creator_id = v_offer.creator_id;
  gst_registered := coalesce(gst_registered, false);
  accepts_codes := exists (
    select 1 from public.discount_codes as dc
    where dc.creator_id = v_offer.creator_id
      and public.commerce_code_problem(dc, p_block_id, v_offer.price_paise, null) is null
  );
  select * into v_bump from public.commerce_bump_for(v_offer.creator_id, v_offer.blocks, v_offer.block);
  bump_block_id := v_bump.block_id;
  bump_title := v_bump.title;
  bump_price_paise := v_bump.price_paise;
  bump_list_price_paise := v_bump.list_price_paise;
  return next;
end;
$$;

revoke all on function public.get_checkout_options(text, text) from public;
grant execute on function public.get_checkout_options(text, text) to anon, authenticated, service_role;

create or replace function public.prepare_checkout(
  p_storefront_handle text,
  p_block_id text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_customer_note text,
  p_marketing_consent boolean,
  p_slot_start timestamptz,
  p_source text,
  p_fee_bps integer,
  p_discount_code text,
  p_include_bump boolean,
  p_buyer_state text,
  p_question text
)
returns table (
  order_id uuid,
  creator_id uuid,
  creator_handle text,
  block_type text,
  title text,
  total_paise integer,
  transfer_paise integer,
  linked_account_id text,
  discount_paise integer,
  bump_order_id uuid,
  bump_title text,
  is_free boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_offer record;
  v_type text;
  v_email text := lower(trim(coalesce(p_customer_email, '')));
  v_phone text := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[[:space:]-]', '', 'g'), '');
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_code_text text := upper(trim(coalesce(p_discount_code, '')));
  v_question text := trim(coalesce(p_question, ''));
  v_code public.discount_codes;
  v_problem text;
  v_discount integer := 0;
  v_amount integer;
  v_fee integer;
  v_bump_id text;
  v_bump_title text;
  v_bump_price integer;
  v_bump_list integer;
  v_bump_path text;
  v_bump_name text;
  v_bump_fee integer;
  v_total integer;
  v_account public.creator_payout_accounts;
  v_profile public.creator_tax_profiles;
  v_state text;
  v_appointment public.appointments;
  v_capacity integer;
  v_starts_at timestamptz;
  v_order public.orders;
  v_child public.orders;
begin
  if p_fee_bps is null or p_fee_bps not between 0 and 5000 then
    raise exception 'Platform fee is misconfigured.' using errcode = '22023';
  end if;
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(v_email) not between 3 and 254
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or (v_phone is not null and v_phone !~ '^[+]?[0-9]{8,15}$')
     or char_length(coalesce(p_customer_note, '')) > 500 then
    raise exception 'Enter a valid name, email, and phone number.';
  end if;

  select * into v_offer from public.commerce_published_offer(p_storefront_handle, p_block_id);
  v_type := v_offer.block->>'type';
  if v_type = 'question' and char_length(v_question) not between 1 and 2000 then
    raise exception 'Write your question (up to 2,000 characters).';
  end if;

  -- Discount (main offer only). Visitors reach this through create-checkout, which has already run
  -- preview_discount_code (and its failure cap) for the same code.
  if v_code_text <> '' then
    select * into v_code from public.discount_codes as dc where dc.creator_id = v_offer.creator_id and dc.code = v_code_text;
    v_problem := public.commerce_code_problem(v_code, p_block_id, v_offer.price_paise, v_email);
    if v_problem = 'used_by_email' then
      raise exception 'You''ve already used this code.';
    elsif v_problem is not null then
      raise exception 'This code isn''t valid for this offer.';
    end if;
    v_discount := public.commerce_code_discount(v_code, v_offer.price_paise);
  end if;
  v_amount := v_offer.price_paise - v_discount;
  v_fee := floor(v_amount::numeric * p_fee_bps / 10000)::integer;

  if coalesce(p_include_bump, false) then
    select bump.block_id, bump.title, bump.price_paise, bump.list_price_paise, bump.file_path, bump.file_name
      into v_bump_id, v_bump_title, v_bump_price, v_bump_list, v_bump_path, v_bump_name
    from public.commerce_bump_for(v_offer.creator_id, v_offer.blocks, v_offer.block) as bump;
    if v_bump_id is null then
      raise exception 'This add-on is no longer available. Untick it to continue.';
    end if;
    v_bump_fee := floor(v_bump_price::numeric * p_fee_bps / 10000)::integer;
  end if;
  v_total := v_amount + coalesce(v_bump_price, 0);

  select * into v_account from public.creator_payout_accounts as account where account.creator_id = v_offer.creator_id;
  if v_total > 0 and (v_account.status is distinct from 'activated' or v_account.razorpay_account_id is null) then
    raise exception 'This creator is not accepting payments right now.';
  end if;

  -- Abuse guards: same as prepare_paid_order, plus caps on free (₹0) checkouts, which skip Razorpay.
  if (select count(*) from public.orders as o
      where o.creator_id = v_offer.creator_id and lower(o.customer_email) = v_email
        and o.status = 'created' and o.created_at > now() - interval '30 minutes') >= 5 then
    raise exception 'Too many checkout attempts. Wait a few minutes and try again.';
  end if;
  if (select count(*) from public.orders as o
      where o.creator_id = v_offer.creator_id and o.status = 'created' and o.created_at > now() - interval '15 minutes') >= 30 then
    raise exception 'This creator is getting a lot of checkouts right now. Try again in a few minutes.';
  end if;
  if v_total = 0 then
    if (select count(*) from public.orders as o
        where o.creator_id = v_offer.creator_id and o.checkout_total_paise = 0 and o.created_at > now() - interval '1 hour') >= 60
       or (select count(*) from public.orders as o
           where o.creator_id = v_offer.creator_id and lower(o.customer_email) = v_email
             and o.checkout_total_paise = 0 and o.created_at > now() - interval '1 day') >= 5 then
      raise exception 'Too many free checkouts right now. Try again later.';
    end if;
  end if;

  -- Buyer's state decides CGST+SGST vs IGST; asked only when the creator issues GST invoices.
  select * into v_profile from public.creator_tax_profiles as profile
  where profile.creator_id = v_offer.creator_id and profile.gst_registered;
  if v_profile.creator_id is not null then
    v_state := nullif(trim(coalesce(p_buyer_state, '')), '');
    if v_state is not null and not public.commerce_valid_state_code(v_state) then
      raise exception 'Choose a valid state.';
    end if;
    v_state := coalesce(v_state, v_profile.state_code);
  end if;

  if v_type = 'booking' then
    v_appointment := public.reserve_creator_appointment(
      v_offer.handle, p_block_id, p_slot_start, p_customer_name, v_email, coalesce(p_customer_note, ''), true
    );
  elsif v_type = 'webinar' then
    begin
      v_starts_at := (v_offer.block->>'startsAt')::timestamptz;
    exception when others then
      raise exception 'This webinar start time is invalid.';
    end;
    if v_starts_at is null or v_starts_at <= now() then
      raise exception 'Registration for this webinar is closed.';
    end if;
    if not exists (select 1 from public.creator_webinar_details as d where d.creator_id = v_offer.creator_id and d.block_id = p_block_id) then
      raise exception 'The creator has not set a meeting link for this webinar.';
    end if;
    if exists (select 1 from public.creator_webinar_registrations as r
               where r.creator_id = v_offer.creator_id and r.block_id = p_block_id and r.customer_email = v_email) then
      raise exception 'You are already registered. Use the manage link from your confirmation to get the meeting link.';
    end if;
    v_capacity := public.jsonb_int_between(v_offer.block->'capacity', 1, 500, 0);
    if v_capacity = 0 or (select count(*) from public.creator_webinar_registrations as r
                          where r.creator_id = v_offer.creator_id and r.block_id = p_block_id) >= v_capacity then
      raise exception 'This webinar is full.';
    end if;
  elsif v_type = 'download' then
    if coalesce(v_offer.block->>'filePath', '') !~ ('^' || v_offer.creator_id::text || '/[A-Za-z0-9._-]{1,180}$') then
      raise exception 'The creator has not attached a valid file.';
    end if;
  end if;

  insert into public.orders (
    creator_id, creator_handle, block_id, block_type, title,
    amount_paise, platform_fee_paise, creator_amount_paise,
    customer_name, customer_email, customer_phone, customer_note, marketing_consent, source,
    appointment_id, file_path, file_name, linked_account_id,
    list_price_paise, discount_paise, discount_code_id, discount_code, buyer_state_code, checkout_total_paise
  )
  values (
    v_offer.creator_id, v_offer.handle, p_block_id, v_type,
    left(coalesce(nullif(trim(v_offer.block->>'title'), ''), 'Purchase'), 200),
    v_amount, v_fee, v_amount - v_fee,
    trim(p_customer_name), v_email, v_phone, coalesce(p_customer_note, ''), coalesce(p_marketing_consent, false), v_source,
    v_appointment.id,
    case when v_type = 'download' then v_offer.block->>'filePath' end,
    case when v_type = 'download' then left(regexp_replace(coalesce(v_offer.block->>'fileName', 'download'), '[\r\n"]', '', 'g'), 180) end,
    coalesce(v_account.razorpay_account_id, ''),
    v_offer.price_paise, v_discount, v_code.id, v_code.code, v_state, v_total
  )
  returning * into v_order;

  if v_bump_id is not null then
    insert into public.orders (
      creator_id, creator_handle, block_id, block_type, title,
      amount_paise, platform_fee_paise, creator_amount_paise,
      customer_name, customer_email, customer_phone, customer_note, marketing_consent, source,
      file_path, file_name, linked_account_id, parent_order_id, list_price_paise, discount_paise, buyer_state_code
    )
    values (
      v_offer.creator_id, v_offer.handle, v_bump_id, 'download', v_bump_title,
      v_bump_price, v_bump_fee, v_bump_price - v_bump_fee,
      trim(p_customer_name), v_email, v_phone, '', coalesce(p_marketing_consent, false), v_source,
      v_bump_path, v_bump_name, coalesce(v_account.razorpay_account_id, ''), v_order.id,
      coalesce(v_bump_list, v_bump_price), greatest(coalesce(v_bump_list, 0) - v_bump_price, 0), v_state
    )
    returning * into v_child;
  end if;

  if v_type = 'question' then
    -- Unpaid questions are personal data with no purpose: clear old abandoned ones.
    delete from public.creator_questions as q
    where q.creator_id = v_offer.creator_id and q.status = 'awaiting_payment' and q.created_at < now() - interval '2 days';
    insert into public.creator_questions (creator_id, order_id, block_id, title, customer_name, customer_email, question, reply_window_hours)
    values (v_offer.creator_id, v_order.id, p_block_id, v_order.title, v_order.customer_name, v_email, v_question,
            public.commerce_reply_hours(v_offer.block->>'replyWindow'));
  end if;

  order_id := v_order.id;
  creator_id := v_order.creator_id;
  creator_handle := v_order.creator_handle;
  block_type := v_order.block_type;
  title := v_order.title;
  total_paise := v_total;
  transfer_paise := v_order.creator_amount_paise + coalesce(v_child.creator_amount_paise, 0);
  linked_account_id := v_order.linked_account_id;
  discount_paise := v_discount;
  bump_order_id := v_child.id;
  bump_title := v_child.title;
  is_free := v_total = 0;
  return next;
end;
$$;

revoke all on function public.prepare_checkout(text, text, text, text, text, text, boolean, timestamptz, text, integer, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.prepare_checkout(text, text, text, text, text, text, boolean, timestamptz, text, integer, text, boolean, text, text) to service_role;

-- Razorpay order creation failed: release the hold, the add-on and the unpaid question.
create or replace function public.abandon_checkout(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.abandon_paid_order(p_order_id);
  update public.orders set status = 'failed', fulfillment_status = 'failed', fulfillment_error = 'checkout_not_started'
  where parent_order_id = p_order_id and status = 'created';
  delete from public.creator_questions where order_id = p_order_id and status = 'awaiting_payment';
end;
$$;

revoke all on function public.abandon_checkout(uuid) from public, anon, authenticated;
grant execute on function public.abandon_checkout(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Fulfilment (new path)
-- ---------------------------------------------------------------------------

-- Delivers one order row. Caller holds the row lock; the row is 'paid' and 'pending'.
-- Booking and webinar logic matches fulfill_paid_order.
create or replace function public.commerce_fulfil_row(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_appointment public.appointments;
  v_registration public.creator_webinar_registrations;
  v_blocks jsonb;
  v_block jsonb;
  v_capacity integer;
  v_webinar_start timestamptz;
  v_question_id uuid;
  v_error text;
begin
  select * into v_order from public.orders as o where o.id = p_order_id;
  if v_order.id is null or v_order.fulfillment_status <> 'pending' or v_order.status <> 'paid' then
    return;
  end if;

  if v_order.creator_id is null then
    v_error := 'creator_unavailable';
  elsif v_order.block_type = 'booking' then
    select * into v_appointment from public.appointments as a where a.id = v_order.appointment_id for update;
    if v_appointment.id is null then
      v_error := 'booking_missing';
    else
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext(v_appointment.creator_id::text),
        pg_catalog.hashtext(((v_appointment.starts_at at time zone v_appointment.timezone)::date)::text)
      );
      if v_appointment.status = 'confirmed' then
        null;
      elsif v_appointment.status in ('pending_payment', 'expired')
            and v_appointment.starts_at > now()
            and not exists (
              select 1 from public.appointments as other
              where other.creator_id = v_appointment.creator_id
                and other.id <> v_appointment.id
                and (other.status = 'confirmed' or (other.status = 'pending_payment' and other.hold_expires_at > now()))
                and other.starts_at < v_appointment.ends_at
                and other.ends_at > v_appointment.starts_at
            ) then
        update public.appointments as a
        set status = 'confirmed', is_paid = true, hold_expires_at = null
        where a.id = v_appointment.id;
      else
        v_error := 'slot_unavailable';
      end if;
    end if;
  elsif v_order.block_type = 'webinar' then
    select storefront.published_blocks into v_blocks
    from public.creator_storefronts as storefront where storefront.id = v_order.creator_id;
    select item into v_block
    from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
    where item->>'id' = v_order.block_id and item->>'type' = 'webinar'
    limit 1;
    begin
      v_webinar_start := (v_block->>'startsAt')::timestamptz;
    exception when others then
      v_webinar_start := null;
    end;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_order.creator_id::text), pg_catalog.hashtext(v_order.block_id));
    select * into v_registration from public.creator_webinar_registrations as r
    where r.creator_id = v_order.creator_id and r.block_id = v_order.block_id and r.customer_email = lower(v_order.customer_email);
    if v_registration.id is null then
      v_capacity := public.jsonb_int_between(v_block->'capacity', 1, 500, 0);
      if v_block is null or v_webinar_start is null then
        v_error := 'offer_unavailable';
      elsif v_webinar_start <= now() then
        v_error := 'webinar_started';
      elsif (select count(*) from public.creator_webinar_registrations as r
             where r.creator_id = v_order.creator_id and r.block_id = v_order.block_id) >= v_capacity then
        v_error := 'webinar_full';
      else
        insert into public.creator_webinar_registrations (creator_id, block_id, customer_name, customer_email, marketing_consent, starts_at)
        values (v_order.creator_id, v_order.block_id, v_order.customer_name, lower(v_order.customer_email), v_order.marketing_consent, v_webinar_start)
        returning * into v_registration;
        insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
        values (v_order.creator_id, 'webinar_registration', v_order.block_id, (now() at time zone 'UTC')::date, 1, v_order.source)
        on conflict (creator_id, event_type, block_id, event_date, source)
        do update set event_count = public.creator_storefront_analytics.event_count + 1;
      end if;
    end if;
  elsif v_order.block_type = 'question' then
    update public.creator_questions as q
    set status = 'open', asked_at = now(), due_at = now() + make_interval(hours => q.reply_window_hours)
    where q.order_id = v_order.id and q.status = 'awaiting_payment'
    returning q.id into v_question_id;
    if v_question_id is null and not exists (select 1 from public.creator_questions as q where q.order_id = v_order.id and q.status <> 'awaiting_payment') then
      v_error := 'offer_unavailable';
    end if;
  end if;

  update public.orders as o
  set fulfillment_status = case when v_error is null then 'fulfilled' else 'failed' end,
      fulfillment_error = v_error,
      registration_id = coalesce(v_registration.id, o.registration_id)
  where o.id = v_order.id;
end;
$$;

revoke all on function public.commerce_fulfil_row(uuid) from public, anon, authenticated;

create or replace function public.commerce_record_purchase_event(p_order public.orders)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
  select p_order.creator_id, 'purchase', p_order.block_id, (now() at time zone 'UTC')::date, 1, p_order.source
  where p_order.creator_id is not null
  on conflict (creator_id, event_type, block_id, event_date, source)
  do update set event_count = public.creator_storefront_analytics.event_count + 1;
$$;

revoke all on function public.commerce_record_purchase_event(public.orders) from public, anon, authenticated;

-- Counts a redemption once per order, under the code's row lock (serialises concurrent redemptions).
create or replace function public.commerce_count_redemption(p_order public.orders)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_order.discount_code_id is null or exists (select 1 from public.discount_redemptions where order_id = p_order.id) then
    return;
  end if;
  perform 1 from public.discount_codes where id = p_order.discount_code_id for update;
  if not found or exists (select 1 from public.discount_redemptions where order_id = p_order.id) then
    return;
  end if;
  insert into public.discount_redemptions (code_id, creator_id, order_id, customer_email, discount_paise)
  values (p_order.discount_code_id, p_order.creator_id, p_order.id, lower(p_order.customer_email), p_order.discount_paise);
  update public.discount_codes set redemption_count = redemption_count + 1 where id = p_order.discount_code_id;
end;
$$;

revoke all on function public.commerce_count_redemption(public.orders) from public, anon, authenticated;

-- What the buyer's confirmation needs. Shape shared by fulfill_checkout and fulfill_free_checkout.
create or replace function public.commerce_checkout_result(p_order_id uuid, p_duplicate boolean default false)
returns table (
  order_id uuid,
  block_type text,
  fulfillment_status text,
  fulfillment_error text,
  manage_token text,
  appointment_id uuid,
  registration_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  meeting_url text,
  location text,
  file_path text,
  file_name text,
  needs_refund boolean,
  total_paise integer,
  bump_order_id uuid,
  bump_title text,
  question_id uuid,
  reply_due_at timestamptz,
  thank_you_block_id text,
  thank_you_code text,
  invoice_number text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_order public.orders;
  v_child public.orders;
  v_appointment public.appointments;
  v_registration public.creator_webinar_registrations;
  v_block jsonb;
  v_target jsonb;
  v_blocks jsonb;
  v_code public.discount_codes;
  v_question public.creator_questions;
  v_total integer;
begin
  select * into v_order from public.orders as o where o.id = p_order_id;
  select * into v_child from public.orders as o where o.parent_order_id = v_order.id order by o.created_at limit 1;
  select coalesce(sum(o.amount_paise), 0)::integer into v_total from public.orders as o where o.id = v_order.id or o.parent_order_id = v_order.id;

  order_id := v_order.id;
  block_type := v_order.block_type;
  fulfillment_status := v_order.fulfillment_status;
  total_paise := v_total;
  if p_duplicate then
    fulfillment_error := 'duplicate_payment';
    manage_token := v_order.manage_token;
    needs_refund := true;
    return next;
    return;
  end if;
  fulfillment_error := v_order.fulfillment_error;

  if v_order.appointment_id is not null then
    select * into v_appointment from public.appointments as a where a.id = v_order.appointment_id;
  end if;
  if v_order.registration_id is not null then
    select * into v_registration from public.creator_webinar_registrations as r where r.id = v_order.registration_id;
  end if;
  if v_order.fulfillment_status = 'fulfilled' and v_order.creator_id is not null then
    select details.meeting_url, details.location into meeting_url, location
    from public.get_block_private_details(v_order.creator_id, v_order.block_id) as details;
  end if;

  manage_token := case
    when v_order.block_type = 'booking' and v_appointment.id is not null then v_appointment.manage_token
    when v_order.block_type = 'webinar' and v_registration.id is not null then v_registration.manage_token
    else v_order.manage_token end;
  appointment_id := v_appointment.id;
  registration_id := v_registration.id;
  starts_at := coalesce(v_appointment.starts_at, v_registration.starts_at);
  ends_at := v_appointment.ends_at;
  file_path := case when v_order.fulfillment_status = 'fulfilled' and v_order.status in ('paid', 'partially_refunded') then v_order.file_path end;
  file_name := v_order.file_name;
  needs_refund := v_order.fulfillment_status = 'failed' and v_order.status = 'paid' and v_total > 0;

  if v_child.id is not null and v_child.fulfillment_status = 'fulfilled' then
    bump_order_id := v_child.id;
    bump_title := v_child.title;
  end if;
  select * into v_question from public.creator_questions as q where q.order_id = v_order.id and q.status <> 'awaiting_payment';
  question_id := v_question.id;
  reply_due_at := v_question.due_at;
  select inv.invoice_number into invoice_number from public.order_invoices as inv where inv.order_id = v_order.id;

  -- Thank-you offer: display only. The code text is resolved here, so it never sits in public page data.
  if v_order.fulfillment_status = 'fulfilled' and v_order.creator_id is not null then
    select storefront.published_blocks into v_blocks from public.creator_storefronts as storefront where storefront.id = v_order.creator_id;
    select entries.item into v_block from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
    where entries.item->>'id' = v_order.block_id limit 1;
    if coalesce(v_block->>'thankYouBlockId', '') <> '' and v_block->>'thankYouBlockId' <> v_order.block_id then
      select entries.item into v_target from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
      where entries.item->>'id' = v_block->>'thankYouBlockId' and entries.item->>'active' = 'true' limit 1;
      if v_target is not null then
        thank_you_block_id := v_target->>'id';
        if coalesce(v_block->>'thankYouCodeId', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          select * into v_code from public.discount_codes as dc
          where dc.id = (v_block->>'thankYouCodeId')::uuid and dc.creator_id = v_order.creator_id;
          if v_target->>'access' = 'paid' and v_target->>'type' in ('booking', 'download', 'webinar', 'question')
             and public.commerce_code_problem(v_code, thank_you_block_id, coalesce(public.commerce_price_paise(v_target->>'price'), 0), null) is null then
            thank_you_code := v_code.code;
          end if;
        end if;
      end if;
    end if;
  end if;
  return next;
end;
$$;

revoke all on function public.commerce_checkout_result(uuid, boolean) from public, anon, authenticated;

-- Paid checkout (parent + add-ons, one Razorpay payment). Idempotent: verify-payment and the
-- webhook may both call it. Redemptions and invoices are recorded only when the main offer is delivered.
create or replace function public.fulfill_checkout(p_order_id uuid, p_payment_id text, p_amount_paise integer)
returns table (
  order_id uuid, block_type text, fulfillment_status text, fulfillment_error text, manage_token text,
  appointment_id uuid, registration_id uuid, starts_at timestamptz, ends_at timestamptz, meeting_url text,
  location text, file_path text, file_name text, needs_refund boolean, total_paise integer,
  bump_order_id uuid, bump_title text, question_id uuid, reply_due_at timestamptz,
  thank_you_block_id text, thank_you_code text, invoice_number text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_order public.orders;
  v_child public.orders;
  v_total integer;
begin
  if p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid payment id.' using errcode = '22023';
  end if;
  select * into v_order from public.orders as o where o.id = p_order_id and o.parent_order_id is null for update;
  if v_order.id is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if v_order.razorpay_payment_id is not null and v_order.razorpay_payment_id <> p_payment_id then
    -- A second successful payment for the same order: the caller refunds it.
    return query select * from public.commerce_checkout_result(v_order.id, true);
    return;
  end if;
  perform 1 from public.orders as o where o.parent_order_id = v_order.id order by o.id for update;
  select coalesce(sum(o.amount_paise), 0)::integer into v_total
  from public.orders as o where o.id = v_order.id or o.parent_order_id = v_order.id;
  if p_amount_paise is distinct from v_total or v_total < 100 then
    raise exception 'Payment amount does not match the order.' using errcode = '22023';
  end if;

  if v_order.status in ('created', 'failed') then
    update public.orders as o set status = 'paid', razorpay_payment_id = p_payment_id, paid_at = now()
    where o.id = v_order.id
    returning * into v_order;
    perform public.commerce_record_purchase_event(v_order);
    for v_child in
      update public.orders as o set status = 'paid', paid_at = now()
      where o.parent_order_id = v_order.id and o.status in ('created', 'failed')
      returning *
    loop
      perform public.commerce_record_purchase_event(v_child);
    end loop;
  end if;

  if v_order.status = 'paid' and v_order.fulfillment_status = 'pending' then
    perform public.commerce_fulfil_row(v_order.id);
    select * into v_order from public.orders as o where o.id = v_order.id;
    if v_order.fulfillment_status = 'fulfilled' then
      for v_child in
        select * from public.orders as o
        where o.parent_order_id = v_order.id and o.status = 'paid' and o.fulfillment_status = 'pending'
        order by o.created_at
      loop
        perform public.commerce_fulfil_row(v_child.id);
      end loop;
      perform public.commerce_count_redemption(v_order);
      perform public.commerce_issue_invoice(v_order.id);
    else
      update public.orders as o set fulfillment_status = 'failed', fulfillment_error = 'parent_failed'
      where o.parent_order_id = v_order.id and o.fulfillment_status = 'pending';
    end if;
  end if;

  return query select * from public.commerce_checkout_result(v_order.id, false);
end;
$$;

revoke all on function public.fulfill_checkout(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.fulfill_checkout(uuid, text, integer) to service_role;

-- ₹0 checkout (code covers the whole price): no Razorpay, no transfer, fee 0. The code is re-checked
-- under its row lock, so a capped code can never be redeemed more often than its cap.
create or replace function public.fulfill_free_checkout(p_order_id uuid)
returns table (
  order_id uuid, block_type text, fulfillment_status text, fulfillment_error text, manage_token text,
  appointment_id uuid, registration_id uuid, starts_at timestamptz, ends_at timestamptz, meeting_url text,
  location text, file_path text, file_name text, needs_refund boolean, total_paise integer,
  bump_order_id uuid, bump_title text, question_id uuid, reply_due_at timestamptz,
  thank_you_block_id text, thank_you_code text, invoice_number text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_order public.orders;
  v_code public.discount_codes;
  v_problem text;
begin
  select * into v_order from public.orders as o where o.id = p_order_id and o.parent_order_id is null for update;
  if v_order.id is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.orders as o where (o.id = v_order.id or o.parent_order_id = v_order.id) and o.amount_paise <> 0)
     or v_order.discount_code_id is null then
    raise exception 'This order needs payment.' using errcode = '22023';
  end if;
  if v_order.status <> 'created' then
    return query select * from public.commerce_checkout_result(v_order.id, false);
    return;
  end if;

  select * into v_code from public.discount_codes as dc where dc.id = v_order.discount_code_id for update;
  v_problem := public.commerce_code_problem(v_code, v_order.block_id, v_order.list_price_paise, v_order.customer_email);
  if v_problem is null and v_order.list_price_paise - public.commerce_code_discount(v_code, v_order.list_price_paise) <> 0 then
    v_problem := 'changed';
  end if;
  if v_problem is not null then
    perform public.abandon_checkout(v_order.id);
    update public.orders as o set fulfillment_error = 'discount_unavailable' where o.id = v_order.id;
    return query select * from public.commerce_checkout_result(v_order.id, false);
    return;
  end if;

  update public.orders as o set status = 'paid', paid_at = now() where o.id = v_order.id returning * into v_order;
  perform public.commerce_record_purchase_event(v_order);
  perform public.commerce_fulfil_row(v_order.id);
  select * into v_order from public.orders as o where o.id = v_order.id;
  if v_order.fulfillment_status = 'fulfilled' then
    perform public.commerce_count_redemption(v_order);
  else
    -- Nothing was charged, so nothing to refund: close the order and release what it held.
    update public.orders as o set status = 'failed' where o.id = v_order.id;
    update public.appointments as a set status = 'expired', hold_expires_at = now()
    where a.id = v_order.appointment_id and a.status = 'pending_payment';
    delete from public.creator_questions as q where q.order_id = v_order.id and q.status = 'awaiting_payment';
  end if;
  return query select * from public.commerce_checkout_result(v_order.id, false);
end;
$$;

revoke all on function public.fulfill_free_checkout(uuid) from public, anon, authenticated;
grant execute on function public.fulfill_free_checkout(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Refunds across a checkout (one payment, several rows)
-- ---------------------------------------------------------------------------

-- Applies a Razorpay refund to the given row first, then spills any remainder to the other rows of
-- the same checkout (a full-payment refund covers the add-on too). Idempotent per refund id across
-- the whole checkout. Uses record_order_refund per row, so its side effects (cancel booking,
-- drop registration) are unchanged.
create or replace function public.record_checkout_refund(p_order_id uuid, p_refund_id text, p_amount_paise integer)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.orders;
  v_root uuid;
  v_row public.orders;
  v_left integer := p_amount_paise;
  v_part integer;
begin
  if p_refund_id is null or p_refund_id !~ '^rfnd_[A-Za-z0-9]{6,40}$' or p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'Invalid refund.' using errcode = '22023';
  end if;
  select * into v_target from public.orders where id = p_order_id;
  if v_target.id is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_root := coalesce(v_target.parent_order_id, v_target.id);
  -- Same lock order as fulfill_checkout (parent, then add-ons by id) so the two never deadlock.
  perform 1 from public.orders as o where o.id = v_root for update;
  perform 1 from public.orders as o where o.parent_order_id = v_root order by o.id for update;
  if exists (select 1 from public.orders as o where (o.id = v_root or o.parent_order_id = v_root) and p_refund_id = any (o.razorpay_refund_ids)) then
    select * into v_target from public.orders where id = p_order_id;
    return v_target;
  end if;

  for v_row in
    select * from public.orders as o
    where o.id = v_root or o.parent_order_id = v_root
    order by (o.id = p_order_id) desc, o.parent_order_id nulls first, o.created_at
  loop
    exit when v_left <= 0;
    v_part := least(v_left, v_row.amount_paise - v_row.refunded_paise);
    if v_part > 0 then
      perform public.record_order_refund(v_row.id, p_refund_id, v_part);
      v_left := v_left - v_part;
    end if;
  end loop;
  if v_left = p_amount_paise then
    -- Nothing left to refund on any row: still keep the id so retries stay no-ops.
    perform public.record_order_refund(p_order_id, p_refund_id, p_amount_paise);
  end if;
  select * into v_target from public.orders where id = p_order_id;
  return v_target;
end;
$$;

revoke all on function public.record_checkout_refund(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.record_checkout_refund(uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Buyer's manage page (/m/<token>): add-ons, question and answer, invoice
-- ---------------------------------------------------------------------------

-- Token (order, booking or webinar registration) -> the checkout's parent order.
create or replace function public.commerce_token_root(p_token text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ref record;
  v_root uuid;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    return null;
  end if;
  if v_ref.record_type = 'order' then
    select coalesce(o.parent_order_id, o.id) into v_root from public.orders as o where o.id = v_ref.record_id;
  elsif v_ref.record_type = 'appointment' then
    select o.id into v_root from public.orders as o
    where o.appointment_id = v_ref.record_id and o.parent_order_id is null
    order by (o.status in ('paid', 'partially_refunded', 'refunded')) desc, o.created_at desc limit 1;
  elsif v_ref.record_type = 'webinar' then
    select o.id into v_root from public.orders as o
    where o.registration_id = v_ref.record_id and o.parent_order_id is null
    order by (o.status in ('paid', 'partially_refunded', 'refunded')) desc, o.created_at desc limit 1;
  end if;
  return v_root;
end;
$$;

revoke all on function public.commerce_token_root(text) from public, anon, authenticated;

create or replace function public.get_customer_order_items(p_token text)
returns table (
  order_id uuid,
  title text,
  block_type text,
  amount_paise integer,
  list_price_paise integer,
  discount_paise integer,
  discount_code text,
  refunded_paise integer,
  status text,
  is_addon boolean,
  can_download boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_root uuid := public.commerce_token_root(p_token);
begin
  if v_root is null then
    return;
  end if;
  return query
  select o.id, o.title, o.block_type, o.amount_paise, o.list_price_paise, o.discount_paise, o.discount_code, o.refunded_paise,
         case when o.status = 'paid' and o.fulfillment_status = 'failed' then 'refund_pending' else o.status end,
         o.parent_order_id is not null,
         o.block_type = 'download' and o.fulfillment_status = 'fulfilled' and o.status in ('paid', 'partially_refunded') and o.file_path is not null
  from public.orders as o
  where (o.id = v_root or o.parent_order_id = v_root)
    and o.erased_at is null
    and o.status in ('paid', 'partially_refunded', 'refunded')
  order by o.parent_order_id nulls first, o.created_at;
end;
$$;

revoke all on function public.get_customer_order_items(text) from public;
grant execute on function public.get_customer_order_items(text) to anon, authenticated;

create or replace function public.get_customer_question(p_token text)
returns table (
  question_id uuid,
  title text,
  question text,
  answer text,
  status text,
  asked_at timestamptz,
  due_at timestamptz,
  answered_at timestamptz,
  reply_window_hours integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_root uuid := public.commerce_token_root(p_token);
begin
  if v_root is null then
    return;
  end if;
  return query
  select q.id, q.title, q.question, q.answer, q.status, q.asked_at, q.due_at, q.answered_at, q.reply_window_hours
  from public.creator_questions as q
  where q.order_id = v_root and q.status <> 'awaiting_payment';
end;
$$;

revoke all on function public.get_customer_question(text) from public;
grant execute on function public.get_customer_question(text) to anon, authenticated;

create or replace function public.get_customer_invoice(p_token text)
returns table (
  invoice_number text,
  issued_at timestamptz,
  supplier_gstin text,
  supplier_legal_name text,
  supplier_address text,
  supplier_state_code text,
  sac_code text,
  buyer_name text,
  place_of_supply text,
  tax_rate_bps integer,
  taxable_paise integer,
  cgst_paise integer,
  sgst_paise integer,
  igst_paise integer,
  total_paise integer,
  lines jsonb,
  refunded_paise integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_root uuid := public.commerce_token_root(p_token);
begin
  if v_root is null then
    return;
  end if;
  return query
  select inv.invoice_number, inv.issued_at, inv.supplier_gstin, inv.supplier_legal_name, inv.supplier_address,
         inv.supplier_state_code, inv.sac_code, inv.buyer_name, inv.place_of_supply, inv.tax_rate_bps,
         inv.taxable_paise, inv.cgst_paise, inv.sgst_paise, inv.igst_paise, inv.total_paise, inv.lines,
         (select coalesce(sum(o.refunded_paise), 0)::integer from public.orders as o where o.id = v_root or o.parent_order_id = v_root)
  from public.order_invoices as inv
  where inv.order_id = v_root;
end;
$$;

revoke all on function public.get_customer_invoice(text) from public;
grant execute on function public.get_customer_invoice(text) to anon, authenticated;

-- order-access: the file of one download in the checkout the token belongs to (service role only).
create or replace function public.get_order_download(p_token text, p_order_id uuid)
returns table (file_path text, file_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_root uuid := public.commerce_token_root(p_token);
begin
  if v_root is null or p_order_id is null then
    return;
  end if;
  return query
  select o.file_path, o.file_name
  from public.orders as o
  where o.id = p_order_id
    and (o.id = v_root or o.parent_order_id = v_root)
    and o.erased_at is null
    and o.block_type = 'download'
    and o.status in ('paid', 'partially_refunded')
    and o.fulfillment_status = 'fulfilled'
    and o.file_path is not null;
end;
$$;

revoke all on function public.get_order_download(text, uuid) from public, anon, authenticated;
grant execute on function public.get_order_download(text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Erasure and full refunds cascade to commerce records
-- ---------------------------------------------------------------------------

create or replace function public.commerce_orders_after_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.erased_at is not null and old.erased_at is null then
    delete from public.creator_questions where order_id = new.id;
    update public.order_invoices set buyer_name = 'Erased customer', buyer_email = 'erased@invalid' where order_id = new.id;
    update public.discount_redemptions set customer_email = 'erased@invalid' where order_id = new.id;
  end if;
  if new.status = 'refunded' and old.status is distinct from 'refunded' then
    update public.creator_questions set status = 'refunded' where order_id = new.id and status = 'open';
  end if;
  return null;
end;
$$;

revoke all on function public.commerce_orders_after_update() from public, anon, authenticated;

drop trigger if exists orders_commerce_after_update on public.orders;
create trigger orders_commerce_after_update
  after update of erased_at, status on public.orders
  for each row
  when (new.erased_at is distinct from old.erased_at or new.status is distinct from old.status)
  execute function public.commerce_orders_after_update();
