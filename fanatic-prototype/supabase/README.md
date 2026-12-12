# Supabase setup and deploy runbook

Fanatic uses Supabase Auth, Postgres (RLS + `security definer` RPCs), Storage, and Edge Functions. Payments use **Razorpay Route**: buyers pay Fanatic's Razorpay account, each order carries a transfer of the creator's share to the creator's linked account, and Fanatic keeps the platform fee. Fanatic never stores card, UPI, PAN, or full bank details.

## Deploy order (zero-downtime)

Always **database → Edge Functions → frontend**. Every migration is backward compatible with the previous frontend. The new frontend is **not** compatible with an older database: for example, it selects `appointments.is_paid`.

1. Apply migrations in the SQL editor, in filename order. Each file runs in one transaction; if it fails, nothing is applied.
2. Deploy Edge Functions and set the secrets.
3. Deploy the frontend (`npm run build`).

### 1. Migrations

| File | What it does |
|---|---|
| `20261211000000_creator_storefronts.sql` | Storefront drafts and published pages |
| `20261211010000_creator_page_features.sql` | Social and design settings |
| `20261211020000_appointments.sql` | Free bookings |
| `20261211030000_creator_media_storage.sql` | Public `creator-media` bucket |
| `20261211040000_dashboard_features.sql` | Aggregate analytics, customer summary |
| `20261212000000_creator_offerings.sql` | Private downloads, leads, webinars, landing pages |
| `20261212010000_security_hardening.sql` | Server-side publishing, column grants, handle uniqueness, abuse caps. **Pre-flight**: refuses to run if two rows publish the same handle |
| `20261212020000_feature_gaps.sql` | Creator timezone; unpublish; booking buffers, notice, daily cap, window, days off, paid holds; customer manage links (`/m/<token>`): view, cancel, withdraw consent, erase; unified contacts with tags and notes; landing-page slug lock |
| `20261212030000_payments.sql` | Payout accounts, orders, webhook idempotency, checkout/fulfil/refund functions; erasure anonymises orders instead of deleting them |
| `20261213000000_email.sql` | Transactional email outbox (`email_outbox`, `enqueue_email`), AFTER triggers on appointments, orders, leads and webinar registrations, reminders, broadcasts with caps, suppressions/unsubscribe, creator email preferences. Additive (new `email_*` objects + triggers that never block the write); inert until `email-dispatch` runs with Resend configured. Re-runnable; rollback in the header. See "Email" |
| `20261213010000_commerce.sql` | Discount codes (`discount_codes`, `preview_discount_code` with per-creator guess limits), order add-ons (child `orders` rows via `orders.parent_order_id`), ₹0 checkouts without Razorpay, paid questions (`creator_questions`, block type `question`), GST tax profile + gapless per-FY invoices (`order_invoices`). New checkout path `prepare_checkout` / `fulfill_checkout` / `fulfill_free_checkout` / `record_checkout_refund`; `prepare_paid_order`, `fulfill_paid_order` and `record_order_refund` are unchanged, so the previous functions keep working. Widens `orders_block_type_check` (+`question`), allows `amount_paise = 0`. Re-runnable; rollback in the header. See "Commerce" |
| `20261213020000_platform.sql` | Custom domains (claim, DNS-verified, `resolve_custom_domain` for the host worker; `platform_reserved_domains`), creator tracking pixel IDs (`get_published_tracking_pixels`), media kit draft/publish (`/k/<handle>`, sanitised public copy, 30-day aggregate stats). Additive only; safe to re-run |
| `20261213030000_integrations.sql` | Google Calendar (encrypted OAuth tokens, synced busy blocks, calendar job queue, `appointments.google_event_id` / `google_meet_url`), Instagram AutoDM (rules, comment events kept 30 days, reply jobs), AI design daily quota. Replaces `get_available_appointment_slots` (same signature; busy filter is a no-op with nothing connected) and, only if unchanged since `payments.sql` (md5 guard), `get_customer_record` to show a generated Meet link. Adds a BEFORE INSERT busy-time guard and an AFTER trigger on `appointments` (no-ops unless Google is connected). Re-runnable; rollback in the header. See "Integrations" |
| `20261213040000_memberships.sql` | Recurring memberships (Razorpay Subscriptions): plans, memberships, per-payment charges and Route transfers, private community links (split out of `published_blocks` by a trigger), member page (`/ms/<token>`), studio list/stats, members in Contacts. Replaces `get_creator_contacts()` (same return type). Erasure hooks in through a trigger on `creator_contact_profiles`; `erase_*` signatures are unchanged. Re-runnable; rollback in the header |

