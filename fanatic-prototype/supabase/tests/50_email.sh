#!/bin/bash
# Email outbox, triggers, reminders, consent/suppression, broadcasts and RLS on a fresh database.
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
export PSQL
DB=emailtest
A=eeeeeeee-0000-0000-0000-00000000000a
B=eeeeeeee-0000-0000-0000-00000000000b
C=eeeeeeee-0000-0000-0000-00000000000c
D=eeeeeeee-0000-0000-0000-00000000000d
$PSQL -U postgres -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
bash "$(dirname "$0")/apply_all.sh" $DB | grep -v '^applied'
q() { $PSQL -U postgres -d $DB -v ON_ERROR_STOP=1 -qtA 2>&1; }
as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
as_service() { printf "set role service_role;\n%s\n" "$1" | q; }
sql() { echo "$1" | q; }
ok=0; bad=0
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-110)"; ok=$((ok+1)); else echo "FAIL  $1  -> $out"; bad=$((bad+1)); fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | grep -v '^WARNING' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; ok=$((ok+1)); else echo "FAIL  $1  -> got '$out' want '$3'"; bad=$((bad+1)); fi; }
count() { sql "select count(*) from email_outbox where $1;"; }

# Supabase's auth.users has email columns; the shared stub doesn't. Add them here only.
sql "alter table auth.users add column if not exists email text, add column if not exists email_confirmed_at timestamptz;" >/dev/null
sql "insert into auth.users (id, email, email_confirmed_at) values
  ('$A','Creator@Example.com', now()), ('$B', 'b@example.com', now()), ('$C','c@example.com', null), ('$D','d@example.com', now());" >/dev/null
