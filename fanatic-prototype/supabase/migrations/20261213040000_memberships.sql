-- Recurring memberships through Razorpay Subscriptions + Route.
--
-- Money flow: the member pays Fanatic's Razorpay account on a Razorpay Subscription. On every
-- successful charge (webhook subscription.charged) the Edge Function creates a Route transfer of the
-- creator's share from that payment (POST /v1/payments/{id}/transfers), at most once per payment
-- (membership_charges is keyed by the payment id and the transfer is claimed before it is created).
--
-- Private community link: a membership block's `communityUrl` is copied into membership_block_details
-- and stripped from published_blocks by a trigger on creator_storefronts, so it never reaches visitors.
-- It is shown only on the member page (/ms/<token>) while the membership is active (or retrying a renewal).
--
-- Contacts and erasure (DPDP):
--   * get_creator_contacts() is replaced with the same return type plus a 'membership' source.
--   * erase_contact_for_creator() is NOT replaced. Every membership anchors a creator_contact_profiles
--     row; erase_contact_for_creator already deletes that row last, and an AFTER DELETE trigger on it
--     anonymises the person's memberships for that creator (amounts and Razorpay ids are kept, like orders).
--     A direct delete of a profile row by the creator through the API (current_user = authenticated)
--     and account deletion cascades are ignored, so only real erasures anonymise members.
--   * Consent withdrawn on an order, lead or webinar registration propagates to memberships by trigger.
--
-- Blast radius: new tables and functions only, plus get_creator_contacts() (same signature and return
-- type) and three new triggers (creator_storefronts, creator_contact_profiles, consent on orders/leads/
-- registrations). Existing frontends and Edge Functions keep working. Safe to re-run.
--
-- Rollback: drop the triggers creator_storefronts_membership_private, creator_contact_profiles_erase_members,
-- *_membership_consent; drop the functions created below; drop tables membership_charges, memberships,
-- membership_plans, membership_block_details (in that order); then re-run section 6 of
-- 20261212030000_payments.sql to restore get_creator_contacts().

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

-- Razorpay Plans are immutable (amount and period), so one plan per (creator, block, interval, amount).
create table if not exists public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 80),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  amount_paise integer not null check (amount_paise between 100 and 50000000),
  razorpay_plan_id text not null unique check (razorpay_plan_id ~ '^plan_[A-Za-z0-9]{6,40}$'),
  created_at timestamptz not null default now(),
  unique (creator_id, block_id, billing_interval, amount_paise)
);

create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  -- Charge records outlive the creator account (tax retention), so no cascade.
  creator_id uuid references auth.users (id) on delete set null,
  creator_handle text not null,
  block_id text not null check (char_length(block_id) between 1 and 80),
  title text not null check (char_length(title) between 1 and 200),
  billing_interval text not null check (billing_interval in ('monthly', 'yearly')),
  amount_paise integer not null check (amount_paise between 100 and 50000000),
  platform_fee_bps integer not null check (platform_fee_bps between 0 and 5000),
  linked_account_id text not null,
  plan_id uuid references public.membership_plans (id) on delete set null,
  razorpay_plan_id text check (razorpay_plan_id is null or razorpay_plan_id ~ '^plan_[A-Za-z0-9]{6,40}$'),
  razorpay_subscription_id text unique check (razorpay_subscription_id is null or razorpay_subscription_id ~ '^sub_[A-Za-z0-9]{6,40}$'),
  razorpay_customer_id text check (razorpay_customer_id is null or razorpay_customer_id ~ '^cust_[A-Za-z0-9]{6,40}$'),
  status text not null default 'created'
    check (status in ('created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed')),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  customer_phone text check (customer_phone is null or customer_phone ~ '^[+]?[0-9]{8,15}$'),
  marketing_consent boolean not null default false,
  source text not null default '' check (char_length(source) <= 80),
  manage_token text not null default public.new_manage_token(),
  current_start timestamptz,
  current_end timestamptz,
  charge_at timestamptz,
  paid_count integer not null default 0 check (paid_count >= 0),
  cancel_at_cycle_end boolean not null default false,
  cancel_requested_at timestamptz,
  last_event_at timestamptz,
  authenticated_at timestamptz,
  activated_at timestamptz,
  ended_at timestamptz,
  erased_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists memberships_manage_token_key on public.memberships (manage_token);
create index if not exists memberships_creator_created_idx on public.memberships (creator_id, created_at desc);
create index if not exists memberships_creator_block_status_idx on public.memberships (creator_id, block_id, status);
create index if not exists memberships_creator_email_idx on public.memberships (creator_id, lower(customer_email));

-- One row per successful charge (Razorpay payment). The payment id makes the transfer idempotent.
create table if not exists public.membership_charges (
  razorpay_payment_id text primary key check (razorpay_payment_id ~ '^pay_[A-Za-z0-9]{6,40}$'),
  membership_id uuid not null references public.memberships (id),
  creator_id uuid references auth.users (id) on delete set null,
  block_id text not null,
  razorpay_invoice_id text check (razorpay_invoice_id is null or char_length(razorpay_invoice_id) <= 60),
  amount_paise integer not null check (amount_paise between 100 and 50000000),
  platform_fee_paise integer not null check (platform_fee_paise >= 0),
  creator_amount_paise integer not null check (creator_amount_paise > 0),
  linked_account_id text not null,
  transfer_status text not null default 'pending'
    check (transfer_status in ('pending', 'processing', 'processed', 'failed', 'skipped')),
  razorpay_transfer_id text unique check (razorpay_transfer_id is null or razorpay_transfer_id ~ '^trf_[A-Za-z0-9]{6,40}$'),
  transfer_error text check (transfer_error is null or char_length(transfer_error) <= 200),
  transfer_attempts integer not null default 0 check (transfer_attempts >= 0),
  transfer_claimed_at timestamptz,
  refunded_paise integer not null default 0,
  razorpay_refund_id text check (razorpay_refund_id is null or razorpay_refund_id ~ '^rfnd_[A-Za-z0-9]{6,40}$'),
  period_start timestamptz,
  period_end timestamptz,
  charged_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint membership_charges_fee_split check (platform_fee_paise + creator_amount_paise = amount_paise),
  constraint membership_charges_refund_range check (refunded_paise between 0 and amount_paise)
);

create index if not exists membership_charges_membership_idx on public.membership_charges (membership_id, charged_at desc);
create index if not exists membership_charges_creator_idx on public.membership_charges (creator_id, charged_at desc);