The last three files are safe to re-run. Rollback notes are in the header of each file.

**Blast radius:** `020000` replaces `create_creator_appointment` (it now returns a row instead of a uuid) and `capture_creator_lead` (it now returns `lead_id, manage_token`). The old frontend still books and delivers downloads, but `.ics` files have a wrong UID until the new frontend ships.

### 2. Edge Functions

From `fanatic-prototype/` after `supabase link --project-ref <ref>`:

```sh
supabase functions deploy deliver-free-download
supabase functions deploy create-checkout
supabase functions deploy verify-payment
supabase functions deploy order-access
supabase functions deploy refund-order
supabase functions deploy payout-onboarding
supabase functions deploy delete-account
supabase functions deploy razorpay-webhook --no-verify-jwt   # Razorpay can't send a Supabase JWT; it's authenticated by HMAC
# memberships (inert until RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET is set and VITE_FEATURE_MEMBERSHIPS=1)
supabase functions deploy create-subscription
supabase functions deploy cancel-subscription
supabase functions deploy razorpay-subscription-webhook --no-verify-jwt
# email (answers 503 and leaves mail queued until the email secrets are set; UI behind VITE_FEATURE_EMAIL=1)
supabase functions deploy email-dispatch --no-verify-jwt      # pg_cron calls it with CRON_SECRET, not a JWT
supabase functions deploy email-unsubscribe --no-verify-jwt   # mail clients' one-click POST carries no JWT; HMAC token
# custom domains (answers 503 until CUSTOM_DOMAIN_TARGET is set; UI behind VITE_FEATURE_CUSTOM_DOMAINS=1)
supabase functions deploy verify-domain
# integrations (each answers 503 until its secrets are set; UI behind VITE_FEATURE_GOOGLE_CALENDAR / _INSTAGRAM_AUTODM / _AI_DESIGN)
supabase functions deploy google-oauth --no-verify-jwt        # Google's redirect carries no JWT; POST actions verify it themselves
supabase functions deploy instagram-oauth --no-verify-jwt     # same, for Instagram's redirect
supabase functions deploy instagram-webhook --no-verify-jwt   # Meta signs with X-Hub-Signature-256
supabase functions deploy integrations-cron --no-verify-jwt   # pg_cron calls it with CRON_SECRET
supabase functions deploy ai-design
```

