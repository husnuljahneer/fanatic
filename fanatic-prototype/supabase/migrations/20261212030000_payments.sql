-- Native paid offers through Razorpay Route.
--
-- Money flow: the buyer pays Fanatic's Razorpay account; the order carries a transfer to the
-- creator's linked account for (amount - platform fee). Fanatic never stores card/UPI/bank data:
-- only Razorpay ids, amounts, and the last 4 digits of the settlement account.
--
-- Every write path here is service-role only (Edge Functions). Creators get read access to their
-- own orders and payout status through RLS.
--
-- Rollback: drop the functions below, then the tables orders, payment_webhook_events and
-- creator_payout_accounts (in that order), then re-run 20261212020000_feature_gaps.sql sections 5-6
-- to restore resolve_manage_token, get_customer_record, erase_contact_for_creator and get_creator_contacts.

-- ---------------------------------------------------------------------------
-- 1. Payout accounts (Razorpay Route linked accounts)
-- ---------------------------------------------------------------------------

create table if not exists public.creator_payout_accounts (
  creator_id uuid primary key references auth.users (id) on delete cascade,
  razorpay_account_id text unique check (razorpay_account_id is null or razorpay_account_id ~ '^acc_[A-Za-z0-9]{6,40}$'),
  razorpay_stakeholder_id text,
  razorpay_product_id text,
  status text not null default 'not_started'
    check (status in ('not_started', 'created', 'needs_clarification', 'under_review', 'activated', 'suspended', 'rejected')),
  requirements jsonb not null default '[]'::jsonb check (jsonb_typeof(requirements) = 'array'),
  legal_name text check (legal_name is null or char_length(legal_name) between 2 and 120),
  business_type text check (business_type is null or business_type in ('individual', 'proprietorship', 'partnership', 'private_limited', 'public_limited', 'llp', 'trust', 'society', 'ngo')),
  bank_account_last4 text check (bank_account_last4 is null or bank_account_last4 ~ '^[0-9]{4}$'),
  bank_ifsc text check (bank_ifsc is null or bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  activated_at timestamptz
);

alter table public.creator_payout_accounts enable row level security;
drop policy if exists "Creators read their payout account" on public.creator_payout_accounts;
create policy "Creators read their payout account"
  on public.creator_payout_accounts for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.creator_payout_accounts from public, anon, authenticated;
grant select on table public.creator_payout_accounts to authenticated;
grant all on table public.creator_payout_accounts to service_role;

-- ---------------------------------------------------------------------------
-- 2. Orders
-- ---------------------------------------------------------------------------

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  -- Financial records outlive the creator account (tax retention), so no cascade.
  creator_id uuid references auth.users (id) on delete set null,
  creator_handle text not null,
  block_id text not null check (char_length(block_id) between 1 and 80),
  block_type text not null check (block_type in ('booking', 'download', 'webinar')),
  title text not null check (char_length(title) between 1 and 200),
  amount_paise integer not null check (amount_paise between 100 and 50000000),
  platform_fee_paise integer not null check (platform_fee_paise >= 0),
  creator_amount_paise integer not null check (creator_amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  status text not null default 'created' check (status in ('created', 'paid', 'failed', 'refunded', 'partially_refunded')),
  fulfillment_status text not null default 'pending' check (fulfillment_status in ('pending', 'fulfilled', 'failed')),
  fulfillment_error text check (fulfillment_error is null or char_length(fulfillment_error) <= 200),
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  customer_phone text check (customer_phone is null or customer_phone ~ '^[+]?[0-9]{8,15}$'),
  customer_note text not null default '' check (char_length(customer_note) <= 500),
  marketing_consent boolean not null default false,
  source text not null default '' check (char_length(source) <= 80),
  appointment_id uuid references public.appointments (id) on delete set null,
  registration_id uuid references public.creator_webinar_registrations (id) on delete set null,
  file_path text,
  file_name text,
  linked_account_id text not null,
  razorpay_order_id text unique,
  razorpay_payment_id text unique,
  razorpay_transfer_id text,
  refunded_paise integer not null default 0,
  razorpay_refund_ids text[] not null default '{}',
  manage_token text not null default public.new_manage_token(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  refunded_at timestamptz,
  erased_at timestamptz,
  constraint orders_fee_split check (platform_fee_paise + creator_amount_paise = amount_paise),
  constraint orders_refund_range check (refunded_paise between 0 and amount_paise)
);

create unique index if not exists orders_manage_token_key on public.orders (manage_token);
create index if not exists orders_creator_created_idx on public.orders (creator_id, created_at desc);
create index if not exists orders_creator_email_idx on public.orders (creator_id, lower(customer_email));
create index if not exists orders_appointment_idx on public.orders (appointment_id) where appointment_id is not null;
create index if not exists orders_registration_idx on public.orders (registration_id) where registration_id is not null;

alter table public.orders enable row level security;
drop policy if exists "Creators read their orders" on public.orders;
create policy "Creators read their orders"
  on public.orders for select
  to authenticated
  using (auth.uid() = creator_id);
revoke all on table public.orders from public, anon, authenticated;
grant select on table public.orders to authenticated;
grant all on table public.orders to service_role;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at before update on public.orders
  for each row execute function public.touch_updated_at();
drop trigger if exists creator_payout_accounts_touch_updated_at on public.creator_payout_accounts;
create trigger creator_payout_accounts_touch_updated_at before update on public.creator_payout_accounts
  for each row execute function public.touch_updated_at();

-- Webhook idempotency: Razorpay retries deliveries; x-razorpay-event-id is stable across retries.
create table if not exists public.payment_webhook_events (
  event_id text primary key check (char_length(event_id) between 1 and 100),
  event_type text not null,
  entity_id text,
  received_at timestamptz not null default now()
);
alter table public.payment_webhook_events enable row level security;
revoke all on table public.payment_webhook_events from public, anon, authenticated;
grant all on table public.payment_webhook_events to service_role;

alter table public.creator_storefront_analytics
  drop constraint if exists creator_storefront_analytics_event_type_check;
alter table public.creator_storefront_analytics
  add constraint creator_storefront_analytics_event_type_check
  check (event_type in (
    'page_view', 'content_click', 'social_click', 'lead_submit', 'download',
    'webinar_registration', 'landing_page_view', 'landing_page_click', 'purchase'
  ));

-- ---------------------------------------------------------------------------
-- 3. Checkout: create a pending order (and a 15-minute slot hold for bookings)
-- ---------------------------------------------------------------------------

create or replace function public.prepare_paid_order(
  p_storefront_handle text,
  p_block_id text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_customer_note text,
  p_marketing_consent boolean,
  p_slot_start timestamptz,
  p_source text,
  p_fee_bps integer
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator_id uuid;
  v_handle text;
  v_blocks jsonb;
  v_block jsonb;
  v_price text;
  v_amount integer;
  v_fee integer;
  v_account public.creator_payout_accounts;
  v_email text := lower(trim(coalesce(p_customer_email, '')));
  v_phone text := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[[:space:]-]', '', 'g'), '');
  v_appointment public.appointments;
  v_capacity integer;
  v_starts_at timestamptz;
  v_order public.orders;
  v_source text := left(regexp_replace(lower(coalesce(p_source, '')), '[^a-z0-9._-]', '', 'g'), 80);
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

  select storefront.id, storefront.published_handle, storefront.published_blocks
    into v_creator_id, v_handle, v_blocks
  from public.creator_storefronts as storefront
  where storefront.published_handle = lower(p_storefront_handle)
    and storefront.published = true;
  if v_creator_id is null then
    raise exception 'This creator page is not available.';
  end if;

  select item into v_block
  from jsonb_array_elements(coalesce(v_blocks, '[]'::jsonb)) as entries(item)
  where item->>'id' = p_block_id
    and item->>'type' in ('booking', 'download', 'webinar')
    and item->>'active' = 'true'
    and item->>'access' = 'paid'
  limit 1;
  if v_block is null then
    raise exception 'This offer is not available.';
  end if;

  -- Price comes only from the published block.
  v_price := trim(coalesce(v_block->>'price', ''));
  if v_price !~ '^[0-9]{1,7}([.][0-9]{1,2})?$' then
    raise exception 'This offer does not have a valid price.';
  end if;
  v_amount := round(v_price::numeric * 100)::integer;
  if v_amount < 100 or v_amount > 50000000 then
    raise exception 'This offer does not have a valid price.';
  end if;
  v_fee := floor(v_amount::numeric * p_fee_bps / 10000)::integer;
  if v_amount - v_fee <= 0 then
    raise exception 'This offer does not have a valid price.';
  end if;

  select * into v_account from public.creator_payout_accounts where creator_id = v_creator_id;
  if v_account.status is distinct from 'activated' or v_account.razorpay_account_id is null then
    raise exception 'This creator is not accepting payments right now.';
  end if;

  -- Abuse guard: each call creates a Razorpay order and possibly a slot hold.
  if (select count(*) from public.orders
      where creator_id = v_creator_id and lower(customer_email) = v_email
        and status = 'created' and created_at > now() - interval '30 minutes') >= 5 then
    raise exception 'Too many checkout attempts. Wait a few minutes and try again.';
  end if;
  if (select count(*) from public.orders
      where creator_id = v_creator_id and status = 'created' and created_at > now() - interval '15 minutes') >= 30 then
    raise exception 'This creator is getting a lot of checkouts right now. Try again in a few minutes.';
  end if;

  if v_block->>'type' = 'booking' then
    v_appointment := public.reserve_creator_appointment(
      v_handle, p_block_id, p_slot_start, p_customer_name, v_email, coalesce(p_customer_note, ''), true
    );
  elsif v_block->>'type' = 'webinar' then
    begin
      v_starts_at := (v_block->>'startsAt')::timestamptz;
    exception when others then
      raise exception 'This webinar start time is invalid.';
    end;
    if v_starts_at is null or v_starts_at <= now() then
      raise exception 'Registration for this webinar is closed.';
    end if;
    if not exists (select 1 from public.creator_webinar_details where creator_id = v_creator_id and block_id = p_block_id) then
      raise exception 'The creator has not set a meeting link for this webinar.';
    end if;
    if exists (select 1 from public.creator_webinar_registrations
               where creator_id = v_creator_id and block_id = p_block_id and customer_email = v_email) then
      raise exception 'You are already registered. Use the manage link from your confirmation to get the meeting link.';
    end if;
    v_capacity := public.jsonb_int_between(v_block->'capacity', 1, 500, 0);
    if v_capacity = 0 or (select count(*) from public.creator_webinar_registrations
                          where creator_id = v_creator_id and block_id = p_block_id) >= v_capacity then
      raise exception 'This webinar is full.';
    end if;
  else
    if coalesce(v_block->>'filePath', '') !~ ('^' || v_creator_id::text || '/[A-Za-z0-9._-]{1,180}$') then
      raise exception 'The creator has not attached a valid file.';
    end if;
  end if;

  insert into public.orders (
    creator_id, creator_handle, block_id, block_type, title,
    amount_paise, platform_fee_paise, creator_amount_paise,
    customer_name, customer_email, customer_phone, customer_note, marketing_consent, source,
    appointment_id, file_path, file_name, linked_account_id
  )
  values (
    v_creator_id, v_handle, p_block_id, v_block->>'type',
    left(coalesce(nullif(trim(v_block->>'title'), ''), 'Purchase'), 200),
    v_amount, v_fee, v_amount - v_fee,
    trim(p_customer_name), v_email, v_phone, coalesce(p_customer_note, ''), coalesce(p_marketing_consent, false), v_source,
    v_appointment.id,
    case when v_block->>'type' = 'download' then v_block->>'filePath' end,
    case when v_block->>'type' = 'download' then left(regexp_replace(coalesce(v_block->>'fileName', 'download'), '[\r\n"]', '', 'g'), 180) end,
    v_account.razorpay_account_id
  )
  returning * into v_order;

  return v_order;
end;
$$;

revoke all on function public.prepare_paid_order(text, text, text, text, text, text, boolean, timestamptz, text, integer) from public, anon, authenticated;
grant execute on function public.prepare_paid_order(text, text, text, text, text, text, boolean, timestamptz, text, integer) to service_role;

-- Razorpay order creation failed: release the hold.
create or replace function public.abandon_paid_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  update public.orders set status = 'failed', fulfillment_status = 'failed', fulfillment_error = 'checkout_not_started'
  where id = p_order_id and status = 'created' and razorpay_payment_id is null
  returning * into v_order;
  if v_order.appointment_id is not null then
    update public.appointments set status = 'expired', hold_expires_at = now()
    where id = v_order.appointment_id and status = 'pending_payment';
  end if;
end;
$$;

revoke all on function public.abandon_paid_order(uuid) from public, anon, authenticated;
grant execute on function public.abandon_paid_order(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Fulfilment (idempotent: verify-payment and the webhook may both call it)
-- ---------------------------------------------------------------------------

create or replace function public.fulfill_paid_order(p_order_id uuid, p_payment_id text, p_amount_paise integer)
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
  needs_refund boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_order public.orders;
  v_appointment public.appointments;
  v_registration public.creator_webinar_registrations;
  v_blocks jsonb;
  v_block jsonb;
  v_capacity integer;
  v_webinar_start timestamptz;
  v_meeting_url text;
  v_location text;
  v_error text;
begin
  if p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid payment id.' using errcode = '22023';
  end if;

  select * into v_order from public.orders as o where o.id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if v_order.razorpay_payment_id is not null and v_order.razorpay_payment_id <> p_payment_id then
    -- A second successful payment for the same order: report it so the caller refunds it.
    order_id := v_order.id; block_type := v_order.block_type; fulfillment_status := v_order.fulfillment_status;
    fulfillment_error := 'duplicate_payment'; manage_token := v_order.manage_token; needs_refund := true;
    return next;
    return;
  end if;
  if p_amount_paise is distinct from v_order.amount_paise then
    raise exception 'Payment amount does not match the order.' using errcode = '22023';
  end if;

  if v_order.status = 'created' or v_order.status = 'failed' then
    update public.orders as o
    set status = 'paid', razorpay_payment_id = p_payment_id, paid_at = now()
    where o.id = v_order.id
    returning * into v_order;

    insert into public.creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source)
    select v_order.creator_id, 'purchase', v_order.block_id, (now() at time zone 'UTC')::date, 1, v_order.source
    where v_order.creator_id is not null
    on conflict (creator_id, event_type, block_id, event_date, source)
    do update set event_count = public.creator_storefront_analytics.event_count + 1;
  end if;

  if v_order.fulfillment_status = 'pending' and v_order.status = 'paid' then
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
          -- Late payments (hold expired) still confirm if nobody else took the time.
          update public.appointments as a
          set status = 'confirmed', is_paid = true, hold_expires_at = null
          where a.id = v_appointment.id
          returning * into v_appointment;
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
    end if;

    update public.orders as o
    set fulfillment_status = case when v_error is null then 'fulfilled' else 'failed' end,
        fulfillment_error = v_error,
        registration_id = coalesce(v_registration.id, o.registration_id)
    where o.id = v_order.id
    returning * into v_order;
  end if;

  if v_order.appointment_id is not null and v_appointment.id is null then
    select * into v_appointment from public.appointments as a where a.id = v_order.appointment_id;
  end if;
  if v_order.registration_id is not null and v_registration.id is null then
    select * into v_registration from public.creator_webinar_registrations as r where r.id = v_order.registration_id;
  end if;

  if v_order.fulfillment_status = 'fulfilled' and v_order.creator_id is not null then
    select details.meeting_url, details.location into v_meeting_url, v_location
    from public.get_block_private_details(v_order.creator_id, v_order.block_id) as details;
  end if;

  order_id := v_order.id;
  block_type := v_order.block_type;
  fulfillment_status := v_order.fulfillment_status;
  fulfillment_error := v_order.fulfillment_error;
  -- Hand out the token of the record the buyer will manage.
  manage_token := case
    when v_order.block_type = 'booking' and v_appointment.id is not null then v_appointment.manage_token
    when v_order.block_type = 'webinar' and v_registration.id is not null then v_registration.manage_token
    else v_order.manage_token end;
  appointment_id := v_appointment.id;
  registration_id := v_registration.id;
  starts_at := coalesce(v_appointment.starts_at, v_registration.starts_at);
  ends_at := v_appointment.ends_at;
  meeting_url := v_meeting_url;
  location := v_location;
  file_path := case when v_order.fulfillment_status = 'fulfilled' and v_order.status in ('paid', 'partially_refunded') then v_order.file_path end;
  file_name := v_order.file_name;
  needs_refund := v_order.fulfillment_status = 'failed' and v_order.status = 'paid';
  return next;
end;
$$;

revoke all on function public.fulfill_paid_order(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.fulfill_paid_order(uuid, text, integer) to service_role;

-- Idempotent per Razorpay refund id. Full refunds release what was bought.
create or replace function public.record_order_refund(p_order_id uuid, p_refund_id text, p_amount_paise integer)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  if p_refund_id is null or p_refund_id !~ '^rfnd_[A-Za-z0-9]{6,40}$' or p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'Invalid refund.' using errcode = '22023';
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  if p_refund_id = any (v_order.razorpay_refund_ids) then
    return v_order;
  end if;

  update public.orders
  set refunded_paise = least(amount_paise, refunded_paise + p_amount_paise),
      razorpay_refund_ids = array_append(razorpay_refund_ids, p_refund_id),
      status = case when refunded_paise + p_amount_paise >= amount_paise then 'refunded' else 'partially_refunded' end,
      refunded_at = now()
  where id = p_order_id
  returning * into v_order;

  if v_order.status = 'refunded' then
    update public.appointments set status = 'cancelled', cancelled_by = 'creator'
    where id = v_order.appointment_id and status in ('confirmed', 'pending_payment');
    delete from public.creator_webinar_registrations where id = v_order.registration_id;
  end if;
  return v_order;
end;
$$;

revoke all on function public.record_order_refund(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.record_order_refund(uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Creator reporting
-- ---------------------------------------------------------------------------

create or replace function public.get_creator_order_totals(p_days integer default 30)
returns table (
  paid_count bigint,
  gross_paise bigint,
  platform_fee_paise bigint,
  creator_paise bigint,
  refunded_paise bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(*),
    coalesce(sum(o.amount_paise), 0),
    coalesce(sum(o.platform_fee_paise), 0),
    coalesce(sum(o.creator_amount_paise), 0),
    coalesce(sum(o.refunded_paise), 0)
  from public.orders as o
  where o.creator_id = auth.uid()
    and o.status in ('paid', 'refunded', 'partially_refunded')
    and o.paid_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 3650));
$$;

revoke all on function public.get_creator_order_totals(integer) from public, anon;
grant execute on function public.get_creator_order_totals(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Manage links, consent and erasure now cover orders
-- ---------------------------------------------------------------------------

create or replace function public.resolve_manage_token(p_token text)
returns table (record_type text, record_id uuid, creator_id uuid, customer_email text)
language sql
stable
security definer
set search_path = ''
as $$
  select 'appointment', appointment.id, appointment.creator_id, appointment.customer_email
  from public.appointments as appointment
  where p_token ~ '^[0-9a-f]{64}$' and appointment.manage_token = p_token
  union all
  select 'download', lead.id, lead.creator_id, lead.customer_email
  from public.creator_leads as lead
  where p_token ~ '^[0-9a-f]{64}$' and lead.manage_token = p_token
  union all
  select 'webinar', registration.id, registration.creator_id, registration.customer_email
  from public.creator_webinar_registrations as registration
  where p_token ~ '^[0-9a-f]{64}$' and registration.manage_token = p_token
  union all
  select 'order', o.id, o.creator_id, o.customer_email
  from public.orders as o
  where p_token ~ '^[0-9a-f]{64}$' and o.manage_token = p_token and o.erased_at is null
  limit 1;
$$;

revoke all on function public.resolve_manage_token(text) from public, anon, authenticated;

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
    meeting_url := case when v_appointment.status = 'confirmed' then v_details.meeting_url end;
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

revoke all on function public.get_customer_record(text) from public;
grant execute on function public.get_customer_record(text) to anon, authenticated;

create or replace function public.withdraw_customer_consent(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref record;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    raise exception 'This link is no longer valid.';
  end if;
  update public.creator_leads set marketing_consent = false
  where creator_id = v_ref.creator_id and customer_email = lower(v_ref.customer_email);
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = v_ref.creator_id and customer_email = lower(v_ref.customer_email);
  update public.orders set marketing_consent = false
  where (creator_id = v_ref.creator_id or (v_ref.creator_id is null and id = v_ref.record_id))
    and lower(customer_email) = lower(v_ref.customer_email);
end;
$$;

revoke all on function public.withdraw_customer_consent(text) from public;
grant execute on function public.withdraw_customer_consent(text) to anon, authenticated;

-- Orders are anonymised, not deleted: amounts and Razorpay ids are kept for tax and dispute records.
create or replace function public.erase_contact_for_creator(p_creator_id uuid, p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_total integer := 0;
  v_count integer;
begin
  update public.orders
  set customer_name = 'Erased customer',
      customer_email = 'erased@invalid',
      customer_phone = null,
      customer_note = '',
      marketing_consent = false,
      erased_at = now()
  where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.appointments where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_leads where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_webinar_registrations where creator_id = p_creator_id and lower(customer_email) = v_email;
  get diagnostics v_count = row_count; v_total := v_total + v_count;
  delete from public.creator_contact_profiles where creator_id = p_creator_id and email = v_email;
  return v_total;
end;
$$;

revoke all on function public.erase_contact_for_creator(uuid, text) from public, anon, authenticated;

create or replace function public.erase_customer_data(p_token text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref record;
begin
  select * into v_ref from public.resolve_manage_token(p_token);
  if v_ref.record_id is null then
    raise exception 'This link is no longer valid.';
  end if;
  if v_ref.creator_id is null then
    -- Creator account is gone; only the order itself remains.
    update public.orders
    set customer_name = 'Erased customer', customer_email = 'erased@invalid', customer_phone = null,
        customer_note = '', marketing_consent = false, erased_at = now()
    where id = v_ref.record_id;
    return 1;
  end if;
  return public.erase_contact_for_creator(v_ref.creator_id, v_ref.customer_email);
end;
$$;

revoke all on function public.erase_customer_data(text) from public;
grant execute on function public.erase_customer_data(text) to anon, authenticated;

drop function if exists public.get_creator_contacts();
create function public.get_creator_contacts()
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

create or replace function public.withdraw_creator_contact_consent(p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to manage contacts.' using errcode = '42501';
  end if;
  update public.creator_leads set marketing_consent = false
  where creator_id = auth.uid() and customer_email = lower(trim(p_email));
  update public.creator_webinar_registrations set marketing_consent = false
  where creator_id = auth.uid() and customer_email = lower(trim(p_email));
  update public.orders set marketing_consent = false
  where creator_id = auth.uid() and lower(customer_email) = lower(trim(p_email));
end;
$$;

revoke all on function public.withdraw_creator_contact_consent(text) from public, anon;
grant execute on function public.withdraw_creator_contact_consent(text) to authenticated;
