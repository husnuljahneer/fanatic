#!/bin/bash
# Integrations migration checks (Google Calendar busy sync + jobs, Instagram AutoDM, AI quota).
# Fresh database with the 2026-12-12 baseline (every migration before 20261213) + the integrations
# migration, applied twice. Before the migration runs, the previous slot generator is copied to
# baseline_slots() so "nothing connected = identical slots" is checked in the same snapshot.
#   bash supabase/tests/80_integrations.sh          (needs the fanatic-pgtest container, see README)
#   FULL=1 bash supabase/tests/80_integrations.sh   (with every other migration applied as well)
DB=${DB:-integrationstest}
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
HERE=$(cd "$(dirname "$0")" && pwd)
M="$HERE/../migrations"
MIGRATION=${MIGRATION:-$M/20261213030000_integrations.sql}
A=cccccccc-0000-0000-0000-000000000001
B=cccccccc-0000-0000-0000-000000000002
IG=17841400000000001

$PSQL -U postgres -qc "drop database if exists $DB" >/dev/null 2>&1
$PSQL -U postgres -qc "create database $DB" >/dev/null || exit 1
q() { $PSQL -U postgres -d $DB -v ON_ERROR_STOP=1 -qtA 2>&1; }
apply() { out=$($PSQL -U postgres -d $DB -v ON_ERROR_STOP=1 -q -1 < "$1" 2>&1 | grep -vE "NOTICE|^$"); if [ -n "$out" ]; then echo "FAILED $(basename "$1"): $out"; exit 1; fi; }
grep "^create role" "$HERE/00_stubs.sql" | while read -r line; do $PSQL -U postgres -d $DB -q -c "$line" >/dev/null 2>&1 </dev/null; done
grep -v "^create role" "$HERE/00_stubs.sql" | q >/dev/null
# FULL=1: every other migration too (those after this one are applied after it), as in production.
FULL=${FULL:-0}
for f in $(ls "$M"/*.sql | sort); do
  name=$(basename "$f")
  if [[ "$name" < "20261213" ]] || { [ "$FULL" = 1 ] && [[ "$name" < "20261213030000" ]]; }; then apply "$f"; fi
done
echo "do \$\$ begin execute replace(pg_get_functiondef('public.get_available_appointment_slots(text,text,integer)'::regprocedure), 'public.get_available_appointment_slots(', 'public.baseline_slots('); end \$\$;" | q >/dev/null
apply "$MIGRATION"
apply "$MIGRATION"
if [ "$FULL" = 1 ]; then
  for f in $(ls "$M"/*.sql | sort); do
    name=$(basename "$f")
    [[ "$name" > "20261213030000_integrations.sql" ]] && apply "$f"
  done
fi

as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
as_service() { printf "set role service_role;\n%s\n" "$1" | q; }
ok=0; bad=0
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-110)"; ok=$((ok+1)); else echo "FAIL  $1  -> $out"; bad=$((bad+1)); fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; ok=$((ok+1)); else echo "FAIL  $1  -> got '$out' want '$3'"; bad=$((bad+1)); fi; }

echo "insert into auth.users values ('$A'), ('$B');" | q >/dev/null
WEEK='[{"day":1,"enabled":true,"start":"00:00","end":"23:30"},{"day":2,"enabled":true,"start":"00:00","end":"23:30"},{"day":3,"enabled":true,"start":"00:00","end":"23:30"},{"day":4,"enabled":true,"start":"00:00","end":"23:30"},{"day":5,"enabled":true,"start":"00:00","end":"23:30"},{"day":6,"enabled":true,"start":"00:00","end":"23:30"},{"day":7,"enabled":true,"start":"00:00","end":"23:30"}]'
BLOCKS="[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"P\",\"copy\":\"\",\"active\":true},
 {\"id\":\"fb\",\"type\":\"booking\",\"title\":\"Free call\",\"active\":true,\"access\":\"free\",\"location\":\"Google Meet\",\"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":30,\"minNoticeMinutes\":60,\"windowDays\":3,\"weekly\":$WEEK}},
 {\"id\":\"fz\",\"type\":\"booking\",\"title\":\"Zoom call\",\"active\":true,\"access\":\"free\",\"location\":\"Zoom\",\"meetingUrl\":\"https://zoom.example.com/z\",\"availability\":{\"timezone\":\"Asia/Kolkata\",\"durationMinutes\":45,\"bufferMinutes\":15,\"minNoticeMinutes\":120,\"maxPerDay\":4,\"windowDays\":5,\"weekly\":$WEEK}},
 {\"id\":\"pb\",\"type\":\"booking\",\"title\":\"Paid call\",\"active\":true,\"access\":\"paid\",\"price\":\"499\",\"location\":\"Google Meet\",\"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":30,\"minNoticeMinutes\":60,\"windowDays\":3,\"weekly\":$WEEK}}]"
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','linked','Linked','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $B "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$B','other','Other','', '[]');" >/dev/null
echo "insert into creator_payout_accounts (creator_id,razorpay_account_id,status) values ('$A','acc_TESTACCOUNT9','activated');" | q >/dev/null
same_slots() { as_anon "select (select count(*) from (select * from get_available_appointment_slots('linked','$1',$2) except all select * from baseline_slots('linked','$1',$2)) x) || '|' || (select count(*) from (select * from baseline_slots('linked','$1',$2) except all select * from get_available_appointment_slots('linked','$1',$2)) y) || '|' || ((select count(*) from baseline_slots('linked','$1',$2)) > 0);"; }
iso() { echo "select to_char(($1) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');" | q; }

echo "== nothing connected: identical to the previous slot generator"
expect_eq "free UTC block identical" "same_slots fb 3" "0|0|true"
expect_eq "buffered IST block identical" "same_slots fz 5" "0|0|true"
expect_eq "paid block identical" "same_slots pb 3" "0|0|true"
S0=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 2 limit 1;" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token from create_creator_appointment('linked','fb','$S0','Ann','ann@example.com','');" | tail -1); AP0=$(echo $R | cut -d'|' -f1)
expect_eq "booking without Google queues no job" "echo \"select count(*) from integration_jobs;\" | q" "0"
expect_eq "still identical with a booking" "same_slots fb 3" "0|0|true"
expect_eq "still identical (buffered) with a booking" "same_slots fz 5" "0|0|true"

echo "== access control"
for t in creator_integration_tokens integration_jobs integration_oauth_states instagram_comment_events; do
  expect_fail "anon cannot read $t" "as_anon \"select count(*) from $t;\""
  expect_fail "creator cannot read $t" "as_user $A \"select count(*) from $t;\""
done
for t in creator_integrations creator_busy_blocks instagram_autodm_rules ai_design_usage; do
  expect_fail "anon cannot read $t" "as_anon \"select count(*) from $t;\""
done
expect_fail "creator cannot insert a connection" "as_user $A \"insert into creator_integrations (creator_id, provider) values ('$A','google');\""
expect_fail "creator cannot add busy time" "as_user $A \"insert into creator_busy_blocks (creator_id, starts_at, ends_at) values ('$A', now(), now() + interval '1 hour');\""
expect_fail "creator cannot replace busy blocks" "as_user $A \"select replace_creator_busy_blocks('$A', now(), now() + interval '1 day', '[]');\""
expect_fail "anon cannot claim jobs" "as_anon \"select count(*) from claim_integration_jobs(10, 10);\""
expect_fail "creator cannot claim jobs" "as_user $A \"select count(*) from claim_integration_jobs(10, 10);\""
expect_fail "creator cannot record comments" "as_user $A \"select record_instagram_comment('$IG','c0','m1','u1',gen_random_uuid(),now(),10);\""
expect_fail "creator cannot consume AI quota" "as_user $A \"select consume_ai_design_quota('$A', 20, 0);\""
expect_fail "creator cannot create OAuth state" "as_user $A \"select create_integration_oauth_state('$A','google',null);\""
expect_fail "creator cannot read job context" "as_user $A \"select count(*) from get_calendar_job_context('$AP0');\""
expect_fail "anon cannot call busy helper" "as_anon \"select creator_time_is_busy('$A', now(), now() + interval '1 hour', 0);\""

echo "== tokens"
TOK="v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB"
as_service "insert into creator_integrations (creator_id, provider, account_label, scopes) values ('$A','google','a@example.com','calendar');" >/dev/null
expect_eq "service stores encrypted token" "as_service \"insert into creator_integration_tokens (creator_id, provider, refresh_token_enc) values ('$A','google','$TOK') returning provider;\"" "google"
expect_fail "plaintext token rejected" "as_service \"update creator_integration_tokens set access_token_enc = 'ya29.plaintext' where creator_id = '$A';\""
expect_fail "owner cannot read own tokens" "as_user $A \"select refresh_token_enc from creator_integration_tokens;\""
expect_eq "owner reads own connection" "as_user $A \"select provider||'|'||status from creator_integrations;\"" "google|connected"
expect_eq "other creator sees no connection" "as_user $B \"select count(*) from creator_integrations;\"" "0"
expect_eq "connection alone changes no slots" "same_slots fb 3" "0|0|true"

echo "== busy blocks"
S1=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 5 limit 1;" | tail -1)
S1ISO=$(iso "'$S1'::timestamptz"); S1END=$(iso "'$S1'::timestamptz + interval '30 minutes'")
expect_eq "sync stores busy block" "as_service \"select replace_creator_busy_blocks('$A', now(), now() + interval '30 days', '[{\\\"start\\\":\\\"$S1ISO\\\",\\\"end\\\":\\\"$S1END\\\"},{\\\"start\\\":\\\"bad\\\",\\\"end\\\":\\\"x\\\"},{\\\"start\\\":\\\"$S1END\\\",\\\"end\\\":\\\"$S1ISO\\\"}]');\"" "1"
expect_eq "busy slot hidden" "as_anon \"select count(*) from get_available_appointment_slots('linked','fb',3) where slot_start = '$S1';\"" "0"
expect_eq "exactly the overlapping slot removed" "same_slots fb 3" "0|1|true"
# fz: 45-minute slots with a 15-minute buffer. Hidden = exactly the baseline slots within buffer of the busy block.
expect_eq "buffer applies to busy time" "as_anon \"select count(*) filter (where near and present) || '|' || (count(*) filter (where near and not present) > 0) || '|' || count(*) filter (where not near and not present) from (select b.slot_start < '$S1'::timestamptz + interval '45 minutes' and b.slot_start + interval '60 minutes' > '$S1'::timestamptz as near, exists (select 1 from get_available_appointment_slots('linked','fz',5) c where c.slot_start = b.slot_start) as present from baseline_slots('linked','fz',5) b) x;\"" "0|true|0"
expect_fail "free booking of busy time refused" "as_anon \"select create_creator_appointment('linked','fb','$S1','Bo','bo@example.com','');\""
expect_fail "paid hold of busy time refused" "as_service \"select prepare_paid_order('linked','pb','Bo','bo@example.com',null,'',false,'$S1','',500);\""
expect_fail "direct insert over busy time refused" "echo \"insert into appointments (creator_id, block_id, title, customer_name, customer_email, starts_at, ends_at, timezone) values ('$A','fb','x','X','x@example.com','$S1'::timestamptz + interval '10 minutes','$S1'::timestamptz + interval '20 minutes','UTC');\" | q"
expect_eq "cancelled insert over busy time allowed" "echo \"insert into appointments (creator_id, block_id, title, customer_name, customer_email, starts_at, ends_at, timezone, status) values ('$A','fb','x','X','x@example.com','$S1','$S1'::timestamptz + interval '30 minutes','UTC','cancelled') returning status;\" | q" "cancelled"
expect_eq "creator sees own busy time" "as_user $A \"select count(*) from creator_busy_blocks;\"" "1"
expect_eq "other creator sees none" "as_user $B \"select count(*) from creator_busy_blocks;\"" "0"
as_service "select replace_creator_busy_blocks('$B', now(), now() + interval '30 days', '[{\"start\":\"2020-01-01T00:00:00Z\",\"end\":\"2099-01-01T00:00:00Z\"}]');" >/dev/null
expect_eq "another creator's busy time has no effect" "same_slots fb 3" "0|1|true"
expect_fail "window over 62 days refused" "as_service \"select replace_creator_busy_blocks('$A', now(), now() + interval '90 days', '[]');\""
expect_eq "resync with no busy time reopens slot" "as_service \"select replace_creator_busy_blocks('$A', now(), now() + interval '30 days', '[]');\"" "0"
expect_eq "identical again" "same_slots fb 3" "0|0|true"
expect_eq "sync stamps last_synced_at" "as_user $A \"select last_synced_at is not null from creator_integrations;\"" "t"

echo "== calendar jobs"
S2=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 8 limit 1;" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token from create_creator_appointment('linked','fb','$S2','Cy','cy@example.com','');" | tail -1); AP1=$(echo $R | cut -d'|' -f1)
expect_eq "confirmed booking queues one create job" "echo \"select count(*)||'|'||min(kind) from integration_jobs where appointment_id = '$AP1';\" | q" "1|gcal_create_event"
echo "update appointments set status = 'confirmed' where id = '$AP1';" | q >/dev/null
expect_eq "re-confirming does not duplicate" "echo \"select count(*) from integration_jobs where appointment_id = '$AP1';\" | q" "1"
as_user $A "update appointments set status = 'cancelled' where id = '$AP1';" >/dev/null
expect_eq "cancel before processing skips the create job" "echo \"select status||'|'||(select count(*) from integration_jobs where dedupe_key = 'gcal:delete:$AP1') from integration_jobs where dedupe_key = 'gcal:create:$AP1';\" | q" "skipped|0"

S3=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 10 limit 1;" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token from create_creator_appointment('linked','fb','$S3','Di','di@example.com','');" | tail -1); AP2=$(echo $R | cut -d'|' -f1); T2=$(echo $R | cut -d'|' -f2)
expect_eq "claim returns the due job" "as_service \"select count(*) from claim_integration_jobs(10, 10) where appointment_id = '$AP2' and status = 'running' and attempts = 1;\"" "1"
expect_eq "claimed job is not claimed twice" "as_service \"select count(*) from claim_integration_jobs(10, 10);\"" "0"
expect_eq "job context carries booking and block details" "as_service \"select status||'|'||customer_email||'|'||location||'|'||coalesce(meeting_url,'none')||'|'||creator_name from get_calendar_job_context('$AP2');\"" "confirmed|di@example.com|Google Meet|none|Linked"
expect_fail "invalid Meet link refused" "as_service \"select set_appointment_google_event('$AP2','fnabcdef0123','https://evil.example.com/x');\""
expect_eq "store event id and Meet link" "as_service \"select set_appointment_google_event('$AP2','fnabcdef0123','https://meet.google.com/abc-defg-hij');\"" "confirmed"
J2=$(echo "select id from integration_jobs where appointment_id = '$AP2';" | q)
expect_eq "finish done" "as_service \"select finish_integration_job('$J2','done');\"" "done"
expect_eq "finish is idempotent" "as_service \"select finish_integration_job('$J2','retry','late');\"" "done"
expect_eq "manage page shows the generated Meet link" "as_anon \"select meeting_url from get_customer_record('$T2');\"" "https://meet.google.com/abc-defg-hij"
expect_eq "creator sees Meet link on the booking" "as_user $A \"select google_meet_url from appointments where id = '$AP2';\"" "https://meet.google.com/abc-defg-hij"
as_user $A "update appointments set status = 'cancelled' where id = '$AP2';" >/dev/null
as_user $A "update appointments set status = 'cancelled' where id = '$AP2';" >/dev/null
expect_eq "cancel queues one delete job" "echo \"select count(*)||'|'||min(payload->>'notify') from integration_jobs where dedupe_key = 'gcal:delete:$AP2';\" | q" "1|true"
expect_eq "cancelled booking hides the Meet link" "as_anon \"select coalesce(meeting_url,'none') from get_customer_record('$T2');\"" "none"

S4=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 12 limit 1;" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token from create_creator_appointment('linked','fb','$S4','Ed','ed@example.com','');" | tail -1); AP3=$(echo $R | cut -d'|' -f1)
as_service "select set_appointment_google_event('$AP3','fnfeed0123456',null);" >/dev/null
echo "delete from appointments where id = '$AP3';" | q >/dev/null
expect_eq "erasure queues a silent delete with the event id" "echo \"select payload->>'event_id'||'|'||(payload->>'notify')||'|'||coalesce(appointment_id::text,'null') from integration_jobs where dedupe_key = 'gcal:delete:$AP3';\" | q" "fnfeed0123456|false|null"
expect_eq "erasure skips the pending create job" "echo \"select status from integration_jobs where dedupe_key = 'gcal:create:$AP3';\" | q" "skipped"
JR=$(as_service "select id from claim_integration_jobs(1, 10);" | tail -1)
expect_eq "retry puts the job back with a delay" "as_service \"select finish_integration_job('$JR','retry','http_503');\"" "retry"
expect_eq "retried job waits for run_after" "echo \"select status||'|'||(run_after > now())::text from integration_jobs where id = '$JR';\" | q" "pending|true"
echo "update integration_jobs set run_after = now(), attempts = 6 where id = '$JR';" | q >/dev/null
as_service "select count(*) from claim_integration_jobs(10, 10);" >/dev/null
expect_eq "gives up after 6 attempts" "as_service \"select finish_integration_job('$JR','retry','http_503');\"" "failed"
expect_fail "unknown job result refused" "as_service \"select finish_integration_job('$JR','maybe');\""

echo "== paid booking hold and fulfilment queue an event"
S5=$(as_anon "select slot_start from get_available_appointment_slots('linked','pb',3) order by slot_start offset 14 limit 1;" | tail -1)
R=$(as_service "select id||'|'||appointment_id from prepare_paid_order('linked','pb','Fay','fay@example.com',null,'',false,'$S5','',500);" | tail -1); O5=$(echo $R | cut -d'|' -f1); AP5=$(echo $R | cut -d'|' -f2)
expect_eq "hold queues nothing" "echo \"select count(*) from integration_jobs where appointment_id = '$AP5';\" | q" "0"
as_service "select 1 from fulfill_paid_order('$O5','pay_FAYFAYFAY1',49900);" >/dev/null
expect_eq "paid confirmation queues the event" "echo \"select count(*) from integration_jobs where dedupe_key = 'gcal:create:$AP5';\" | q" "1"

echo "== instagram autodm"
as_service "insert into creator_integrations (creator_id, provider, account_label, external_account_id, external_user_id) values ('$A','instagram','@linked','$IG','9988');" >/dev/null
expect_fail "one Instagram account per page" "as_service \"insert into creator_integrations (creator_id, provider, external_account_id) values ('$B','instagram','$IG');\""
RULE=$(as_user $A "insert into instagram_autodm_rules (creator_id, name, keywords, dm_text, link_kind, public_replies) values ('$A','Guide',array['link','price list'],'Here is the guide','page',array['Sent you a DM']) returning id;" | tail -1)
expect_eq "creator adds a rule" "as_user $A \"select count(*) from instagram_autodm_rules;\"" "1"
expect_eq "other creator cannot see it" "as_user $B \"select count(*) from instagram_autodm_rules;\"" "0"
expect_fail "cannot add a rule for someone else" "as_user $B \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', array['x'], 'hi');\""
expect_eq "other creator cannot edit it" "as_user $B \"with u as (update instagram_autodm_rules set enabled = false returning 1) select count(*) from u;\"" "0"
expect_fail "cannot move a rule to another creator" "as_user $A \"update instagram_autodm_rules set creator_id = '$B';\""
expect_fail "uppercase keyword refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', array['LINK'], 'hi');\""
expect_fail "empty keywords refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', '{}', 'hi');\""
expect_fail "padded keyword refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', array[' link'], 'hi');\""
expect_fail "long DM refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', array['x'], repeat('a', 901));\""
expect_fail "landing link needs a slug" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text, link_kind) values ('$A', array['x'], 'hi', 'landing');\""
expect_fail "six public replies refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text, public_replies) values ('$A', array['x'], 'hi', array['a','b','c','d','e','f']);\""
as_user $A "insert into instagram_autodm_rules (creator_id, keywords, dm_text, enabled) select '$A', array['k' || n], 'hi', false from generate_series(1, 24) n;" >/dev/null
expect_fail "26th rule refused" "as_user $A \"insert into instagram_autodm_rules (creator_id, keywords, dm_text) values ('$A', array['extra'], 'hi');\""
OFF=$(as_user $A "select id from instagram_autodm_rules where keywords = array['k1'];" | tail -1)
rec() { as_service "select record_instagram_comment('$1','$2','m1','$3','$4',$5,${6:-1000});"; }
expect_eq "matched comment queued" "rec $IG c1 u1 $RULE 'now()'" "queued"
expect_eq "webhook retry is idempotent" "rec $IG c1 u1 $RULE 'now()'" "duplicate"
expect_eq "same person within 24h deduped" "rec $IG c2 u1 $RULE 'now()'" "deduped"
expect_eq "another person queued" "rec $IG c3 u2 $RULE 'now()'" "queued"
expect_eq "comment older than 7 days expired" "rec $IG c4 u3 $RULE \"now() - interval '8 days'\"" "expired"
expect_eq "disabled rule does nothing" "rec $IG c5 u4 $OFF 'now()'" "rule_off"
expect_eq "unknown account ignored" "rec 999 c6 u5 $RULE 'now()'" "not_connected"
expect_eq "daily cap" "rec $IG c7 u6 $RULE 'now()' 2" "rate_limited"
expect_fail "bad ids refused" "as_service \"select record_instagram_comment('$IG','c 1','m1','u1','$RULE',now(),10);\""
expect_eq "one job per queued comment" "echo \"select count(*) from integration_jobs where kind = 'ig_private_reply';\" | q" "2"
E1=$(echo "select id from instagram_comment_events where comment_id = 'c1';" | q)
expect_eq "reply context links to the creator page" "as_service \"select account_id||'|'||comment_id||'|'||dm_text||'|'||link_path||'|'||array_to_string(public_replies,',')||'|'||connected from get_instagram_job_context('$E1');\"" "$IG|c1|Here is the guide|/s/linked|Sent you a DM|true"
echo "update integration_jobs set status = 'done', finished_at = now() where kind like 'gcal%' and status in ('pending','running');" | q >/dev/null
expect_eq "hourly cap holds replies back" "as_service \"select count(*) from claim_integration_jobs(50, 1) where kind = 'ig_private_reply';\"" "1"
JI=$(echo "select id from integration_jobs where kind = 'ig_private_reply' and status = 'running';" | q)
as_service "select finish_integration_job('$JI','done');" >/dev/null
expect_eq "event marked sent" "echo \"select count(*) from instagram_comment_events where outcome = 'sent';\" | q" "1"
expect_eq "cap reached: nothing claimed" "as_service \"select count(*) from claim_integration_jobs(50, 1) where kind = 'ig_private_reply';\"" "0"
expect_eq "higher cap releases it" "as_service \"select count(*) from claim_integration_jobs(50, 5) where kind = 'ig_private_reply';\"" "1"
JI2=$(echo "select id from integration_jobs where kind = 'ig_private_reply' and status = 'running';" | q)
as_service "select finish_integration_job('$JI2','failed','ig_551');" >/dev/null
expect_eq "creator activity by rule" "as_user $A \"select string_agg(outcome||':'||events, ',' order by outcome) from get_instagram_autodm_activity(30) where rule_id = '$RULE';\"" "deduped:1,expired:1,failed:1,rate_limited:1,sent:1"
expect_eq "activity is per creator" "as_user $B \"select count(*) from get_instagram_autodm_activity(30);\"" "0"
expect_fail "anon cannot read activity" "as_anon \"select count(*) from get_instagram_autodm_activity(30);\""
echo "update instagram_comment_events set created_at = now() - interval '31 days' where comment_id = 'c4';" | q >/dev/null
expect_eq "retention purges events after 30 days" "as_service \"select (purge_integration_data()->>'events');\"" "1"
expect_eq "data deletion callback forgets the account" "as_service \"select forget_instagram_account('9988', true);\"" "1"
expect_eq "connection and events gone" "echo \"select (select count(*) from creator_integrations where provider = 'instagram')||'|'||(select count(*) from instagram_comment_events);\" | q" "0|0"

echo "== oauth state"
ST=$(as_service "select create_integration_oauth_state('$A','google','$(printf 'v%.0s' {1..64})');" | tail -1)
expect_eq "state is 64 hex" "echo '$ST' | grep -cE '^[0-9a-f]{64}$'" "1"
expect_eq "state consumed once" "as_service \"select creator_id from consume_integration_oauth_state('$ST','google');\"" "$A"
expect_eq "second use fails" "as_service \"select count(*) from consume_integration_oauth_state('$ST','google');\"" "0"
ST2=$(as_service "select create_integration_oauth_state('$A','instagram',null);" | tail -1)
expect_eq "state is bound to its provider" "as_service \"select count(*) from consume_integration_oauth_state('$ST2','google');\"" "0"
echo "update integration_oauth_states set expires_at = now() - interval '1 minute' where state = '$ST2';" | q >/dev/null
expect_eq "expired state refused" "as_service \"select count(*) from consume_integration_oauth_state('$ST2','instagram');\"" "0"
for i in 1 2 3 4 5; do as_service "select create_integration_oauth_state('$B','google',null);" >/dev/null; done
expect_fail "too many open attempts refused" "as_service \"select create_integration_oauth_state('$B','google',null);\""
expect_fail "bad verifier refused" "as_service \"select create_integration_oauth_state('$A','google','short');\""

echo "== AI design quota"
expect_eq "first request" "as_service \"select consume_ai_design_quota('$A', 2, 0);\"" "1"
expect_eq "second request" "as_service \"select consume_ai_design_quota('$A', 2, 0);\"" "0"
expect_eq "limit reached" "as_service \"select consume_ai_design_quota('$A', 2, 0);\"" "-1"
expect_eq "limit is per creator" "as_service \"select consume_ai_design_quota('$B', 2, 0);\"" "1"
expect_eq "platform-wide limit" "as_service \"select consume_ai_design_quota('$B', 10, 3);\"" "-2"
expect_eq "creator reads own usage" "as_user $A \"select request_count from ai_design_usage;\"" "2"
expect_eq "other creator's usage hidden" "as_user $B \"select count(*) from ai_design_usage;\"" "1"

echo "== disconnect"
as_service "select replace_creator_busy_blocks('$A', now(), now() + interval '30 days', '[{\"start\":\"$S1ISO\",\"end\":\"$S1END\"}]');" >/dev/null
S6=$(as_anon "select slot_start from get_available_appointment_slots('linked','fb',3) order by slot_start offset 16 limit 1;" | tail -1)
as_anon "select 1 from create_creator_appointment('linked','fb','$S6','Gil','gil@example.com','');" >/dev/null
as_service "select disconnect_creator_integration('$A','google');" >/dev/null
expect_eq "tokens, busy time and queued work cleared" "echo \"select (select count(*) from creator_integration_tokens)||'|'||(select count(*) from creator_busy_blocks where creator_id = '$A')||'|'||(select count(*) from integration_jobs where kind like 'gcal%' and status = 'pending');\" | q" "0|0|0"
expect_eq "slots back to baseline after disconnect" "as_anon \"select count(*) from (select * from baseline_slots('linked','fb',3) except all select * from get_available_appointment_slots('linked','fb',3)) x;\"" "0"

echo "== re-run on a populated database"
apply "$MIGRATION"
expect_eq "migration re-applies cleanly" "echo \"select count(*) from instagram_autodm_rules;\" | q" "25"

echo "integrations: $ok passed, $bad failed"