-- Private community link per membership block (written only by the publish trigger below).
create table if not exists public.membership_block_details (
  creator_id uuid not null references auth.users (id) on delete cascade,
  block_id text not null check (char_length(block_id) between 1 and 80),
  community_url text not null check (char_length(community_url) <= 500 and community_url ~* '^https://[^[:space:]]+$'),
  updated_at timestamptz not null default now(),
  primary key (creator_id, block_id)
);

drop trigger if exists memberships_touch_updated_at on public.memberships;
create trigger memberships_touch_updated_at before update on public.memberships
  for each row execute function public.touch_updated_at();
drop trigger if exists membership_charges_touch_updated_at on public.membership_charges;
create trigger membership_charges_touch_updated_at before update on public.membership_charges
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. RLS and grants: creators read their own rows; anon nothing; writes are service-role only.
-- ---------------------------------------------------------------------------

alter table public.membership_plans enable row level security;
drop policy if exists "Creators read their membership plans" on public.membership_plans;
create policy "Creators read their membership plans"
  on public.membership_plans for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.membership_plans from public, anon, authenticated;
grant select on table public.membership_plans to authenticated;
grant all on table public.membership_plans to service_role;

alter table public.memberships enable row level security;
drop policy if exists "Creators read their members" on public.memberships;
create policy "Creators read their members"
  on public.memberships for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.memberships from public, anon, authenticated;
-- No manage_token: it is the member's credential, not the creator's.
grant select (
  id, creator_id, creator_handle, block_id, title, billing_interval, amount_paise, status,
  customer_name, customer_email, customer_phone, marketing_consent, source,
  current_start, current_end, charge_at, paid_count, cancel_at_cycle_end, cancel_requested_at,
  authenticated_at, activated_at, ended_at, erased_at, created_at, updated_at, razorpay_subscription_id
) on table public.memberships to authenticated;
grant all on table public.memberships to service_role;

alter table public.membership_charges enable row level security;
drop policy if exists "Creators read their membership charges" on public.membership_charges;
create policy "Creators read their membership charges"
  on public.membership_charges for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.membership_charges from public, anon, authenticated;
grant select on table public.membership_charges to authenticated;
grant all on table public.membership_charges to service_role;

alter table public.membership_block_details enable row level security;
drop policy if exists "Creators read their membership details" on public.membership_block_details;
create policy "Creators read their membership details"
  on public.membership_block_details for select to authenticated using (auth.uid() = creator_id);
revoke all on table public.membership_block_details from public, anon, authenticated;
grant select on table public.membership_block_details to authenticated;
grant all on table public.membership_block_details to service_role;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------

-- Valid Razorpay subscription status moves. Terminal: cancelled, completed. Same rules as
-- canTransition() in supabase/functions/_shared/subscriptions.ts.
create or replace function public.membership_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_from is null or p_to is null or p_from = p_to then false
    when p_to not in ('authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed') then false
    when p_from = 'created' then true
    when p_from = 'authenticated' then p_to in ('active', 'pending', 'halted', 'cancelled', 'completed')
    when p_from = 'active' then p_to in ('pending', 'halted', 'cancelled', 'completed')
    when p_from = 'pending' then p_to in ('active', 'halted', 'cancelled', 'completed')
    when p_from = 'halted' then p_to in ('active', 'cancelled', 'completed')
    else false
  end;
$$;

revoke all on function public.membership_transition_allowed(text, text) from public, anon, authenticated;
grant execute on function public.membership_transition_allowed(text, text) to service_role;

-- Members keep access while active, and while Razorpay retries a failed renewal (pending).
create or replace function public.membership_has_access(p_status text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_status in ('active', 'pending'), false);
$$;

revoke all on function public.membership_has_access(text) from public, anon, authenticated;