| Function | Caller | Auth |
|---|---|---|
| `deliver-free-download` | Visitor | anon key; records the lead and returns a 60-second signed URL and a manage token |
| `create-checkout` | Visitor | anon key; price comes from the published block, never the browser |
| `verify-payment` | Visitor | anon key + Razorpay checkout signature; re-reads the payment from Razorpay and captures it if only authorized |
| `order-access` | Visitor | manage token; re-downloads a paid file (`orderId` picks an add-on in the same checkout) |
| `refund-order` | Creator | JWT + RLS ownership; `reverse_all` pulls the transfer back from the creator |
| `payout-onboarding` | Creator | JWT; creates the linked account, stakeholder and Route product, and configures settlement |
| `delete-account` | Creator | JWT + typed handle; refuses while paid sessions are upcoming |
| `razorpay-webhook` | Razorpay | `X-Razorpay-Signature` HMAC; dedupes on `x-razorpay-event-id` |
| `create-subscription` | Visitor | anon key; price from the published membership block; creates or reuses the Razorpay Plan, creates the Subscription. `action: "confirm"` verifies the checkout signature and returns the member token |
| `cancel-subscription` | Member or creator | member token, or JWT + ownership; active members cancel at cycle end, others immediately |
| `verify-domain` | Creator | JWT; `action: "config"` returns the CNAME target; `"verify"` checks TXT `_fanatic.<domain>` over DNS-over-HTTPS (Cloudflare) and records the result through service-role-only SQL (one check per 10 s) |
| `email-dispatch` | pg_cron | `Authorization: Bearer <CRON_SECRET>` (constant-time); sends queued email through Resend with `Idempotency-Key` = outbox id |
| `email-unsubscribe` | Mail client / visitor | HMAC token (`EMAIL_UNSUBSCRIBE_SECRET`); `GET` only redirects to `/u/<token>`, `POST` unsubscribes |
| `razorpay-subscription-webhook` | Razorpay | HMAC with `RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET`; dedupes on `sub:<event id>`; on `subscription.charged` transfers the creator's share per payment (idempotent) |
| `google-oauth` | Creator / Google | POST: JWT (`start` returns the consent URL with PKCE + single-use 10-min state, `sync`, `disconnect` revokes at Google). GET: Google's redirect, authenticated by the state; stores encrypted tokens and 302s to `APP_URL/?integration=google&result=…` |
| `instagram-oauth` | Creator / Instagram | POST: JWT (`start`, `media` lists recent posts for the rule editor, `disconnect`). GET: Instagram's redirect (state); long-lived token encrypted, webhook subscription, 302 to the studio |
| `instagram-webhook` | Meta | GET verify challenge (`IG_WEBHOOK_VERIFY_TOKEN`); POST `X-Hub-Signature-256` HMAC over the raw body (constant-time); idempotent per comment id. `?callback=deauthorize` / `data-deletion`: Meta `signed_request` |
| `integrations-cron` | pg_cron | `Authorization: Bearer <CRON_SECRET>` (constant-time); busy sync, Instagram token refresh, calendar and DM jobs, retention |
| `ai-design` | Creator | JWT; per-creator daily quota in SQL; prompt ≤ 500 chars; returns `{ patch, summary }` validated against an allowlist |

### 3. Secrets

```sh
supabase secrets set RAZORPAY_KEY_ID=rzp_test_xxx RAZORPAY_KEY_SECRET=xxx RAZORPAY_WEBHOOK_SECRET=xxx PLATFORM_FEE_BPS=500
# optional: linked-account business category (confirm the values against Razorpay's category list)
supabase secrets set RAZORPAY_LA_CATEGORY=education RAZORPAY_LA_SUBCATEGORY=elearning
# memberships: until this is set, create/cancel-subscription and the webhook answer 503 "isn't set up yet"
supabase secrets set RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET=xxx   # may equal RAZORPAY_WEBHOOK_SECRET
# APP_URL (https origin, shared with the email functions) puts the member page link in membership emails
# custom domains: the hostname creators CNAME their domain to (see "Link previews and custom domains")
supabase secrets set CUSTOM_DOMAIN_TARGET=domains.fanatic.page
# email: until all five are set, email-dispatch answers 503 and mail stays queued (see "Email")
supabase secrets set RESEND_API_KEY=re_xxx EMAIL_FROM=notify@mail.example.com APP_URL=https://app.example.com \
  EMAIL_UNSUBSCRIBE_SECRET=$(openssl rand -base64 48) CRON_SECRET=$(openssl rand -hex 32)
# optional: EMAIL_BATCH_SIZE (default 40, max 200), EMAIL_SENDS_PER_SECOND (default 2 = Resend's default limit)
# integrations (see "Integrations"): shared by Google and Instagram; APP_URL and CRON_SECRET as above
supabase secrets set INTEGRATIONS_ENCRYPTION_KEY=$(openssl rand -base64 32)
supabase secrets set GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com GOOGLE_CLIENT_SECRET=xxx \
  GOOGLE_REDIRECT_URI=https://<ref>.supabase.co/functions/v1/google-oauth
supabase secrets set IG_APP_ID=xxx IG_APP_SECRET=xxx IG_WEBHOOK_VERIFY_TOKEN=$(openssl rand -hex 24) \
  IG_REDIRECT_URI=https://<ref>.supabase.co/functions/v1/instagram-oauth
supabase secrets set ANTHROPIC_API_KEY=sk-ant-xxx
# optional: INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS (rotation), GOOGLE_BUSY_DAYS (7-60, default 60), GOOGLE_SYNC_BATCH (default 50),
#   IG_GRAPH_VERSION (default v24.0), IG_HOURLY_DM_CAP (default 180), IG_DAILY_DM_CAP (default 1000),
#   AI_DESIGN_MODEL (default claude-opus-5-5), AI_DESIGN_DAILY_LIMIT (default 20), AI_DESIGN_GLOBAL_DAILY_LIMIT (default 0 = off)
```