WEEK='[{"day":1,"enabled":true,"start":"00:00","end":"23:30"},{"day":2,"enabled":true,"start":"00:00","end":"23:30"},{"day":3,"enabled":true,"start":"00:00","end":"23:30"},{"day":4,"enabled":true,"start":"00:00","end":"23:30"},{"day":5,"enabled":true,"start":"00:00","end":"23:30"},{"day":6,"enabled":true,"start":"00:00","end":"23:30"},{"day":7,"enabled":true,"start":"00:00","end":"23:30"}]'
BLOCKS="[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"P\",\"copy\":\"\",\"active\":true},
 {\"id\":\"fb\",\"type\":\"booking\",\"title\":\"Free call\",\"active\":true,\"access\":\"free\",\"location\":\"Google Meet\",\"meetingUrl\":\"https://meet.example.com/f\",\"availability\":{\"timezone\":\"Asia/Kolkata\",\"durationMinutes\":30,\"windowDays\":5,\"weekly\":$WEEK}},
 {\"id\":\"pb\",\"type\":\"booking\",\"title\":\"Paid call\",\"active\":true,\"access\":\"paid\",\"price\":\"499\",\"meetingUrl\":\"https://zoom.example.com/c\",\"availability\":{\"timezone\":\"Asia/Kolkata\",\"durationMinutes\":30,\"windowDays\":5,\"weekly\":$WEEK}},
 {\"id\":\"fw\",\"type\":\"webinar\",\"title\":\"Free live\",\"active\":true,\"access\":\"free\",\"capacity\":50,\"timezone\":\"Asia/Kolkata\",\"startsAt\":\"2030-01-01T10:00:00Z\",\"meetingUrl\":\"https://zoom.example.com/fw\"},
 {\"id\":\"pw\",\"type\":\"webinar\",\"title\":\"Paid live\",\"active\":true,\"access\":\"paid\",\"price\":\"199\",\"capacity\":5,\"timezone\":\"Asia/Kolkata\",\"startsAt\":\"2030-01-02T10:00:00Z\",\"meetingUrl\":\"https://zoom.example.com/pw\"},
 {\"id\":\"ld\",\"type\":\"download\",\"title\":\"Guide\",\"active\":true,\"access\":\"lead\",\"filePath\":\"$A/guide.pdf\",\"fileName\":\"guide.pdf\"},
 {\"id\":\"pd\",\"type\":\"download\",\"title\":\"Ebook\",\"active\":true,\"access\":\"paid\",\"price\":\"99\",\"filePath\":\"$A/book.pdf\",\"fileName\":\"book.pdf\"}]"
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','mailer','Maya <b>','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $C "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$C','unconfirmed','C','', '[]');" >/dev/null
as_user $C "select 1 from publish_creator_storefront();" >/dev/null
as_user $D "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$D','bulk','D','', '[]');" >/dev/null
as_user $D "select 1 from publish_creator_storefront();" >/dev/null
sql "insert into creator_payout_accounts (creator_id,razorpay_account_id,status) values ('$A','acc_TESTACCOUNT1','activated');" >/dev/null

echo "== access control"
expect_eq "anon cannot read outbox" "as_anon \"select count(*) from email_outbox;\"" "ERROR:  permission denied for table email_outbox"
expect_eq "creator cannot read outbox" "as_user $A \"select count(*) from email_outbox;\"" "ERROR:  permission denied for table email_outbox"
expect_eq "creator cannot read suppressions" "as_user $A \"select count(*) from email_suppressions;\"" "ERROR:  permission denied for table email_suppressions"
expect_fail "anon cannot enqueue" "as_anon \"select enqueue_email(null,'test','x@example.com','',  '{}','k1');\""
expect_fail "creator cannot enqueue" "as_user $A \"select enqueue_email('$A','test','x@example.com','', '{}','k1');\""
expect_fail "creator cannot claim" "as_user $A \"select count(*) from claim_email_batch(5);\""
expect_fail "creator cannot complete" "as_user $A \"select complete_email(gen_random_uuid(),'sent');\""
expect_fail "creator cannot unsubscribe others" "as_user $A \"select email_unsubscribe('$B','x@example.com');\""
expect_fail "anon cannot read settings" "as_anon \"select get_email_settings();\""
expect_fail "anon cannot read broadcasts" "as_anon \"select count(*) from email_broadcasts;\""
expect_fail "creator cannot insert broadcasts directly" "as_user $A \"insert into email_broadcasts (creator_id,subject,body) values ('$A','s','b');\""
expect_fail "creator cannot write preferences directly" "as_user $A \"insert into email_preferences (creator_id) values ('$A');\""

echo "== enqueue_email contract"
expect_fail "unknown kind rejected" "as_service \"select enqueue_email('$A','spam','x@example.com','', '{}','k-bad');\""
expect_fail "notice without subject rejected" "as_service \"select enqueue_email('$A','notice','x@example.com','', '{\\\"lines\\\":[\\\"hi\\\"]}','k-n0');\""
expect_fail "notice with non-text lines rejected" "as_service \"select enqueue_email('$A','notice','x@example.com','', '{\\\"subject\\\":\\\"s\\\",\\\"lines\\\":\\\"hi\\\"}','k-n0b');\""
as_service "select enqueue_email('$A','notice','n1@example.com','', jsonb_build_object('subject','s','cta_label','Go','cta_url','javascript:alert(1)'),'k-n1');" >/dev/null
as_service "select enqueue_email('$A','notice','n2@example.com','', jsonb_build_object('subject','s','cta_url','//evil.example'),'k-n2');" >/dev/null
as_service "select enqueue_email('$A','notice','n3@example.com','', jsonb_build_object('subject','s','cta_url','/' || chr(92) || 'evil.example'),'k-n3');" >/dev/null
expect_eq "unsafe notice links (javascript:, //host, /\\host) dropped, notice still queued" "count \"dedupe_key in ('k-n1','k-n2','k-n3') and not payload ? 'cta_url' and not payload ? 'cta_label'\"" "3"
as_service "select enqueue_email('$A','notice','n4@example.com','', jsonb_build_object('subject', E'Answer\nready', 'heading', null, 'lines', jsonb_build_array(repeat('a',17000), null, E'b\u0007c'), 'cta_label', null, 'cta_url', null, 'reply_to_creator', false),'k-n4');" >/dev/null
expect_eq "Q&A-style notice: long line clamped to 10000, nulls dropped, control chars cleaned" "sql \"select payload->>'subject'||'|'||jsonb_array_length(payload->'lines')||'|'||char_length(payload->'lines'->>0)||'|'||(payload->'lines'->>1) from email_outbox where dedupe_key='k-n4';\"" "Answer ready|2|10000|bc"
expect_fail "oversized payload rejected" "as_service \"select enqueue_email('$A','notice','x@example.com','', jsonb_build_object('subject','s','lines', (select jsonb_agg(repeat('é',10000)) from generate_series(1,30))),'k-n5');\""
expect_fail "empty dedupe key rejected" "as_service \"select enqueue_email('$A','test','x@example.com','', '{}','');\""
NOTICE='{"subject":"Your question was answered","heading":"Answered","lines":["Line <one>"],"cta_label":"Open","cta_url":"/m/abc","reply_to_creator":true}'
as_service "select enqueue_email('$A','notice','Fan@Example.com',E'Fan\\nName','$NOTICE','notice:1');" >/dev/null
as_service "select enqueue_email('$A','notice','fan@example.com','Fan','$NOTICE','notice:1');" >/dev/null
expect_eq "notice queued once (duplicate dedupe ignored), address lowercased, name sanitised" "count \"dedupe_key='notice:1' and to_email='fan@example.com' and to_name='Fan Name' and status='pending'\"" "1"
as_service "select enqueue_email('$A','notice','not-an-email','', '$NOTICE','notice:2');" >/dev/null
as_service "select enqueue_email('$A','notice','erased@invalid','', '$NOTICE','notice:3');" >/dev/null
expect_eq "invalid and erased addresses skipped quietly" "count \"dedupe_key in ('notice:2','notice:3')\"" "0"
for i in $(seq 1 25); do echo "select enqueue_email('$A','notice','flood@example.com','', '$NOTICE','flood:$i');"; done | (echo "set role service_role;"; cat) | q >/dev/null
expect_eq "per-recipient cap: 20 an hour, rest skipped" "sql \"select count(*) filter (where status='pending')||'|'||count(*) filter (where last_error='recipient_rate_limited') from email_outbox where to_email='flood@example.com';\"" "20|5"

echo "== booking triggers"
SLOT1=$(as_anon "select slot_start from get_available_appointment_slots('mailer','fb',5) order by slot_start offset 30 limit 1;" | tail -1)
AP1=$(as_anon "select appointment_id from create_creator_appointment('mailer','fb','$SLOT1','Asha','asha@example.com','see you');" | tail -1)
expect_eq "free booking: customer confirmation queued once" "count \"kind='booking_confirmed' and dedupe_key='booking_confirmed:$AP1' and to_email='asha@example.com'\"" "1"
expect_eq "confirmation carries manage token, meeting link, location" "sql \"select (payload->>'manage_token' = (select manage_token from appointments where id='$AP1'))||'|'||(payload->>'meeting_url')||'|'||(payload->>'location') from email_outbox where dedupe_key='booking_confirmed:$AP1';\"" "true|https://meet.example.com/f|Google Meet"
expect_eq "free booking: creator alert to account email" "count \"kind='new_booking_creator' and to_email='creator@example.com' and payload->>'customer_email'='asha@example.com' and not payload ? 'manage_token'\"" "1"
as_service "update appointments set status='confirmed' where id='$AP1';" >/dev/null
sql "update appointments set status = status where id='$AP1';" >/dev/null
expect_eq "no duplicate confirmation on later updates" "count \"payload->>'appointment_id'='$AP1' and kind in ('booking_confirmed','new_booking_creator')\"" "2"
as_user $A "update appointments set status='cancelled' where id='$AP1';" >/dev/null
expect_eq "creator cancels: customer told, pending confirmation dropped" "sql \"select string_agg(kind||':'||status, ',' order by kind) from email_outbox where payload->>'appointment_id'='$AP1';\"" "booking_cancelled:pending,booking_confirmed:skipped,new_booking_creator:skipped"
expect_eq "creator not alerted about own cancellation" "count \"kind='booking_cancelled_creator'\"" "0"
SLOT2=$(as_anon "select slot_start from get_available_appointment_slots('mailer','fb',5) order by slot_start offset 40 limit 1;" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token from create_creator_appointment('mailer','fb','$SLOT2','Ravi','ravi@example.com','');" | tail -1)
AP2=$(echo $R | cut -d'|' -f1); T2=$(echo $R | cut -d'|' -f2)
as_anon "select cancel_customer_appointment('$T2');" >/dev/null
expect_eq "customer cancels: both sides told" "sql \"select string_agg(kind, ',' order by kind) from email_outbox where payload->>'appointment_id'='$AP2' and kind like 'booking_cancelled%';\"" "booking_cancelled,booking_cancelled_creator"
expect_eq "cancel payload says who cancelled" "sql \"select payload->>'cancelled_by' from email_outbox where dedupe_key='booking_cancelled:$AP2';\"" "customer"

echo "== lead and webinar triggers"
as_service "select 1 from capture_creator_lead('mailer','ld','Lena','Lena@Example.com',true,'');" >/dev/null
as_service "select 1 from capture_creator_lead('mailer','ld','Lena L','lena@example.com',true,'');" >/dev/null
expect_eq "lead: download email with manage link, once" "sql \"select count(*)||'|'||bool_and(payload->>'manage_token' ~ '^[0-9a-f]{64}$')||'|'||min(payload->>'file_name') from email_outbox where kind='download_ready' and to_email='lena@example.com';\"" "1|true|guide.pdf"
expect_eq "lead: creator alert once" "count \"kind='new_lead_creator' and payload->>'customer_email'='lena@example.com' and payload->>'source'='download'\"" "1"
as_anon "select 1 from register_creator_webinar('mailer','fw','Wes','wes@example.com',false,'');" >/dev/null
as_anon "select 1 from register_creator_webinar('mailer','fw','Wes','wes@example.com',true,'');" >/dev/null
expect_eq "webinar: confirmation with join link and tz, once" "sql \"select count(*)||'|'||min(payload->>'meeting_url')||'|'||min(payload->>'timezone') from email_outbox where kind='webinar_registered' and to_email='wes@example.com';\"" "1|https://zoom.example.com/fw|Asia/Kolkata"
expect_eq "webinar: creator alert once" "count \"kind='new_lead_creator' and payload->>'source'='webinar'\"" "1"

echo "== preferences"
expect_fail "unknown preference rejected" "as_user $A \"select update_email_preferences('{\\\"spam\\\":true}');\""
expect_fail "non-boolean preference rejected" "as_user $A \"select update_email_preferences('{\\\"notify_new_lead\\\":\\\"no\\\"}');\""
expect_eq "defaults are all on" "as_user $A \"select get_email_settings()->'preferences'->>'notify_new_lead';\"" "true"
expect_eq "turn off lead alerts and join links" "as_user $A \"select (update_email_preferences('{\\\"notify_new_lead\\\":false,\\\"customer_join_links\\\":false}')->'preferences')->>'notify_new_lead';\"" "false"
as_service "select 1 from capture_creator_lead('mailer','ld','Quiet','quiet@example.com',false,'');" >/dev/null
expect_eq "lead alert off: customer email still queued, no creator alert" "sql \"select count(*) filter (where kind='download_ready')||'|'||count(*) filter (where kind='new_lead_creator') from email_outbox where to_email='quiet@example.com' or payload->>'customer_email'='quiet@example.com';\"" "1|0"
as_anon "select 1 from register_creator_webinar('mailer','fw','NoLink','nolink@example.com',false,'');" >/dev/null
expect_eq "join links off: no meeting link in customer email" "sql \"select coalesce(payload->>'meeting_url','none') from email_outbox where kind='webinar_registered' and to_email='nolink@example.com';\"" "none"
as_user $A "select 1 from update_email_preferences('{\"notify_new_lead\":true,\"customer_join_links\":true}');" >/dev/null
expect_eq "other creator sees own defaults" "as_user $B \"select get_email_settings()->'preferences'->>'notify_new_lead';\"" "true"

echo "== paid orders"
prep() { as_service "select id||'|'||coalesce(appointment_id::text,'-') from prepare_paid_order('mailer','$1','Buyer','$2',null,'','$3'::boolean, $4, '', 500);" | tail -1; }
R=$(prep pd buyer@example.com true null); O1=$(echo $R | cut -d'|' -f1)
as_service "select 1 from fulfill_paid_order('$O1','pay_EMAIL00001',9900);" >/dev/null
as_service "select 1 from fulfill_paid_order('$O1','pay_EMAIL00001',9900);" >/dev/null
expect_eq "paid download: receipt with amount + order token, once" "sql \"select count(*)||'|'||min(payload->>'amount_paise')||'|'||bool_and(payload->>'manage_token' = (select manage_token from orders where id='$O1')) from email_outbox where kind='order_receipt' and payload->>'order_id'='$O1';\"" "1|9900|true"
expect_eq "paid download: creator sale alert with share" "sql \"select count(*)||'|'||min(payload->>'creator_amount_paise') from email_outbox where kind='new_sale_creator' and payload->>'order_id'='$O1';\"" "1|9405"
SLOT3=$(as_anon "select slot_start from get_available_appointment_slots('mailer','pb',5) order by slot_start offset 50 limit 1;" | tail -1)
R=$(prep pb paidcall@example.com false "'$SLOT3'"); O2=$(echo $R | cut -d'|' -f1); AP3=$(echo $R | cut -d'|' -f2)
expect_eq "pending paid booking queues nothing" "count \"to_email='paidcall@example.com'\"" "0"
as_service "select 1 from fulfill_paid_order('$O2','pay_EMAIL00002',49900);" >/dev/null
expect_eq "paid booking: one receipt with session details, no separate confirmation" "sql \"select string_agg(kind, ',')||'|'||min(payload->>'appointment_id')||'|'||min(payload->>'meeting_url') from email_outbox where to_email='paidcall@example.com';\"" "order_receipt|$AP3|https://zoom.example.com/c"
expect_eq "receipt token is the booking's token" "sql \"select payload->>'manage_token' = (select manage_token from appointments where id='$AP3') from email_outbox where kind='order_receipt' and payload->>'order_id'='$O2';\"" "t"
as_service "select 1 from record_order_refund('$O2','rfnd_EMAILREF01',49900);" >/dev/null
expect_eq "refunded paid booking: cancellation says refunded" "sql \"select payload->>'is_paid'||'|'||(payload->>'refunded') from email_outbox where kind='booking_cancelled' and payload->>'appointment_id'='$AP3';\"" "true|true"
R=$(prep pw paidweb@example.com true null); O3=$(echo $R | cut -d'|' -f1)
as_service "select 1 from fulfill_paid_order('$O3','pay_EMAIL00003',19900);" >/dev/null
expect_eq "paid webinar: receipt only (no free-registration email)" "sql \"select string_agg(kind, ',')||'|'||bool_and(payload->>'registration_id' is not null and payload->>'starts_at' is not null) from email_outbox where to_email='paidweb@example.com';\"" "order_receipt|true"

echo "== reminders"
sql "insert into appointments (id, creator_id, block_id, title, customer_name, customer_email, starts_at, ends_at, timezone, created_at) values
  ('11111111-0000-0000-0000-000000000001','$A','fb','Free call','Early','early@example.com', now() + interval '23 hours', now() + interval '23.5 hours','Asia/Kolkata', now() - interval '3 days'),
  ('11111111-0000-0000-0000-000000000002','$A','fb','Free call','Soon','soon@example.com', now() + interval '50 minutes', now() + interval '80 minutes','Asia/Kolkata', now() - interval '1 day'),
  ('11111111-0000-0000-0000-000000000003','$A','fb','Free call','Late','late@example.com', now() + interval '23 hours 40 minutes', now() + interval '24 hours','Asia/Kolkata', now()),
  ('11111111-0000-0000-0000-000000000004','$A','fb','Free call','Gone','gone@example.com', now() + interval '22 hours', now() + interval '22.5 hours','Asia/Kolkata', now() - interval '3 days');
  update appointments set status='cancelled' where id='11111111-0000-0000-0000-000000000004';
  update creator_webinar_registrations set starts_at = now() + interval '30 minutes', created_at = now() - interval '2 days' where customer_email='wes@example.com';" >/dev/null
expect_eq "reminders queued (24h, 1h booking, 1h webinar)" "as_service \"select enqueue_due_reminders();\"" "3"
expect_eq "second run queues nothing" "as_service \"select enqueue_due_reminders();\"" "0"
expect_eq "24h reminder for early booking" "count \"kind='booking_reminder' and to_email='early@example.com' and payload->>'lead'='24h'\"" "1"
expect_eq "1h reminder for soon booking" "count \"kind='booking_reminder' and to_email='soon@example.com' and payload->>'lead'='1h'\"" "1"
expect_eq "no reminder for just-booked or cancelled" "count \"kind='booking_reminder' and to_email in ('late@example.com','gone@example.com')\"" "0"
expect_eq "webinar 1h reminder with join link" "sql \"select payload->>'meeting_url' from email_outbox where kind='webinar_reminder' and to_email='wes@example.com';\"" "https://zoom.example.com/fw"
expect_eq "reminder expires at session start" "sql \"select abs(extract(epoch from expires_at - (payload->>'starts_at')::timestamptz)) < 1 from email_outbox where kind='booking_reminder' and to_email='soon@example.com';\"" "t"
sql "update creator_webinar_registrations set starts_at = now() + interval '40 minutes' where customer_email='wes@example.com';" >/dev/null
expect_eq "rescheduled webinar is reminded again" "as_service \"select enqueue_due_reminders();\"" "1"
as_user $A "select 1 from update_email_preferences('{\"customer_reminders\":false}');" >/dev/null
sql "insert into appointments (id, creator_id, block_id, title, customer_name, customer_email, starts_at, ends_at, timezone, created_at) values
  ('11111111-0000-0000-0000-000000000005','$A','fb','Free call','Off','off@example.com', now() + interval '21 hours', now() + interval '21.5 hours','Asia/Kolkata', now() - interval '3 days');" >/dev/null
expect_eq "reminders off: nothing queued" "as_service \"select enqueue_due_reminders();\"" "0"
as_user $A "select 1 from update_email_preferences('{\"customer_reminders\":true}');" >/dev/null

echo "== claim / complete / backoff"
sql "update email_outbox set status='skipped' where status='pending';" >/dev/null
as_service "select enqueue_email('$A','test','t1@example.com','', '{}','cc:1'); select enqueue_email('$A','test','t2@example.com','', '{}','cc:2'); select enqueue_email('$A','test','t3@example.com','', '{}','cc:3');" >/dev/null
expect_eq "claim marks rows sending and counts the attempt" "as_service \"select count(*)||'|'||bool_and(status='sending' and attempts=1 and locked_at is not null) from claim_email_batch(2);\"" "2|true"
expect_eq "second claim gets only the remaining row" "as_service \"select count(*) from claim_email_batch(10);\"" "1"
expect_eq "nothing left to claim" "as_service \"select count(*) from claim_email_batch(10);\"" "0"
as_service "select complete_email(id,'sent','re_abc-123') from email_outbox where dedupe_key='cc:1';" >/dev/null
expect_eq "sent: status, provider id, timestamp" "sql \"select status||'|'||provider_message_id||'|'||(sent_at is not null) from email_outbox where dedupe_key='cc:1';\"" "sent|re_abc-123|true"
as_service "select complete_email(id,'retry',null,'resend_429 rate_limit_exceeded') from email_outbox where dedupe_key='cc:2';" >/dev/null
expect_eq "retry: back to pending with 1 min backoff, error sanitised" "sql \"select status||'|'||(next_attempt_at between now() + interval '50 seconds' and now() + interval '70 seconds')||'|'||last_error from email_outbox where dedupe_key='cc:2';\"" "pending|true|resend_429_rate_limit_exceeded"
sql "update email_outbox set status='sending', attempts=3 where dedupe_key='cc:2';" >/dev/null
as_service "select complete_email(id,'retry',null,'resend_500') from email_outbox where dedupe_key='cc:2';" >/dev/null
expect_eq "backoff grows (attempt 3 -> 16 min)" "sql \"select next_attempt_at between now() + interval '15 minutes' and now() + interval '17 minutes' from email_outbox where dedupe_key='cc:2';\"" "t"
sql "update email_outbox set status='sending', attempts=5 where dedupe_key='cc:2';" >/dev/null
as_service "select complete_email(id,'retry',null,'resend_500') from email_outbox where dedupe_key='cc:2';" >/dev/null
expect_eq "5th failed attempt -> failed" "sql \"select status from email_outbox where dedupe_key='cc:2';\"" "failed"
as_service "select complete_email(id,'sent','re_late') from email_outbox where dedupe_key='cc:2';" >/dev/null
expect_eq "complete ignores rows not in sending" "sql \"select status from email_outbox where dedupe_key='cc:2';\"" "failed"
expect_fail "complete rejects unknown status" "as_service \"select complete_email(gen_random_uuid(),'done');\""
sql "update email_outbox set locked_at = now() - interval '11 minutes' where dedupe_key='cc:3';" >/dev/null
expect_eq "stuck in sending > 10 min is recovered and re-claimed" "as_service \"select string_agg(dedupe_key||':'||attempts, ',') from claim_email_batch(10);\"" "cc:3:2"
as_service "select complete_email(id,'release') from email_outbox where dedupe_key='cc:3';" >/dev/null
expect_eq "release returns the attempt" "sql \"select status||'|'||attempts from email_outbox where dedupe_key='cc:3';\"" "pending|1"
as_service "select enqueue_email('$A','test','old@example.com','', '{}','cc:old');" >/dev/null
sql "update email_outbox set expires_at = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute' where dedupe_key in ('cc:old');" >/dev/null
sql "update email_outbox set next_attempt_at = now() where dedupe_key='cc:3';" >/dev/null
expect_eq "expired rows are skipped, not sent" "as_service \"select string_agg(dedupe_key, ',') from claim_email_batch(10);\"" "cc:3"
expect_eq "expired row marked" "sql \"select status||'|'||last_error from email_outbox where dedupe_key='cc:old';\"" "skipped|expired"
sql "update email_outbox set created_at = now() - interval '31 days' where dedupe_key='cc:old';" >/dev/null
expect_eq "maintenance purges history older than 30 days" "as_service \"select email_outbox_maintenance() >= 1;\"" "t"
expect_eq "purged" "count \"dedupe_key='cc:old'\"" "0"

echo "== creator context"
expect_eq "context: published name, handle, tz, reply-to email" "as_service \"select display_name||'|'||handle||'|'||timezone||'|'||email||'|'||reply_to_enabled from get_email_creator_context(array['$A']::uuid[]);\"" "Maya <b>|mailer|Asia/Kolkata|creator@example.com|true"
expect_fail "creator cannot read context" "as_user $A \"select count(*) from get_email_creator_context(array['$B']::uuid[]);\""

echo "== broadcasts: audience, consent, caps"
# Contacts: lena (lead, consent), quiet (lead, no consent), wes (webinar, consented on re-register), buyer (order, consent), vip tags.
as_user $A "insert into creator_contact_profiles (creator_id,email,tags) values ('$A','lena@example.com','{vip}'),('$A','wes@example.com','{vip,early}'),('$A','quiet@example.com','{vip}');" >/dev/null
expect_eq "audiences: everyone who consented, then tags" "as_user $A \"select string_agg(coalesce(tag,'*')||'='||recipient_count, ',') from get_broadcast_audiences();\"" "*=4,vip=2,early=1"
expect_fail "empty subject rejected" "as_user $A \"select save_email_broadcast(null,'  ','body',null);\""
expect_fail "151-char subject rejected" "as_user $A \"select save_email_broadcast(null,repeat('s',151),'body',null);\""
expect_fail "20001-char body rejected" "as_user $A \"select save_email_broadcast(null,'Hi',repeat('b',20001),null);\""
BC1=$(as_user $A "select id from save_email_broadcast(null,E'News\\nline','Hello <fans>\\r\\nsecond line','VIP');" | tail -1)
expect_eq "draft saved: subject flattened, tag lowercased, CRLF normalised" "sql \"select subject||'|'||audience_tag||'|'||status||'|'||(body like E'%\\\\r%') from email_broadcasts where id='$BC1';\"" "News line|vip|draft|false"
expect_eq "other creator can't see the draft" "as_user $B \"select count(*) from email_broadcasts;\"" "0"
expect_fail "other creator can't edit it" "as_user $B \"select save_email_broadcast('$BC1','x','y',null);\""
expect_fail "other creator can't queue it" "as_user $B \"select queue_email_broadcast('$BC1');\""
expect_fail "queue refused while sending isn't set up" "as_user $A \"select queue_email_broadcast('$BC1');\""
expect_fail "test refused while sending isn't set up" "as_user $A \"select send_test_email();\""
expect_eq "settings say not configured" "as_user $A \"select get_email_settings()->'service'->>'state';\"" "not_configured"
as_service "select record_email_dispatch_run(true, 0, null);" >/dev/null
expect_eq "settings say ready after a dispatcher run" "as_user $A \"select get_email_settings()->'service'->>'state';\"" "ready"
BCC=$(as_user $C "select id from save_email_broadcast(null,'Hi','Body',null);" | tail -1)
expect_fail "unconfirmed account email can't send" "as_user $C \"select queue_email_broadcast('$BCC');\""
as_user $A "select 1 from withdraw_creator_contact_consent('wes@example.com');" >/dev/null
expect_eq "withdrawn consent leaves the audience" "as_user $A \"select recipient_count from get_broadcast_audiences() where tag='vip';\"" "1"
expect_eq "queue to vip: one row per consenting contact" "as_user $A \"select status||'|'||recipient_count from queue_email_broadcast('$BC1');\"" "queued|1"
expect_eq "broadcast rows carry only the id, 7-day expiry" "sql \"select to_email||'|'||(payload = jsonb_build_object('broadcast_id','$BC1'))||'|'||(expires_at > now() + interval '6 days') from email_outbox where broadcast_id='$BC1';\"" "lena@example.com|true|true"
expect_fail "can't queue twice" "as_user $A \"select queue_email_broadcast('$BC1');\""
expect_fail "can't edit after queueing" "as_user $A \"select save_email_broadcast('$BC1','x','y',null);\""
expect_fail "can't delete once queued" "as_user $A \"select delete_email_broadcast('$BC1');\""

echo "== unsubscribe and fresh opt-in"
as_service "select email_unsubscribe('$A','LENA@example.com');" >/dev/null
expect_eq "suppressed, pending broadcast dropped, consent withdrawn" "sql \"select (select count(*) from email_suppressions where creator_id='$A' and email='lena@example.com')||'|'||(select status||':'||last_error from email_outbox where broadcast_id='$BC1')||'|'||(select bool_or(marketing_consent) from creator_leads where customer_email='lena@example.com');\"" "1|skipped:unsubscribed|false"
expect_eq "broadcast closes when nothing is left" "sql \"select status||'|'||skipped_count from email_broadcasts where id='$BC1';\"" "sent|1"
expect_eq "unsubscribe returns the creator's name" "as_service \"select email_unsubscribe('$A','lena@example.com');\"" "Maya <b>"
as_service "select enqueue_email('$A','broadcast','lena@example.com','', jsonb_build_object('broadcast_id','$BC1'),'direct:1');" >/dev/null
expect_eq "enqueue_email skips suppressed marketing" "sql \"select status||'|'||last_error from email_outbox where dedupe_key='direct:1';\"" "skipped|suppressed"
as_service "select enqueue_email('$A','notice','lena@example.com','', '$NOTICE','direct:2');" >/dev/null
expect_eq "transactional mail still reaches them" "sql \"select status from email_outbox where dedupe_key='direct:2';\"" "pending"
expect_eq "audience excludes the unsubscribed" "as_user $A \"select recipient_count from get_broadcast_audiences() where tag is null;\"" "2"
as_anon "select 1 from register_creator_webinar('mailer','fw','Lena','lena@example.com',true,'');" >/dev/null
expect_eq "fresh opt-in on a form lifts the unsubscribe" "sql \"select count(*) from email_suppressions where creator_id='$A';\"" "0"
expect_eq "and they're back in the audience" "as_user $A \"select recipient_count from get_broadcast_audiences() where tag is null;\"" "3"

echo "== broadcast send, cancel, caps, tests"
BC2=$(as_user $A "select id from save_email_broadcast(null,'Second','Body two',null);" | tail -1)
expect_eq "queue to everyone" "as_user $A \"select recipient_count from queue_email_broadcast('$BC2');\"" "3"
sql "update email_outbox set status='skipped' where status='pending' and broadcast_id is distinct from '$BC2';" >/dev/null
CLAIMED=$(as_service "select count(*) from claim_email_batch(10);" | tail -1)
expect_eq "claim takes broadcast rows, broadcast marked sending" "sql \"select '$CLAIMED'||'|'||status from email_broadcasts where id='$BC2';\"" "3|sending"
as_service "select complete_email(id, case when to_email='buyer@example.com' then 'failed' else 'sent' end, 're_x', 'resend_422_validation_error') from email_outbox where broadcast_id='$BC2';" >/dev/null
expect_eq "counts and final status" "sql \"select status||'|'||sent_count||'|'||failed_count||'|'||(sent_at is not null) from email_broadcasts where id='$BC2';\"" "sent|2|1|true"
BC3=$(as_user $A "select id from save_email_broadcast(null,'Third','Body',null);" | tail -1)
expect_fail "third broadcast in 24h refused" "as_user $A \"select queue_email_broadcast('$BC3');\""
sql "update email_broadcasts set queued_at = now() - interval '25 hours' where id in ('$BC1','$BC2');" >/dev/null
expect_eq "queue after the window" "as_user $A \"select status from queue_email_broadcast('$BC3');\"" "queued"
expect_eq "cancel drops pending rows" "as_user $A \"select status||'|'||skipped_count from cancel_email_broadcast('$BC3');\"" "cancelled|3"
expect_fail "cancel twice refused" "as_user $A \"select cancel_email_broadcast('$BC3');\""
expect_fail "sent or cancelled broadcasts stay (they count towards the daily cap)" "as_user $A \"select delete_email_broadcast('$BC3');\""
BC4=$(as_user $A "select id from save_email_broadcast(null,'Draft','Body',null);" | tail -1)
expect_eq "drafts can be deleted" "as_user $A \"select delete_email_broadcast('$BC4'); select count(*) from email_broadcasts where id='$BC4';\"" "0"
as_user $A "select send_email_broadcast_test('$BC2');" >/dev/null
expect_eq "test goes to the account email only, outside the broadcast's counts" "sql \"select to_email||'|'||(broadcast_id is null)||'|'||(payload->>'is_test') from email_outbox where kind='broadcast' and payload->>'is_test'='true';\"" "creator@example.com|true|true"
for i in $(seq 1 9); do as_user $A "select send_test_email();" >/dev/null; done
expect_fail "11th test in a day refused" "as_user $A \"select send_test_email();\""
expect_fail "other creator can't test my broadcast" "as_user $B \"select send_email_broadcast_test('$BC2');\""
expect_eq "settings: delivery is per creator" "as_user $B \"select (get_email_settings()->'delivery'->>'sent_30d')||'|'||(get_email_settings()->'delivery'->>'waiting');\"" "0|0"
expect_eq "settings: own delivery numbers" "as_user $A \"select (get_email_settings()->'delivery'->>'sent_30d')::int >= 2;\"" "t"
expect_eq "settings: daily broadcast allowance" "as_user $A \"select get_email_settings()->'limits'->>'broadcasts_left_today';\"" "1"

echo "== caps on audience size"
sql "set session_replication_role = replica;
  insert into creator_leads (creator_id, block_id, customer_name, customer_email, marketing_consent)
  select '$D', 'x', 'Fan', 'fan' || g || '@example.com', true from generate_series(1, 5001) g;
  set session_replication_role = origin;" >/dev/null
BCD=$(as_user $D "select id from save_email_broadcast(null,'Big','Body',null);" | tail -1)
expect_fail "more than 5,000 recipients refused" "as_user $D \"select queue_email_broadcast('$BCD');\""
expect_eq "nothing queued for the refused broadcast" "count \"broadcast_id='$BCD'\"" "0"

echo "== erasure forgets mail"
TL=$(sql "select manage_token from creator_leads where customer_email='quiet@example.com';")
expect_eq "mail about quiet@ exists" "count \"to_email='quiet@example.com' or payload->>'customer_email'='quiet@example.com'\"" "1"
as_anon "select erase_customer_data('$TL');" >/dev/null
expect_eq "erasure removes it" "count \"to_email='quiet@example.com' or payload->>'customer_email'='quiet@example.com'\"" "0"
TO=$(sql "select manage_token from orders where id='$O1';")
as_anon "select erase_customer_data('$TO');" >/dev/null
expect_eq "order anonymisation removes receipt and sale alert" "count \"payload->>'order_id'='$O1'\"" "0"

echo "== a failing email never blocks the booking"
sql "alter table email_outbox add constraint break_inserts check (kind <> 'booking_confirmed') not valid;" >/dev/null
SLOT4=$(as_anon "select slot_start from get_available_appointment_slots('mailer','fb',5) order by slot_start offset 60 limit 1;" | tail -1)
expect_eq "booking still succeeds when the outbox rejects the row" "as_anon \"select count(*) from create_creator_appointment('mailer','fb','$SLOT4','Safe','safe@example.com','');\"" "1"
sql "alter table email_outbox drop constraint break_inserts;" >/dev/null

echo; echo "email: $ok passed, $bad failed"