-- Perks are the block's `points` text: one per line, bullets stripped, at most 8 lines of 80 characters.
create or replace function public.membership_perks(p_block jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce((array_agg(perk order by ord))[1:8], '{}')
  from (
    select left(trim(regexp_replace(line, '^[[:space:]]*[-•*✓][[:space:]]*', '')), 80) as perk, ord
    from regexp_split_to_table(coalesce(p_block->>'points', ''), E'\n') with ordinality as lines(line, ord)
  ) as cleaned
  where perk <> '';
$$;

revoke all on function public.membership_perks(jsonb) from public, anon, authenticated;

create or replace function public.membership_price_paise(p_value text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := trim(coalesce(p_value, ''));
  v_amount integer;
begin
  if v_text !~ '^[0-9]{1,7}([.][0-9]{1,2})?$' then
    return null;
  end if;
  v_amount := round(v_text::numeric * 100)::integer;
  if v_amount < 100 or v_amount > 50000000 then
    return null;
  end if;
  return v_amount;
end;
$$;

revoke all on function public.membership_price_paise(text) from public, anon, authenticated;

-- Transactional emails through the email agent's outbox, when it is installed.
-- p_site_url is the public origin (APP_URL secret) used for the member page link.
create or replace function public.notify_membership(p_membership_id uuid, p_kind text, p_site_url text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
  v_creator text;
  v_timezone text;
  v_url text;
  v_price text;
  v_until text;
  v_payload jsonb;
  v_dedupe text;
  v_has_link boolean;
begin
  if to_regprocedure('public.enqueue_email(uuid,text,text,text,jsonb,text)') is null then
    return;
  end if;
  select * into v_member from public.memberships where id = p_membership_id;
  if v_member.id is null or v_member.creator_id is null or v_member.erased_at is not null then
    return;
  end if;

  select coalesce(storefront.published_display_name, storefront.display_name, 'the creator'), storefront.timezone
    into v_creator, v_timezone
  from public.creator_storefronts as storefront where storefront.id = v_member.creator_id;
  v_creator := coalesce(v_creator, 'the creator');
  v_timezone := coalesce(v_timezone, 'Asia/Kolkata');
  v_url := case when coalesce(p_site_url, '') ~ '^https://[A-Za-z0-9.-]+(:[0-9]{2,5})?$'
                then p_site_url || '/ms/' || v_member.manage_token end;
  v_price := '₹' || case when v_member.amount_paise % 100 = 0 then (v_member.amount_paise / 100)::text
                         else to_char(v_member.amount_paise / 100.0, 'FM99999990.00') end
             || case when v_member.billing_interval = 'yearly' then ' a year' else ' a month' end;
  v_has_link := exists (select 1 from public.membership_block_details as details
                        where details.creator_id = v_member.creator_id and details.block_id = v_member.block_id);
  v_until := case when v_member.current_end > now()
                  then to_char(v_member.current_end at time zone v_timezone, 'FMDD Mon YYYY') end;

  if p_kind = 'welcome' then
    v_dedupe := 'membership-welcome:' || v_member.id;
    v_payload := jsonb_build_object(
      'subject', 'Welcome to ' || v_member.title,
      'heading', 'Your membership is active',
      'lines', jsonb_build_array(
        'Your ' || v_member.title || ' membership with ' || v_creator || ' is active.',
        'You pay ' || v_price || '. It renews automatically, and you can cancel anytime from your member page.',
        'Your member page has ' || case when v_has_link then 'the community link and ' else '' end || 'your receipts. '
          || case when v_url is not null then 'Keep this email private: anyone with the link can manage your membership.'
                  else 'Open it from the link on your confirmation screen.' end
      ),
      'cta_label', case when v_url is not null then 'Open my member page' end,
      'cta_url', v_url,
      'reply_to_creator', true
    );
  elsif p_kind = 'halted' then
    v_dedupe := 'membership-halted:' || v_member.id || ':' || v_member.paid_count;
    v_payload := jsonb_build_object(
      'subject', 'Payment failed for ' || v_member.title,
      'heading', 'We couldn’t renew your membership',
      'lines', jsonb_build_array(
        'Razorpay couldn’t charge the renewal for your ' || v_member.title || ' membership with ' || v_creator || ', so your access is paused.',
        'Razorpay has emailed you how to update your payment method. Your membership becomes active again as soon as a payment goes through.',
        'If you’d rather stop, cancel from your member page and you won’t be charged.'
      ),
      'cta_label', case when v_url is not null then 'Open my member page' end,
      'cta_url', v_url,
      'reply_to_creator', false
    );
  elsif p_kind = 'cancelled' then
    v_dedupe := 'membership-cancelled:' || v_member.id;
    v_payload := jsonb_build_object(
      'subject', 'Your ' || v_member.title || ' membership is cancelled',
      'heading', 'Membership cancelled',
      'lines', jsonb_build_array(
        'Your ' || v_member.title || ' membership with ' || v_creator || ' is cancelled. You won’t be charged again.',
        case when v_until is not null and v_member.status in ('active', 'pending') then 'You keep access until ' || v_until || '.'
             else 'Your access has ended.' end,
        'Your receipts stay on your member page.'
      ),
      'cta_label', case when v_url is not null then 'View receipts' end,
      'cta_url', v_url,
      'reply_to_creator', true
    );
  else
    return;
  end if;

  perform public.enqueue_email(v_member.creator_id, 'notice', v_member.customer_email, v_member.customer_name, v_payload, v_dedupe);
end;
$$;

revoke all on function public.notify_membership(uuid, text, text) from public, anon, authenticated;
grant execute on function public.notify_membership(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Private community link: stored on publish, never published
-- ---------------------------------------------------------------------------

create or replace function public.split_membership_private_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.published_blocks is null or jsonb_typeof(new.published_blocks) <> 'array' then
    return new;
  end if;
  if not exists (
    select 1 from jsonb_array_elements(new.published_blocks) as entries(item)
    where jsonb_typeof(entries.item) = 'object' and entries.item ? 'communityUrl'
  ) then
    return new;
  end if;

  insert into public.membership_block_details (creator_id, block_id, community_url, updated_at)
  select distinct on (entries.item->>'id') new.id, entries.item->>'id', trim(entries.item->>'communityUrl'), now()
  from jsonb_array_elements(new.published_blocks) as entries(item)
  where jsonb_typeof(entries.item) = 'object'
    and entries.item->>'type' = 'membership'
    and char_length(coalesce(entries.item->>'id', '')) between 1 and 80
    and char_length(trim(coalesce(entries.item->>'communityUrl', ''))) <= 500
    and trim(coalesce(entries.item->>'communityUrl', '')) ~* '^https://[^[:space:]]+$'
  on conflict (creator_id, block_id)
  do update set community_url = excluded.community_url, updated_at = excluded.updated_at
  where public.membership_block_details.community_url is distinct from excluded.community_url;

  -- A published membership whose link was cleared (or is invalid) no longer reveals the old one.
  delete from public.membership_block_details as details
  where details.creator_id = new.id
    and exists (
      select 1 from jsonb_array_elements(new.published_blocks) as entries(item)
      where jsonb_typeof(entries.item) = 'object'
        and entries.item->>'type' = 'membership'
        and entries.item->>'id' = details.block_id
        and trim(coalesce(entries.item->>'communityUrl', '')) !~* '^https://[^[:space:]]+$'
    );

  new.published_blocks := (
    select coalesce(jsonb_agg(case when jsonb_typeof(entries.item) = 'object' then entries.item - 'communityUrl' else entries.item end
                              order by entries.ord), '[]'::jsonb)
    from jsonb_array_elements(new.published_blocks) with ordinality as entries(item, ord)
  );
  return new;
end;
$$;

revoke all on function public.split_membership_private_fields() from public, anon, authenticated;

drop trigger if exists creator_storefronts_membership_private on public.creator_storefronts;
create trigger creator_storefronts_membership_private
  before insert or update of published_blocks on public.creator_storefronts
  for each row execute function public.split_membership_private_fields();

-- A frontend deployed before this migration could have published a link: strip it now.
update public.creator_storefronts
set published_blocks = published_blocks
where published_blocks is not null and published_blocks::text like '%"communityUrl"%';

-- ---------------------------------------------------------------------------
-- 5. Checkout: create the membership row (price from the published block)
-- ---------------------------------------------------------------------------

create or replace function public.prepare_membership(
  p_storefront_handle text,
  p_block_id text,
  p_interval text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_marketing_consent boolean,
  p_source text,
  p_fee_bps integer
)
returns table (
  membership_id uuid,
  creator_id uuid,
  creator_handle text,
  creator_name text,
  block_id text,
  title text,
  billing_interval text,
  amount_paise integer,
  razorpay_plan_id text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_creator_id uuid;
  v_handle text;
  v_name text;
  v_blocks jsonb;
  v_block jsonb;
  v_amount integer;
  v_cap integer;
  v_account public.creator_payout_accounts;
  v_email text := lower(trim(coalesce(p_customer_email, '')));
  v_phone text := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[[:space:]-]', '', 'g'), '');
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
  v_member public.memberships;
begin
  if p_fee_bps is null or p_fee_bps not between 0 and 5000 then
    raise exception 'Platform fee is misconfigured.' using errcode = '22023';
  end if;
  if p_interval is null or p_interval not in ('monthly', 'yearly') then
    raise exception 'Choose monthly or yearly billing.';
  end if;
  if char_length(trim(coalesce(p_customer_name, ''))) not between 1 and 100
     or char_length(v_email) not between 3 and 254
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or (v_phone is not null and v_phone !~ '^[+]?[0-9]{8,15}$') then
    raise exception 'Enter a valid name, email, and phone number.';
  end if;

  select storefront.id, storefront.published_handle, coalesce(storefront.published_display_name, storefront.published_handle),
         storefront.published_blocks
    into v_creator_id, v_handle, v_name, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = lower(p_storefront_handle)
    and storefront.published = true;
  if v_creator_id is null then
    raise exception 'This creator page is not available.';
  end if;

  select item into v_block
  from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' = 'membership'
    and item->>'active' = 'true'
  limit 1;
  if v_block is null then
    raise exception 'This membership is not available.';
  end if;

  -- Price comes only from the published block.
  v_amount := public.membership_price_paise(case when p_interval = 'yearly' then v_block->>'yearlyPrice' else v_block->>'price' end);
  if v_amount is null then
    raise exception '%', case when p_interval = 'yearly' then 'Yearly billing is not available for this membership.'
                              else 'This membership does not have a valid price.' end;
  end if;
  if v_amount - floor(v_amount::numeric * p_fee_bps / 10000)::integer <= 0 then
    raise exception 'This membership does not have a valid price.';
  end if;

  select * into v_account from public.creator_payout_accounts as account where account.creator_id = v_creator_id;
  if v_account.status is distinct from 'activated' or v_account.razorpay_account_id is null then
    raise exception 'This creator is not accepting payments right now.';
  end if;

  -- Serialise joins per membership so the member cap can't be overshot by concurrent checkouts.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_creator_id::text), pg_catalog.hashtext('membership:' || p_block_id));

  if exists (
    select 1 from public.memberships as m
    where m.creator_id = v_creator_id and m.block_id = p_block_id and lower(m.customer_email) = v_email
      and m.erased_at is null and m.status in ('authenticated', 'active', 'pending', 'halted')
  ) then
    raise exception 'You are already a member. Use the member page link from your welcome email to manage it.';
  end if;

  -- Abuse guards: each call creates a Razorpay subscription.
  if (select count(*) from public.memberships as m
      where m.creator_id = v_creator_id and lower(m.customer_email) = v_email
        and m.status = 'created' and m.created_at > now() - interval '30 minutes') >= 5 then
    raise exception 'Too many checkout attempts. Wait a few minutes and try again.';
  end if;
  if (select count(*) from public.memberships as m
      where m.creator_id = v_creator_id and m.status = 'created' and m.created_at > now() - interval '15 minutes') >= 30 then
    raise exception 'This creator is getting a lot of checkouts right now. Try again in a few minutes.';
  end if;

  v_cap := public.jsonb_int_between(v_block->'memberCap', 1, 100000, 0);
  if v_cap > 0 and (
    select count(*) from public.memberships as m
    where m.creator_id = v_creator_id and m.block_id = p_block_id
      and (m.status in ('authenticated', 'active', 'pending')
           or (m.status = 'created' and m.created_at > now() - interval '30 minutes'))
  ) >= v_cap then
    raise exception 'This membership is full right now. Check back later.';
  end if;

  insert into public.memberships (
    creator_id, creator_handle, block_id, title, billing_interval, amount_paise, platform_fee_bps, linked_account_id,
    customer_name, customer_email, customer_phone, marketing_consent, source
  )
  values (
    v_creator_id, v_handle, p_block_id, left(coalesce(nullif(trim(v_block->>'title'), ''), 'Membership'), 200),
    p_interval, v_amount, p_fee_bps, v_account.razorpay_account_id,
    trim(p_customer_name), v_email, v_phone, coalesce(p_marketing_consent, false), v_source
  )
  returning * into v_member;

  -- Erasure anchor: erase_contact_for_creator() deletes this row, which anonymises the membership.
  insert into public.creator_contact_profiles (creator_id, email)
  values (v_creator_id, v_email)
  on conflict do nothing;

  membership_id := v_member.id;
  creator_id := v_creator_id;
  creator_handle := v_handle;
  creator_name := v_name;
  block_id := p_block_id;
  title := v_member.title;
  billing_interval := p_interval;
  amount_paise := v_amount;
  select plan.razorpay_plan_id into razorpay_plan_id
  from public.membership_plans as plan
  where plan.creator_id = v_creator_id and plan.block_id = p_block_id
    and plan.billing_interval = p_interval and plan.amount_paise = v_amount;
  return next;
end;
$$;

revoke all on function public.prepare_membership(text, text, text, text, text, text, boolean, text, integer) from public, anon, authenticated;
grant execute on function public.prepare_membership(text, text, text, text, text, text, boolean, text, integer) to service_role;

-- Returns the stored plan id: if two checkouts created plans concurrently, the first one wins.
create or replace function public.save_membership_plan(
  p_creator_id uuid, p_block_id text, p_interval text, p_amount_paise integer, p_razorpay_plan_id text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan text;
begin
  insert into public.membership_plans (creator_id, block_id, billing_interval, amount_paise, razorpay_plan_id)
  values (p_creator_id, p_block_id, p_interval, p_amount_paise, p_razorpay_plan_id)
  on conflict do nothing;
  select plan.razorpay_plan_id into v_plan
  from public.membership_plans as plan
  where plan.creator_id = p_creator_id and plan.block_id = p_block_id
    and plan.billing_interval = p_interval and plan.amount_paise = p_amount_paise;
  return v_plan;
end;
$$;

revoke all on function public.save_membership_plan(uuid, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.save_membership_plan(uuid, text, text, integer, text) to service_role;

create or replace function public.attach_membership_subscription(p_membership_id uuid, p_razorpay_plan_id text, p_subscription_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.memberships as m
  set razorpay_plan_id = p_razorpay_plan_id,
      plan_id = (select plan.id from public.membership_plans as plan where plan.razorpay_plan_id = p_razorpay_plan_id),
      razorpay_subscription_id = p_subscription_id
  where m.id = p_membership_id and m.status = 'created' and m.razorpay_subscription_id is null;
  if not found then
    raise exception 'Membership checkout not found.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.attach_membership_subscription(uuid, text, text) from public, anon, authenticated;
grant execute on function public.attach_membership_subscription(uuid, text, text) to service_role;

-- Razorpay rejected the plan or subscription: nothing exists outside Fanatic, so drop the row.
create or replace function public.abandon_membership(p_membership_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.memberships
  where id = p_membership_id and status = 'created' and razorpay_subscription_id is null;
end;
$$;

revoke all on function public.abandon_membership(uuid) from public, anon, authenticated;
grant execute on function public.abandon_membership(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Lifecycle (webhooks, checkout confirmation, cancellation)
-- ---------------------------------------------------------------------------

-- Idempotent and order-tolerant: webhook events older than the last applied one change nothing.
create or replace function public.apply_membership_event(
  p_subscription_id text,
  p_status text,
  p_event_at timestamptz,
  p_current_start timestamptz,
  p_current_end timestamptz,
  p_charge_at timestamptz,
  p_paid_count integer,
  p_customer_id text,
  p_site_url text
)
returns table (membership_id uuid, previous_status text, status text, changed boolean, erased boolean, has_access boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_member public.memberships;
  v_previous text;
  v_stale boolean;
  v_move boolean := false;
  v_first_activation boolean;
begin
  if p_subscription_id is null or p_subscription_id !~ '^sub_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid subscription id.' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed') then
    raise exception 'Invalid subscription status.' using errcode = '22023';
  end if;

  select * into v_member from public.memberships as m where m.razorpay_subscription_id = p_subscription_id for update;
  if v_member.id is null then
    return;
  end if;
  v_previous := v_member.status;
  v_first_activation := v_member.activated_at is null;
  -- A null event time is a direct read from the Razorpay API (checkout confirmation, cancellation):
  -- current state, applied when the move is valid, without becoming the ordering watermark.
  v_stale := p_event_at is not null and v_member.last_event_at is not null and p_event_at < v_member.last_event_at;

  if not v_stale then
    v_move := p_status is not null and public.membership_transition_allowed(v_member.status, p_status);
    update public.memberships as m
    set status = case when v_move then p_status else m.status end,
        current_start = coalesce(p_current_start, m.current_start),
        current_end = coalesce(p_current_end, m.current_end),
        charge_at = case when v_move and p_status in ('cancelled', 'completed') then null else coalesce(p_charge_at, m.charge_at) end,
        paid_count = greatest(m.paid_count, coalesce(p_paid_count, 0)),
        razorpay_customer_id = case when coalesce(p_customer_id, '') ~ '^cust_[A-Za-z0-9]{6,40}$' then p_customer_id else m.razorpay_customer_id end,
        last_event_at = case when p_event_at is null then m.last_event_at
                             else greatest(coalesce(m.last_event_at, p_event_at), p_event_at) end,
        authenticated_at = case when v_move and p_status in ('authenticated', 'active', 'pending', 'halted')
                                then coalesce(m.authenticated_at, now()) else m.authenticated_at end,
        activated_at = case when v_move and p_status = 'active' then coalesce(m.activated_at, now()) else m.activated_at end,
        ended_at = case when v_move and p_status in ('cancelled', 'completed') then coalesce(m.ended_at, now()) else m.ended_at end
    where m.id = v_member.id
    returning * into v_member;

    if v_move and v_member.erased_at is null then
      if v_member.status = 'active' and v_first_activation then
        perform public.notify_membership(v_member.id, 'welcome', p_site_url);
      elsif v_member.status = 'halted' then
        perform public.notify_membership(v_member.id, 'halted', p_site_url);
      elsif v_member.status = 'cancelled' then
        perform public.notify_membership(v_member.id, 'cancelled', p_site_url);
      end if;
    end if;
  end if;

  membership_id := v_member.id;
  previous_status := v_previous;
  status := v_member.status;
  changed := v_move;
  erased := v_member.erased_at is not null;
  has_access := public.membership_has_access(v_member.status);
  return next;
end;
$$;

revoke all on function public.apply_membership_event(text, text, timestamptz, timestamptz, timestamptz, timestamptz, integer, text, text) from public, anon, authenticated;
grant execute on function public.apply_membership_event(text, text, timestamptz, timestamptz, timestamptz, timestamptz, integer, text, text) to service_role;

-- One row per Razorpay payment. Returns whether a transfer is still due and whether the charge must be
-- refunded instead (the member erased their data: no service, no transfer).
create or replace function public.record_membership_charge(
  p_subscription_id text,
  p_payment_id text,
  p_invoice_id text,
  p_amount_paise integer,
  p_period_start timestamptz,
  p_period_end timestamptz
)
returns table (
  payment_id text,
  membership_id uuid,
  amount_paise integer,
  creator_amount_paise integer,
  linked_account_id text,
  transfer_status text,
  razorpay_transfer_id text,
  inserted boolean,
  needs_refund boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_member public.memberships;
  v_charge public.membership_charges;
  v_fee integer;
  v_account text;
  v_inserted boolean := false;
begin
  if p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid payment id.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 100 and 50000000 then
    raise exception 'Invalid charge amount.' using errcode = '22023';
  end if;

  select * into v_member from public.memberships as m where m.razorpay_subscription_id = p_subscription_id for update;
  if v_member.id is null then
    return;
  end if;

  select * into v_charge from public.membership_charges as c where c.razorpay_payment_id = p_payment_id;
  if v_charge.razorpay_payment_id is null then
    v_fee := floor(p_amount_paise::numeric * v_member.platform_fee_bps / 10000)::integer;
    -- Pay the creator's current active linked account; fall back to the one at signup.
    select account.razorpay_account_id into v_account
    from public.creator_payout_accounts as account
    where account.creator_id = v_member.creator_id and account.status = 'activated' and account.razorpay_account_id is not null;

    insert into public.membership_charges (
      razorpay_payment_id, membership_id, creator_id, block_id, razorpay_invoice_id,
      amount_paise, platform_fee_paise, creator_amount_paise, linked_account_id,
      transfer_status, period_start, period_end
    )
    values (
      p_payment_id, v_member.id, v_member.creator_id, v_member.block_id,
      case when coalesce(p_invoice_id, '') ~ '^inv_[A-Za-z0-9]{6,40}$' then p_invoice_id end,
      p_amount_paise, v_fee, p_amount_paise - v_fee, coalesce(v_account, v_member.linked_account_id),
      case when v_member.erased_at is not null or v_member.creator_id is null then 'skipped' else 'pending' end,
      p_period_start, p_period_end
    )
    returning * into v_charge;
    v_inserted := true;

    if v_member.creator_id is not null and not exists (
      select 1 from public.membership_charges as c
      where c.membership_id = v_member.id and c.razorpay_payment_id <> p_payment_id
    ) then
      insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
      values (v_member.creator_id, 'purchase', v_member.block_id, (now() at time zone 'UTC')::date, 1, v_member.source)
      on conflict (creator_id, event_type, block_id, event_date, source)
      do update set event_count = public.creator_storefront_analytics.event_count + 1;
    end if;
  end if;

  payment_id := v_charge.razorpay_payment_id;
  membership_id := v_member.id;
  amount_paise := v_charge.amount_paise;
  creator_amount_paise := v_charge.creator_amount_paise;
  linked_account_id := v_charge.linked_account_id;
  transfer_status := v_charge.transfer_status;
  razorpay_transfer_id := v_charge.razorpay_transfer_id;
  inserted := v_inserted;
  needs_refund := (v_member.erased_at is not null or v_member.creator_id is null) and v_charge.refunded_paise = 0;
  return next;
end;
$$;

revoke all on function public.record_membership_charge(text, text, text, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.record_membership_charge(text, text, text, integer, timestamptz, timestamptz) to service_role;

-- Claims the transfer for one payment. Only one caller gets a row back; a stuck claim expires after 5 minutes.
-- Refuses (and records why) while the creator's payout account isn't active.
create or replace function public.claim_membership_transfer(p_payment_id text)
returns setof public.membership_charges
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge public.membership_charges;
begin
  select * into v_charge from public.membership_charges where razorpay_payment_id = p_payment_id for update;
  if v_charge.razorpay_payment_id is null or v_charge.razorpay_transfer_id is not null
     or v_charge.transfer_status in ('processed', 'skipped') or v_charge.transfer_attempts >= 10
     or (v_charge.transfer_status = 'processing' and v_charge.transfer_claimed_at > now() - interval '5 minutes') then
    return;
  end if;
  if not exists (
    select 1 from public.creator_payout_accounts as account
    where account.creator_id = v_charge.creator_id and account.status = 'activated'
      and account.razorpay_account_id = v_charge.linked_account_id
  ) then
    update public.membership_charges
    set transfer_status = 'failed', transfer_error = 'payout_account_inactive', transfer_claimed_at = null
    where razorpay_payment_id = p_payment_id;
    return;
  end if;
  return query
  update public.membership_charges
  set transfer_status = 'processing', transfer_claimed_at = now(), transfer_attempts = transfer_attempts + 1, transfer_error = null
  where razorpay_payment_id = p_payment_id
  returning *;
end;
$$;

revoke all on function public.claim_membership_transfer(text) from public, anon, authenticated;
grant execute on function public.claim_membership_transfer(text) to service_role;

create or replace function public.complete_membership_transfer(p_payment_id text, p_transfer_id text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_transfer_id is not null and p_transfer_id !~ '^trf_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid transfer id.' using errcode = '22023';
  end if;
  update public.membership_charges
  set transfer_status = case when p_transfer_id is not null then 'processed' else 'failed' end,
      razorpay_transfer_id = coalesce(p_transfer_id, razorpay_transfer_id),
      transfer_error = case when p_transfer_id is not null then null else left(coalesce(p_error, 'transfer_failed'), 200) end,
      transfer_claimed_at = null
  where razorpay_payment_id = p_payment_id and razorpay_transfer_id is null;
end;
$$;

revoke all on function public.complete_membership_transfer(text, text, text) from public, anon, authenticated;
grant execute on function public.complete_membership_transfer(text, text, text) to service_role;

create or replace function public.record_membership_charge_refund(p_payment_id text, p_refund_id text, p_amount_paise integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_refund_id is null or p_refund_id !~ '^rfnd_[A-Za-z0-9]{6,40}$' or p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'Invalid refund.' using errcode = '22023';
  end if;
  update public.membership_charges
  set refunded_paise = least(amount_paise, refunded_paise + p_amount_paise),
      razorpay_refund_id = p_refund_id,
      transfer_status = case when razorpay_transfer_id is null then 'skipped' else transfer_status end
  where razorpay_payment_id = p_payment_id and razorpay_refund_id is distinct from p_refund_id;
end;
$$;

revoke all on function public.record_membership_charge_refund(text, text, integer) from public, anon, authenticated;
grant execute on function public.record_membership_charge_refund(text, text, integer) to service_role;

-- Called by cancel-subscription after Razorpay accepted the cancellation.
create or replace function public.mark_membership_cancel_requested(p_membership_id uuid, p_site_url text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.memberships
  set cancel_at_cycle_end = true, cancel_requested_at = coalesce(cancel_requested_at, now())
  where id = p_membership_id and status not in ('cancelled', 'completed');
  if found then
    perform public.notify_membership(p_membership_id, 'cancelled', p_site_url);
  end if;
end;
$$;

revoke all on function public.mark_membership_cancel_requested(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_membership_cancel_requested(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Member page (/ms/<token>)
-- ---------------------------------------------------------------------------

create or replace function public.get_membership_by_token(p_token text)
returns table (
  membership_id uuid,
  title text,
  status text,
  billing_interval text,
  amount_paise integer,
  current_end timestamptz,
  charge_at timestamptz,
  cancel_at_cycle_end boolean,
  creator_name text,
  creator_handle text,
  customer_name text,
  customer_email text,
  marketing_consent boolean,
  perks text[],
  community_url text,
  has_access boolean,
  can_cancel boolean,
  can_erase boolean,
  receipts jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_member public.memberships;
  v_store record;
  v_block jsonb;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select * into v_member from public.memberships as m
  where m.manage_token = p_token and m.erased_at is null and m.status <> 'created';
  if v_member.id is null then
    return;
  end if;

  select storefront.published_display_name, storefront.display_name, storefront.published_handle, storefront.handle,
         storefront.published_blocks
    into v_store
  from public.creator_storefronts as storefront where storefront.id = v_member.creator_id;
  select entries.item into v_block
  from jsonb_array_elements(coalesce(v_store.published_blocks, '[]'::jsonb)) as entries(item)
  where entries.item->>'id' = v_member.block_id and entries.item->>'type' = 'membership'
  limit 1;

  membership_id := v_member.id;
  title := v_member.title;
  status := v_member.status;
  billing_interval := v_member.billing_interval;
  amount_paise := v_member.amount_paise;
  current_end := v_member.current_end;
  charge_at := case when v_member.cancel_at_cycle_end then null else v_member.charge_at end;
  cancel_at_cycle_end := v_member.cancel_at_cycle_end;
  creator_name := coalesce(v_store.published_display_name, v_store.display_name, 'the creator');
  creator_handle := coalesce(v_store.published_handle, v_store.handle, v_member.creator_handle);
  customer_name := v_member.customer_name;
  customer_email := v_member.customer_email;
  marketing_consent := v_member.marketing_consent;
  perks := public.membership_perks(v_block);
  has_access := public.membership_has_access(v_member.status) and v_member.creator_id is not null;
  community_url := case when has_access then (
    select details.community_url from public.membership_block_details as details
    where details.creator_id = v_member.creator_id and details.block_id = v_member.block_id
  ) end;
  can_cancel := v_member.status in ('authenticated', 'active', 'pending', 'halted') and not v_member.cancel_at_cycle_end;
  can_erase := v_member.status in ('halted', 'cancelled', 'completed');
  receipts := coalesce((
    select jsonb_agg(jsonb_build_object(
      'payment_id', c.razorpay_payment_id,
      'amount_paise', c.amount_paise,
      'refunded_paise', c.refunded_paise,
      'charged_at', c.charged_at,
      'period_start', c.period_start,
      'period_end', c.period_end
    ) order by c.charged_at desc)
    from (select * from public.membership_charges as charge
          where charge.membership_id = v_member.id order by charge.charged_at desc limit 36) as c
  ), '[]'::jsonb);
  return next;
end;
$$;

revoke all on function public.get_membership_by_token(text) from public;
grant execute on function public.get_membership_by_token(text) to anon, authenticated, service_role;

create or replace function public.withdraw_membership_consent(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
begin
  select * into v_member from public.memberships as m
  where coalesce(p_token, '') ~ '^[0-9a-f]{64}$' and m.manage_token = p_token and m.erased_at is null and m.status <> 'created';
  if v_member.id is null then
    raise exception 'This link is no longer valid.';
  end if;
  update public.memberships set marketing_consent = false
  where id = v_member.id
     or (creator_id = v_member.creator_id and lower(customer_email) = lower(v_member.customer_email));
  update public.creator_leads set marketing_consent = false
  where creator_id = v_member.creator_id and customer_email = lower(v_member.customer_email);
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = v_member.creator_id and customer_email = lower(v_member.customer_email);
  update public.orders set marketing_consent = false
  where creator_id = v_member.creator_id and lower(customer_email) = lower(v_member.customer_email);
end;
$$;

revoke all on function public.withdraw_membership_consent(text) from public;
grant execute on function public.withdraw_membership_consent(text) to anon, authenticated;

-- Anonymises every membership of this person with this creator. Charges keep amounts and Razorpay ids.
create or replace function public.erase_membership_contact(p_creator_id uuid, p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.memberships
  set customer_name = 'Erased customer',
      customer_email = 'erased@invalid',
      customer_phone = null,
      marketing_consent = false,
      erased_at = now(),
      cancel_requested_at = case when status in ('created', 'authenticated', 'active', 'pending', 'halted')
                                 then coalesce(cancel_requested_at, now()) else cancel_requested_at end
  where creator_id = p_creator_id
    and lower(customer_email) = lower(trim(coalesce(p_email, '')))
    and erased_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.erase_membership_contact(uuid, text) from public, anon, authenticated;
grant execute on function public.erase_membership_contact(uuid, text) to service_role;

-- Erasure from the member page. Live memberships must be cancelled first, so Razorpay stops charging.
create or replace function public.erase_membership_by_token(p_token text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.memberships;
  v_total integer := 0;
begin
  select * into v_member from public.memberships as m
  where coalesce(p_token, '') ~ '^[0-9a-f]{64}$' and m.manage_token = p_token and m.erased_at is null and m.status <> 'created';
  if v_member.id is null then
    raise exception 'This link is no longer valid.';
  end if;
  if v_member.status not in ('halted', 'cancelled', 'completed') then
    raise exception 'Cancel your membership first. You can delete your details once it has ended.';
  end if;
  if v_member.creator_id is null then
    update public.memberships
    set customer_name = 'Erased customer', customer_email = 'erased@invalid', customer_phone = null,
        marketing_consent = false, erased_at = now()
    where id = v_member.id;
    return 1;
  end if;
  -- Erases bookings, leads, registrations, orders and contact notes too (and, via the profile
  -- trigger, the memberships). The direct call covers a profile row the creator already removed.
  v_total := public.erase_contact_for_creator(v_member.creator_id, v_member.customer_email);
  return v_total + public.erase_membership_contact(v_member.creator_id, v_member.customer_email);
end;
$$;

revoke all on function public.erase_membership_by_token(text) from public;
grant execute on function public.erase_membership_by_token(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Hooks into the existing erasure and consent paths (no signature changes)
-- ---------------------------------------------------------------------------

-- erase_contact_for_creator() ends with "delete from creator_contact_profiles where creator_id = ... and email = ...".
-- That delete runs inside a security definer function (current_user = its owner). A creator deleting a
-- profile row straight through the API runs as "authenticated" and only clears tags and notes.
-- Account deletion cascades are skipped: like orders, member records outlive the creator account.
create or replace function public.erase_members_for_deleted_profile(p_creator_id uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from auth.users where id = p_creator_id) then
    perform public.erase_membership_contact(p_creator_id, p_email);
  end if;
end;
$$;

revoke all on function public.erase_members_for_deleted_profile(uuid, text) from public, anon, authenticated;
grant execute on function public.erase_members_for_deleted_profile(uuid, text) to service_role;

-- security invoker on purpose: current_user tells an erasure (definer function, service role)
-- from a creator's own API call.
create or replace function public.erase_members_on_contact_delete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    return old;
  end if;
  perform public.erase_members_for_deleted_profile(old.creator_id, old.email);
  return old;
end;
$$;

revoke all on function public.erase_members_on_contact_delete() from public, anon, authenticated;

drop trigger if exists creator_contact_profiles_erase_members on public.creator_contact_profiles;
create trigger creator_contact_profiles_erase_members
  after delete on public.creator_contact_profiles
  for each row execute function public.erase_members_on_contact_delete();

create or replace function public.withdraw_member_consent_on_withdrawal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.memberships
  set marketing_consent = false
  where creator_id = new.creator_id
    and lower(customer_email) = lower(new.customer_email)
    and marketing_consent;
  return new;
end;
$$;

revoke all on function public.withdraw_member_consent_on_withdrawal() from public, anon, authenticated;

drop trigger if exists orders_membership_consent on public.orders;
create trigger orders_membership_consent
  after update of marketing_consent on public.orders
  for each row when (old.marketing_consent and not new.marketing_consent and new.creator_id is not null)
  execute function public.withdraw_member_consent_on_withdrawal();
drop trigger if exists creator_leads_membership_consent on public.creator_leads;
create trigger creator_leads_membership_consent
  after update of marketing_consent on public.creator_leads
  for each row when (old.marketing_consent and not new.marketing_consent)
  execute function public.withdraw_member_consent_on_withdrawal();
drop trigger if exists creator_webinar_registrations_membership_consent on public.creator_webinar_registrations;
create trigger creator_webinar_registrations_membership_consent
  after update of marketing_consent on public.creator_webinar_registrations
  for each row when (old.marketing_consent and not new.marketing_consent)
  execute function public.withdraw_member_consent_on_withdrawal();

-- Unified contacts: same signature and return type as 20261212030000_payments.sql, plus members.
create or replace function public.get_creator_contacts()
returns table (
  email text,
  name text,
  sources text[],
  booking_count bigint,
  upcoming_count bigint,
  download_count bigint,
  webinar_count bigint,
  purchase_count bigint,
  spent_paise bigint,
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
           null::boolean as consent, 0::bigint as spent
    from public.appointments as appointment
    where appointment.creator_id = auth.uid() and appointment.status in ('confirmed', 'cancelled')
    union all
    select lower(lead.customer_email), lead.customer_name, 'download', lead.created_at, false, lead.marketing_consent, 0
    from public.creator_leads as lead
    where lead.creator_id = auth.uid()
    union all
    select lower(registration.customer_email), registration.customer_name, 'webinar', registration.created_at, false,
           registration.marketing_consent, 0
    from public.creator_webinar_registrations as registration
    where registration.creator_id = auth.uid()
    union all
    select lower(o.customer_email), o.customer_name, 'purchase', o.created_at, false, o.marketing_consent,
           (o.amount_paise - o.refunded_paise)::bigint
    from public.orders as o
    where o.creator_id = auth.uid() and o.status in ('paid', 'refunded', 'partially_refunded') and o.erased_at is null
    union all
    select lower(m.customer_email), m.customer_name, 'membership', m.created_at, false, m.marketing_consent,
           coalesce((select sum(c.amount_paise - c.refunded_paise) from public.membership_charges as c
                     where c.membership_id = m.id), 0)::bigint
    from public.memberships as m
    where m.creator_id = auth.uid() and m.status <> 'created' and m.erased_at is null
  )
  select
    contacts.email,
    (array_agg(contacts.name order by contacts.created_at desc))[1],
    array_agg(distinct contacts.source),
    count(*) filter (where contacts.source = 'booking'),
    count(*) filter (where contacts.upcoming),
    count(*) filter (where contacts.source = 'download'),
    count(*) filter (where contacts.source = 'webinar'),
    count(*) filter (where contacts.source = 'purchase'),
    coalesce(sum(contacts.spent), 0)::bigint,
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

-- ---------------------------------------------------------------------------
-- 9. Studio: members list and stats
-- ---------------------------------------------------------------------------

create or replace function public.get_creator_members()
returns table (
  membership_id uuid,
  block_id text,
  title text,
  billing_interval text,
  amount_paise integer,
  status text,
  customer_name text,
  customer_email text,
  marketing_consent boolean,
  current_end timestamptz,
  charge_at timestamptz,
  cancel_at_cycle_end boolean,
  paid_count integer,
  paid_paise bigint,
  created_at timestamptz,
  activated_at timestamptz,
  ended_at timestamptz,
  erased boolean,
  transfer_issue boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.id, m.block_id, m.title, m.billing_interval, m.amount_paise, m.status,
    m.customer_name, m.customer_email, m.marketing_consent,
    m.current_end, m.charge_at, m.cancel_at_cycle_end, m.paid_count,
    coalesce(charges.paid, 0)::bigint,
    m.created_at, m.activated_at, m.ended_at,
    m.erased_at is not null,
    coalesce(charges.failed, false)
  from public.memberships as m
  left join lateral (
    select sum(c.amount_paise - c.refunded_paise) as paid, bool_or(c.transfer_status = 'failed') as failed
    from public.membership_charges as c where c.membership_id = m.id
  ) as charges on true
  where auth.uid() is not null and m.creator_id = auth.uid() and m.status <> 'created'
  order by m.created_at desc
  limit 5000;
$$;

revoke all on function public.get_creator_members() from public, anon;
grant execute on function public.get_creator_members() to authenticated;

create or replace function public.get_creator_membership_stats()
returns table (
  active_count bigint,
  pending_count bigint,
  halted_count bigint,
  cancelling_count bigint,
  mrr_paise bigint,
  new_this_month bigint,
  churned_this_month bigint,
  active_at_month_start bigint,
  gross_30d_paise bigint,
  creator_30d_paise bigint,
  failed_transfer_count bigint,
  payout_ready boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_creator uuid := auth.uid();
  v_timezone text;
  v_month_start timestamptz;
begin
  if v_creator is null then
    raise exception 'Sign in to see your members.' using errcode = '42501';
  end if;
  select coalesce(storefront.timezone, 'Asia/Kolkata') into v_timezone
  from public.creator_storefronts as storefront where storefront.id = v_creator;
  v_timezone := coalesce(v_timezone, 'Asia/Kolkata');
  v_month_start := date_trunc('month', now() at time zone v_timezone) at time zone v_timezone;

  select
    count(*) filter (where m.status = 'active'),
    count(*) filter (where m.status = 'pending'),
    count(*) filter (where m.status = 'halted'),
    count(*) filter (where m.status in ('active', 'pending') and m.cancel_at_cycle_end),
    coalesce(sum(case when m.billing_interval = 'yearly' then round(m.amount_paise / 12.0) else m.amount_paise end)
             filter (where m.status in ('active', 'pending') and not m.cancel_at_cycle_end), 0)::bigint,
    count(*) filter (where m.activated_at >= v_month_start),
    count(*) filter (where m.activated_at is not null and m.status in ('cancelled', 'completed') and m.ended_at >= v_month_start),
    count(*) filter (where m.activated_at < v_month_start and (m.ended_at is null or m.ended_at >= v_month_start))
  into active_count, pending_count, halted_count, cancelling_count, mrr_paise, new_this_month, churned_this_month, active_at_month_start
  from public.memberships as m
  where m.creator_id = v_creator and m.status <> 'created';

  select coalesce(sum(c.amount_paise - c.refunded_paise) filter (where c.charged_at >= now() - interval '30 days'), 0)::bigint,
         coalesce(sum(c.creator_amount_paise) filter (where c.charged_at >= now() - interval '30 days' and c.refunded_paise = 0), 0)::bigint,
         count(*) filter (where c.transfer_status = 'failed')
    into gross_30d_paise, creator_30d_paise, failed_transfer_count
  from public.membership_charges as c
  where c.creator_id = v_creator;

  payout_ready := exists (select 1 from public.creator_payout_accounts as account
                          where account.creator_id = v_creator and account.status = 'activated');
  return next;
end;
$$;

revoke all on function public.get_creator_membership_stats() from public, anon;
grant execute on function public.get_creator_membership_stats() to authenticated;