- `PLATFORM_FEE_BPS`: Fanatic's fee in basis points (500 = 5%, maximum 5000). It must cover Razorpay's gateway fee plus GST: Razorpay charges the platform account, and transfers come out of the platform balance. A fee below the gateway cost makes transfers fail.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase. Never put the service-role key or any Razorpay secret in a `VITE_` or `NEXT_PUBLIC_` variable.
- Start with **test-mode** keys. Switch to live keys only after a test-mode end-to-end run (see below).

### 4. Razorpay dashboard

1. Enable **Route** on the account. Razorpay has to approve this for marketplaces.
2. **Webhooks**: add `https://<ref>.supabase.co/functions/v1/razorpay-webhook` with the same secret as `RAZORPAY_WEBHOOK_SECRET`. Events: `payment.captured`, `order.paid`, `refund.processed`, `transfer.processed`, and the Route account/product activation events. The webhook re-reads activation status from the API, so the payload shape doesn't matter.
3. Auto-capture is recommended. Without it, `verify-payment` captures authorized payments itself, and transfers run on capture.
4. Memberships: enable **Subscriptions** on the account, then add a second webhook `https://<ref>.supabase.co/functions/v1/razorpay-subscription-webhook` with `RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET` and the events `subscription.authenticated`, `.activated`, `.charged`, `.pending`, `.halted`, `.cancelled`, `.completed`. Subscription payments carry no Fanatic order, so `razorpay-webhook` ignores them. Turn the UI on with `VITE_FEATURE_MEMBERSHIPS=1`.

### 5. Auth and app config

- Workspace `.env` (one folder above `fanatic-prototype`): `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (or the `NEXT_PUBLIC_SUPABASE_*` equivalents). These are public browser values.
- Auth → URL configuration: the site URL and redirect URLs for local and production origins.

## Link previews and custom domains

The host worker (`worker/index.js`) rewrites `<head>` for HTML GETs to `/s/<handle>`, `/p/<handle>/<slug>` and `/k/<handle>` with the creator's title, description, Open Graph and Twitter tags (escaped; 1.5 s timeout; cached 60 s; any failure serves plain `index.html`; unknown or unpublished pages get `noindex`). It reads published data through the public RPCs with the **anon key** only.

- Build: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` must be set at build time (they fill the `fanatic:supabase-*` meta tags in `index.html`). Alternatively set worker env `SUPABASE_URL` / `SUPABASE_ANON_KEY`; env wins. Without either, previews fall back to the generic tags.
- Worker env (optional): `PLATFORM_HOSTS` = comma-separated hosts that are never custom domains (e.g. `fanatic.page,www.fanatic.page`); set it so the main site skips the domain lookup. `CUSTOM_DOMAINS=0` disables custom-domain handling in the worker entirely.

Custom domains are behind `VITE_FEATURE_CUSTOM_DOMAINS=1`. Operator steps:

1. Apply `20261213020000_platform.sql`. Add every platform hostname to the blocklist so nobody can claim it: `insert into public.platform_reserved_domains (suffix, note) values ('<your-apex>', 'platform') on conflict do nothing;` (blocks the apex and all subdomains).
2. Hosting: terminate TLS for arbitrary creator hostnames and route them to the same worker. On Cloudflare: **SSL for SaaS / Custom Hostnames** on the zone, a fallback origin (e.g. `domains.fanatic.page`, proxied) pointing at the worker, and a worker route `*/*` for custom hostnames. Add each verified domain as a custom hostname (API or dashboard) once the creator's status shows Verified; remove it when they remove the domain.
3. `supabase secrets set CUSTOM_DOMAIN_TARGET=<fallback origin hostname>` and deploy `verify-domain`. The Settings panel shows the creator TXT `_fanatic.<domain>` = token and CNAME `<domain>` -> target (ALIAS/ANAME at the apex).
4. Build the frontend with `VITE_FEATURE_CUSTOM_DOMAINS=1`; set worker `PLATFORM_HOSTS`.
5. Verify: add a test subdomain, create both records, press Check, then open `https://<domain>/` (storefront), `/s/<other-handle>` (404) and confirm the studio never renders there.

Ownership is proven by TXT only; a pending claim doesn't block anyone, and a later successful proof moves the domain to the new owner. Verified domains are not re-checked automatically: remove the custom hostname at the edge if a creator loses the domain.

## Email

Transactional outbox: database triggers queue rows in `email_outbox` in the same transaction as the booking, order, lead or registration (a failing email never blocks the write). `email-dispatch` sends them through Resend. Until it runs with all secrets set, nothing is sent and transactional rows **expire after 48 h**, so switching email on later never sends stale mail.

| Event | Customer gets | Creator gets (Settings → Email toggles) |
|---|---|---|
| Free booking confirmed | `booking_confirmed` (+ `.ics`, join link if allowed, manage link) | `new_booking_creator` |
| Booking cancelled (future) | `booking_cancelled` (+ CANCEL `.ics`) | `booking_cancelled_creator` when the customer cancelled |
| Paid order fulfilled | `order_receipt` (₹ amount, payment id, manage link; `.ics` for sessions) | `new_sale_creator` |
| Free / signup download | `download_ready` (manage link; "Download again" there) | `new_lead_creator` |
| Free webinar registration | `webinar_registered` (+ `.ics`) | `new_lead_creator` |
| ~24 h and ~1 h before start | `booking_reminder` / `webinar_reminder` (once each; cancelled skipped) | |

**Setup** (Resend account and domain are operator steps):

1. Resend: add and verify the sending domain (SPF + DKIM records; add a DMARC record), create an API key with "Sending access".
2. Apply `20261213000000_email.sql`, deploy `email-dispatch` and `email-unsubscribe` (both `--no-verify-jwt`), set the five secrets above. `APP_URL` is the app's https origin (manage links `/m/…`, unsubscribe page `/u/…`). `EMAIL_FROM` must be on the verified domain; mail goes out as `"<Creator> via Fanatic" <EMAIL_FROM>`, creator alerts as `"Fanatic"`.
3. Schedule the dispatcher every minute (Database → Extensions: enable `pg_cron` and `pg_net`; the migration itself doesn't need them):

```sql
select vault.create_secret('<CRON_SECRET value>', 'email_cron_secret');
select cron.schedule('email-dispatch', '* * * * *', $$
  select net.http_post(
    url := 'https://<ref>.supabase.co/functions/v1/email-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'email_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000);
$$);
-- pause: select cron.unschedule('email-dispatch');   rotate: update the secret in both places
```

4. Build the frontend with `VITE_FEATURE_EMAIL=1`. Settings → Email shows "Sending is on" once a run succeeds (heartbeat within 15 min); broadcasts and test emails are refused until then.

**Delivery:** each run claims up to `EMAIL_BATCH_SIZE` rows (`FOR UPDATE SKIP LOCKED`, transactional before broadcasts), sends at `EMAIL_SENDS_PER_SECOND`, and stops early on 401/403/429 (rows are released, not burned). Retries back off 1 min × 4ⁿ (max 6 h), failing after 5 attempts; rows stuck in `sending` for 10 min are recovered, and Resend's `Idempotency-Key` (outbox id, 24 h) stops duplicates. `last_error` holds codes only (`resend_422_validation_error`, …). Sent/failed rows are purged after 30 days. Per-recipient cap: 20 customer emails an hour.

**Broadcasts:** plain text, subject ≤ 150, body ≤ 20,000; to everyone who consented (leads, webinars, orders) or one contact tag, minus unsubscribes. Caps: 2 per creator per 24 h, ≤ 5,000 recipients, published page, confirmed account email. Every broadcast carries `List-Unsubscribe` (one-click POST to `email-unsubscribe`) and a footer link to `/u/<token>`; unsubscribing records a suppression and withdraws consent. A fresh opt-in lifts it. Erasure deletes the contact's outbox rows and suppression.

**Contract for other features** (`service_role` / security definer callers): `enqueue_email(creator_id, 'notice', to_email, to_name, payload, dedupe_key)` with payload `{subject (required, ≤150), heading?, lines?: text[] (≤30, each ≤10,000), cta_label?, cta_url?: https URL or app path "/…", reply_to_creator?: bool}`. Lengths are clamped and unsafe links dropped; a wrong structure raises 22023. Bad addresses are skipped silently; a repeated `dedupe_key` is ignored. Guard calls with `to_regprocedure('public.enqueue_email(uuid,text,text,text,jsonb,text)')` so the feature works without this migration.

**Operate:**

```sql
select kind, status, count(*) from public.email_outbox where created_at > now() - interval '1 day' group by 1, 2;
select last_error, count(*) from public.email_outbox where status = 'failed' group by 1 order by 2 desc;
select * from public.email_dispatch_status;
```

## Payment lifecycle

```
create-checkout ─ prepare_paid_order (validates price, payout status, slot hold 15 min, rate limits)
               └ Razorpay POST /v1/orders {transfers:[{account, amount: creator share}]}
browser Checkout ─ verify-payment ─ signature + GET payment (+capture) ─ fulfill_paid_order
razorpay-webhook (payment.captured / order.paid) ─ fulfill_paid_order        (idempotent, backstop)
fulfil failed (slot taken, webinar full) ─ automatic full refund with reverse_all
refund-order / refund.processed ─ record_order_refund (idempotent per refund id; a full refund cancels the booking)
```

Late payments (after the 15-minute hold) still confirm if the time is free; otherwise they are refunded automatically.

## Commerce

Apply `20261213010000_commerce.sql`, then redeploy `create-checkout`, `verify-payment`, `razorpay-webhook`, `order-access` and `refund-order` (they need the migration; the previous versions keep working against it). No new secrets.

```
create-checkout ─ preview_discount_code (counts failed guesses) ─ prepare_checkout (offer + optional add-on row, server prices)
  total ₹0 ─ fulfill_free_checkout (code re-checked under lock, no Razorpay, no fee, no transfer)
  total ≥ ₹1 ─ Razorpay order for the total, one transfer for the creator's share of both rows
verify-payment / webhook ─ fulfill_checkout (fulfils offer then add-on, counts the code use, issues the GST invoice)
refund-order / refund.processed ─ record_checkout_refund (idempotent per refund id across the checkout)
```

- Discount codes: preview answers one generic message for unknown, expired, used-up and wrong-offer codes. 30 failed guesses per creator in 10 minutes block code checks for that creator for up to 20 minutes. 100% codes need a usage limit.
- Add-on: a paid download (it may be hidden) at an optional add-on price, stored as a child order row (`parent_order_id`), so Income, refunds and contacts see each item. Razorpay ids live on the parent row.
- Paid questions: a buyer pays and asks (≤ 2,000 chars); the creator answers (≤ 10,000) with `answer_creator_question`, which queues one `notice` email when the email migration is applied. Overdue questions are refunded through `refund-order`.
- GST invoices: only for creators who save a GST profile as registered. 18% GST-inclusive, CGST+SGST when the buyer's state matches the creator's, IGST otherwise; numbered `PREFIX/YY-YY/NNNNNN` per creator per financial year (≤ 16 characters) from a locked counter, so numbers have no gaps. Refunds don't create credit notes. **Rates, SAC code and wording must be confirmed with a CA before launch.**

## Verify a deploy (test mode)

1. Creator: Income → Set up payouts with Razorpay's test details, then Refresh status until it shows Active.
2. Make a booking block Paid at ₹1, then Publish.
3. Visitor: book and pay with a Razorpay test card or UPI `success@razorpay`. Check that the confirmation shows the meeting link, calendar file and manage link.
4. Creator: the order appears in Income and the booking shows a Paid badge. Refund it: the order shows Refunded and the booking is cancelled.
5. Open the manage link and check the status. Delete my details anonymises the order but keeps the amount.

## Integrations

Each one is inert until its secrets are set (its functions answer 503 "… isn't set up yet.") and its flag is on at build time: `VITE_FEATURE_GOOGLE_CALENDAR=1`, `VITE_FEATURE_INSTAGRAM_AUTODM=1`, `VITE_FEATURE_AI_DESIGN=1`. OAuth tokens are AES-256-GCM encrypted by the functions (key `INTEGRATIONS_ENCRYPTION_KEY`, bound to provider + creator + field) and stored in `creator_integration_tokens`, which has RLS on and no client grants: no browser session can read a token, even its own.

**Google Calendar** (scopes `openid email calendar.events calendar.freebusy`):

1. Google Cloud console: create a project and enable the Google Calendar API.
2. OAuth consent screen: External; app name, support email, authorised domain, privacy policy `<APP_URL>/privacy`; add the two calendar scopes. They are sensitive scopes: until Google verifies the app (submit with a demo video; plan for days to weeks), only listed test users can connect, and their refresh tokens expire after 7 days while the app is in Testing.
3. Credentials → OAuth client ID (Web application), authorised redirect URI `https://<ref>.supabase.co/functions/v1/google-oauth` (= `GOOGLE_REDIRECT_URI`).
4. Behaviour: busy times for the next `GOOGLE_BUSY_DAYS` are pulled into `creator_busy_blocks` about every 10 minutes (and right after connecting). Slots overlapping busy time plus the block's buffer disappear, and the insert trigger refuses overlapping bookings. Confirmed bookings become events on the primary calendar with the customer invited (`sendUpdates=all`, so Google emails the invite); if the block's location is Google Meet and it has no meeting link, the event gets a Meet link, shown on the customer's manage page. Cancelling deletes the event. Disconnect revokes the token at Google and clears busy times.

**Instagram AutoDM** (Instagram API with Instagram Login, professional accounts only):

1. Meta for Developers: create a Business app, add the Instagram product → "API setup with Instagram login". Its Instagram app ID and secret are `IG_APP_ID` / `IG_APP_SECRET`.
2. Business login settings: redirect URI `https://<ref>.supabase.co/functions/v1/instagram-oauth` (= `IG_REDIRECT_URI`); deauthorize callback `…/functions/v1/instagram-webhook?callback=deauthorize`; data deletion request URL `…/functions/v1/instagram-webhook?callback=data-deletion`.
3. Webhooks: callback `https://<ref>.supabase.co/functions/v1/instagram-webhook`, verify token `IG_WEBHOOK_VERIFY_TOKEN`, subscribe to `comments`.
4. **App review** is required before creators outside the app's roles can use it: Advanced Access for `instagram_business_basic`, `instagram_business_manage_comments` and `instagram_business_manage_messages` (screencast of connect → rule → DM, privacy policy, data deletion URL), plus Business Verification.
5. Behaviour: each comment is checked against the creator's enabled rules (whole-word, case-insensitive keywords; post-specific rules first). A match queues one private reply (text + link to `/s/<handle>` or a published `/p/<handle>/<slug>`) and an optional public reply. Limits: one DM per commenter per rule per 24 h, the 7-day private-reply window, `IG_HOURLY_DM_CAP` per account (under Meta's ~200 automated DMs an hour) and `IG_DAILY_DM_CAP`. Stored: comment id, media id, Instagram-scoped commenter id, rule and outcome; no names or comment text; purged after 30 days. Long-lived tokens (60 days) are refreshed by the cron when under 15 days remain.

**AI design assistant:** create an API key in the Anthropic Console (a workspace with a spend limit) as `ANTHROPIC_API_KEY`. Defaults: `claude-opus-5-5`, effort low, `max_tokens` 4096, 20 suggestions per creator per UTC day. Refusal fallback is on (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`). Only the current design (no image URLs), display name, bio and block titles are sent. The reply is checked against `DESIGN_PATCH_SCHEMA` in `functions/_shared/ai.ts` (update it when the design editor gains keys; `tests/integrations.test.mjs` checks it against `normalizeDesign`), and colour changes that would make text unreadable are dropped.

**Schedule the cron** every 2 minutes (pg_cron + pg_net, same pattern as Email; the vault secret holds `CRON_SECRET`):

```sql
select vault.create_secret('<CRON_SECRET value>', 'integrations_cron_secret');
select cron.schedule('integrations-cron', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://<ref>.supabase.co/functions/v1/integrations-cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'integrations_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
$$);
```

**Rotate the encryption key:** set the old key as `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` and a new `INTEGRATIONS_ENCRYPTION_KEY`. Tokens are re-encrypted on their next refresh; keep the previous key for 60 days (Instagram tokens refresh only in their last 15 days).

**Operate:**

```sql
select provider, status, count(*) from public.creator_integrations group by 1, 2;
select kind, status, count(*) from public.integration_jobs where created_at > now() - interval '1 day' group by 1, 2;
select kind, last_error, count(*) from public.integration_jobs where status = 'failed' group by 1, 2 order by 3 desc;
select outcome, count(*) from public.instagram_comment_events where created_at > now() - interval '1 day' group by 1;
```

## Data protection (DPDP)

- Every confirmation shows a private manage link (`/m/<64-hex token>`) with access, consent withdrawal, free-booking cancellation and erasure.
- Erasure deletes bookings, leads, registrations and contact notes for that creator and email. Orders are **anonymised**, not deleted, because amounts and Razorpay ids are kept for tax and dispute records.
- Analytics are daily aggregates with a sanitised source label: no cookies, visitor ids or IPs. A creator's own visits are excluded on the creator's browser.
- `/privacy` and `/terms` are **drafts that need legal review**. Add the Grievance Officer details before launch.

## Tests

```sh
npm test                 # unit tests (pricing, validation, availability, CSV, ICS, routes)
npm run build && npm run test:sites
docker run -d --rm --name fanatic-pgtest -e POSTGRES_PASSWORD=test postgres:17
bash supabase/tests/run_all.sh   # every migration on fresh DBs + 128 SQL checks (RLS, grants, booking engine, payments)
bash supabase/tests/50_email.sh  # email outbox, triggers, reminders, dispatch queue, broadcasts, unsubscribe (122 checks)
node --test tests/email.test.mjs # email templates, unsubscribe tokens, Resend client
bash supabase/tests/60_commerce.sh       # codes, add-ons, ₹0 checkouts, questions, GST invoices, races (139 checks)
node --test tests/commerce.test.mjs      # discount maths, GSTIN check character, GST split, FY, invoice CSV
bash supabase/tests/80_integrations.sh   # busy blocks vs slots (baseline-identical when unconnected), token RLS, job queue, AutoDM, AI quota (122 checks; FULL=1 applies every migration)
node --test tests/integrations.test.mjs  # AES-GCM, webhook HMAC, PKCE, keyword matching, design-patch allowlist
docker stop fanatic-pgtest
```

CI (`.github/workflows/ci.yml` at the repo root) runs all of these on every PR.

## Known limits

- Email (when set up): no refund or reschedule emails yet, and no Resend bounce/complaint webhook, so hard bounces are retried as failures instead of being suppressed. Without email, confirmations live on screen, in the `.ics` file, and on the manage link.
- Link previews: the host worker renders per-creator Open Graph for storefronts, landing pages and media kits (see "Link previews and custom domains"). Other paths keep the default `index.html` tags.
- Unknown paths render a 404 page with HTTP 200, because the host's SPA fallback serves `index.html`.
- Integrations: busy times can be up to ~10 minutes stale; a late-paid booking confirmed after its hold expired is not re-checked against busy time; the generated Meet link reaches customers through Google's invite and the manage page, not Fanatic's confirmation email; AutoDM links go to the page, not to a specific block. Calendar invites share the customer's name and email with the creator's Google account, so the privacy policy must say so.
- GST invoicing and TDS/TCS (section 194-O) for marketplace payouts need a legal and tax review before going live.
