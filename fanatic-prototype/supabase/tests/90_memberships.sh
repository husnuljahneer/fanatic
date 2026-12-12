#!/bin/bash
# Memberships migration checks on a fresh database (all migrations, like 40_payments.sh).
#   PSQL="docker exec -i fanatic-pgtest psql" bash supabase/tests/90_memberships.sh
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
export PSQL
DB=${DB:-memberships_test}
A=cccccccc-0000-0000-0000-000000000001
B=cccccccc-0000-0000-0000-000000000002
$PSQL -U postgres -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
bash "$(dirname "$0")/apply_all.sh" $DB | grep -v '^applied'
q() { $PSQL -U postgres -d $DB -v ON_ERROR_STOP=1 -qtA 2>&1; }
as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
as_service() { printf "set role service_role;\n%s\n" "$1" | q; }
ok=0; bad=0
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-110)"; ok=$((ok+1)); else echo "FAIL  $1  -> $out"; bad=$((bad+1)); fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; ok=$((ok+1)); else echo "FAIL  $1  -> got '$out' want '$3'"; bad=$((bad+1)); fi; }

# Email outbox stand-in when the email migration isn't present.
STUB_EMAIL=$(echo "select to_regprocedure('public.enqueue_email(uuid,text,text,text,jsonb,text)') is null;" | q)
if [ "$STUB_EMAIL" = "t" ]; then
  q >/dev/null <<'SQL'
create table public.test_outbox (kind text, to_email text, payload jsonb, dedupe text unique);
create function public.enqueue_email(p_creator_id uuid, p_kind text, p_to_email text, p_to_name text, p_payload jsonb, p_dedupe_key text)
returns void language sql security definer set search_path = '' as $$
  insert into public.test_outbox values (p_kind, p_to_email, p_payload, p_dedupe_key) on conflict do nothing;
$$;
revoke all on function public.enqueue_email(uuid, text, text, text, jsonb, text) from public, anon, authenticated;
SQL
fi
outbox() { if [ "$STUB_EMAIL" = "t" ]; then echo "select count(*) from test_outbox where dedupe like '$1%';" | q; else echo "skip"; fi; }
want_mail() { if [ "$STUB_EMAIL" = "t" ]; then echo "$1"; else echo "skip"; fi; }

echo "insert into auth.users values ('$A'), ('$B');" | q >/dev/null
BLOCKS='[{"id":"profile","type":"hero","title":"Club host","copy":"","active":true},
 {"id":"club","type":"membership","title":"Inner circle","active":true,"access":"paid","price":"199","yearlyPrice":"1999","memberCap":2,
  "points":"- Weekly live Q&A\n✓ Private Telegram group\n\nEarly access","communityUrl":"https://t.me/+secretInvite"},
 {"id":"solo","type":"membership","title":"Supporters","active":true,"access":"paid","price":"99","communityUrl":"https://discord.gg/abc"},
 {"id":"off","type":"membership","title":"Hidden","active":false,"access":"paid","price":"99"}]'
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','clubhost','Club Host','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $B "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$B','otherhost','Other','', '[{\"id\":\"club\",\"type\":\"membership\",\"title\":\"B club\",\"active\":true,\"price\":\"50\",\"communityUrl\":\"https://t.me/+b\"}]');" >/dev/null
as_user $B "select 1 from publish_creator_storefront();" >/dev/null

prep() { as_service "select membership_id||'|'||amount_paise||'|'||coalesce(razorpay_plan_id,'-') from prepare_membership('clubhost','$1','$2','Member','$3','+91 98765 43210',true,'insta',500);"; }
event() { as_service "select coalesce(previous_status,'')||'>'||status||'|'||changed||'|'||has_access from apply_membership_event('$1','$2','$3'::timestamptz,null,'2030-02-01T00:00:00Z',null,$4,'cust_ABCDEFGH','https://fanatic.example');"; }

echo "== private community link"
expect_eq "communityUrl stripped from published blocks" "echo \"select count(*) from creator_storefronts, jsonb_array_elements(published_blocks) b where b ? 'communityUrl';\" | q" "0"
expect_eq "draft keeps the link for the creator" "as_user $A \"select count(*) from creator_storefronts, jsonb_array_elements(blocks) b where b ? 'communityUrl';\"" "2"
expect_eq "link stored privately on publish" "echo \"select community_url from membership_block_details where creator_id='$A' and block_id='club';\" | q" "https://t.me/+secretInvite"
expect_eq "anon storefront read has no link" "as_anon \"select (blocks::text like '%secretInvite%') from get_published_storefront('clubhost');\"" "f"
expect_eq "anon cannot read private links" "as_anon \"select count(*) from membership_block_details;\"" "ERROR:  permission denied for table membership_block_details"
expect_eq "other creator cannot read A's links" "as_user $B \"select count(*) from membership_block_details where creator_id='$A';\"" "0"
expect_fail "creator cannot write private links directly" "as_user $A \"insert into membership_block_details values ('$A','x','https://evil.example');\""
as_user $A "update creator_storefronts set blocks = jsonb_set(blocks, '{2,communityUrl}', '\"\"') where id='$A';" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
expect_eq "cleared link removed on republish" "echo \"select count(*) from membership_block_details where creator_id='$A' and block_id='solo';\" | q" "0"
expect_eq "other link kept on republish" "echo \"select count(*) from membership_block_details where creator_id='$A' and block_id='club';\" | q" "1"

echo "== access control"
expect_fail "anon cannot prepare memberships" "as_anon \"select prepare_membership('clubhost','club','monthly','X','x@example.com',null,false,'',500);\""
expect_fail "creator cannot prepare memberships" "as_user $A \"select prepare_membership('clubhost','club','monthly','X','x@example.com',null,false,'',500);\""
expect_fail "anon cannot apply events" "as_anon \"select apply_membership_event('sub_ABCDEFGH','active',now(),null,null,null,1,null,null);\""
expect_fail "creator cannot record charges" "as_user $A \"select record_membership_charge('sub_ABCDEFGH','pay_ABCDEFGH',null,100,null,null);\""
expect_fail "creator cannot insert memberships" "as_user $A \"insert into memberships (creator_handle,block_id,title,billing_interval,amount_paise,platform_fee_bps,linked_account_id,customer_name,customer_email) values ('clubhost','club','x','monthly',100,0,'acc_X','x','x@e.com');\""
expect_fail "anon cannot erase arbitrary members" "as_anon \"select erase_membership_contact('$A','x@example.com');\""

echo "== checkout gating"
expect_fail "no payout account -> refused" "prep club monthly m1@example.com"
echo "insert into creator_payout_accounts (creator_id,razorpay_account_id,status) values ('$A','acc_CLUBACCOUNT1','activated');" | q >/dev/null
expect_fail "unknown interval refused" "prep club weekly m1@example.com"
expect_fail "yearly refused without a yearly price" "prep solo yearly m1@example.com"
expect_fail "inactive block refused" "prep off monthly m1@example.com"
expect_fail "fee bps out of range refused" "as_service \"select prepare_membership('clubhost','club','monthly','X','x@example.com',null,false,'',9000);\""
expect_fail "bad email refused" "prep club monthly not-an-email"
R=$(prep club monthly m1@example.com | tail -1); M1=$(echo $R | cut -d'|' -f1)
expect_eq "monthly price from block (paise), no plan yet" "echo '$R' | cut -d'|' -f2-3" "19900|-"
expect_eq "plan saved" "as_service \"select save_membership_plan('$A','club','monthly',19900,'plan_MONTHLY01');\"" "plan_MONTHLY01"
expect_eq "concurrent plan keeps the first id" "as_service \"select save_membership_plan('$A','club','monthly',19900,'plan_MONTHLY02');\"" "plan_MONTHLY01"
as_service "select attach_membership_subscription('$M1','plan_MONTHLY01','sub_MEMBER0001');" >/dev/null
expect_fail "subscription can't be attached twice" "as_service \"select attach_membership_subscription('$M1','plan_MONTHLY01','sub_MEMBER0009');\""
R=$(prep club yearly m2@example.com | tail -1); M2=$(echo $R | cut -d'|' -f1)
expect_eq "yearly price from block" "echo '$R' | cut -d'|' -f2" "199900"
expect_eq "plans are per block" "prep solo monthly m9@example.com | tail -1 | cut -d'|' -f3" "-"

echo "== member cap (2)"
expect_fail "third in-flight checkout refused (cap)" "prep club monthly m3@example.com"
as_service "select abandon_membership('$M2');" >/dev/null
expect_eq "abandoned checkout deleted" "echo \"select count(*) from memberships where id='$M2';\" | q" "0"
R=$(prep club monthly m3@example.com | tail -1); M3=$(echo $R | cut -d'|' -f1)
expect_eq "cap frees after abandon; plan reused" "echo '$R' | cut -d'|' -f3" "plan_MONTHLY01"
as_service "select attach_membership_subscription('$M3','plan_MONTHLY01','sub_MEMBER0003');" >/dev/null

echo "== lifecycle"
expect_eq "created -> authenticated" "event sub_MEMBER0001 authenticated 2030-01-01T00:00:01Z 0" "created>authenticated|true|false"
expect_eq "authenticated -> active (access)" "event sub_MEMBER0001 active 2030-01-01T00:00:02Z 1" "authenticated>active|true|true"
expect_eq "welcome email queued once" "outbox membership-welcome:" "$(want_mail 1)"
expect_fail "unknown status rejected" "event sub_MEMBER0001 created 2030-01-01T00:00:03Z 1"
expect_eq "older event ignored" "event sub_MEMBER0001 pending 2030-01-01T00:00:01Z 1" "active>active|false|true"
expect_eq "active -> authenticated not allowed" "event sub_MEMBER0001 authenticated 2030-01-01T00:00:04Z 1" "active>active|false|true"
expect_eq "duplicate event is a no-op" "event sub_MEMBER0001 active 2030-01-01T00:00:04Z 1" "active>active|false|true"
expect_eq "active -> pending keeps access (retrying)" "event sub_MEMBER0001 pending 2030-01-01T00:00:05Z 1" "active>pending|true|true"
expect_eq "pending -> halted removes access" "event sub_MEMBER0001 halted 2030-01-01T00:00:06Z 1" "pending>halted|true|false"
expect_eq "payment-failed email queued" "outbox membership-halted:" "$(want_mail 1)"
expect_eq "halted -> active" "event sub_MEMBER0001 active 2030-01-01T00:00:07Z 2" "halted>active|true|true"
expect_eq "already a member refused" "prep club monthly m1@example.com | grep -o 'already a member'" "already a member"
expect_eq "no second welcome on reactivation" "outbox membership-welcome:" "$(want_mail 1)"
R=$(prep solo monthly m7@example.com | tail -1); M7=$(echo $R | cut -d'|' -f1)
as_service "select attach_membership_subscription('$M7','plan_SOLO000001','sub_MEMBER0007');" >/dev/null
expect_eq "API read (no event time) applies without moving the watermark" "as_service \"select status||'|'||changed from apply_membership_event('sub_MEMBER0007','active',null,null,null,null,1,null,null);\"" "active|true"
expect_eq "watermark untouched by API read" "echo \"select coalesce(last_event_at::text,'none') from memberships where id='$M7';\" | q" "none"
expect_eq "later webhook still applies after API read" "event sub_MEMBER0007 cancelled 2030-01-01T00:00:01Z 1" "active>cancelled|true|false"
expect_eq "unknown subscription ignored" "event sub_NOTOURS01 active 2030-01-01T00:00:08Z 1 | wc -l | tr -d ' '" "0"
expect_eq "period and paid count stored" "echo \"select paid_count||'|'||current_end from memberships where id='$M1';\" | q" "2|2030-02-01 00:00:00+00"

echo "== charges and transfers"
charge() { as_service "select inserted||'|'||creator_amount_paise||'|'||transfer_status||'|'||needs_refund from record_membership_charge('$1','$2','inv_ABCDEFGH',$3,null,null);"; }
expect_eq "charge recorded with 5% fee" "charge sub_MEMBER0001 pay_CHARGE0001 19900" "true|18905|pending|false"
expect_eq "same payment is idempotent" "charge sub_MEMBER0001 pay_CHARGE0001 19900" "false|18905|pending|false"
expect_eq "one row per payment" "echo \"select count(*) from membership_charges where razorpay_payment_id='pay_CHARGE0001';\" | q" "1"
expect_fail "bad payment id rejected" "charge sub_MEMBER0001 nope 19900"
expect_eq "first claim wins" "as_service \"select count(*) from claim_membership_transfer('pay_CHARGE0001');\"" "1"
expect_eq "concurrent claim gets nothing" "as_service \"select count(*) from claim_membership_transfer('pay_CHARGE0001');\"" "0"
as_service "select complete_membership_transfer('pay_CHARGE0001','trf_TRANSFER01',null);" >/dev/null
expect_eq "transfer recorded" "echo \"select transfer_status||'|'||razorpay_transfer_id from membership_charges where razorpay_payment_id='pay_CHARGE0001';\" | q" "processed|trf_TRANSFER01"
expect_eq "no second transfer for the same payment" "as_service \"select count(*) from claim_membership_transfer('pay_CHARGE0001');\"" "0"
charge sub_MEMBER0001 pay_CHARGE0002 19900 >/dev/null
as_service "select count(*) from claim_membership_transfer('pay_CHARGE0002');" >/dev/null
as_service "select complete_membership_transfer('pay_CHARGE0002',null,'BAD_REQUEST_ERROR');" >/dev/null
expect_eq "failed transfer can be retried" "as_service \"select count(*) from claim_membership_transfer('pay_CHARGE0002');\"" "1"
as_service "select complete_membership_transfer('pay_CHARGE0002',null,'GATEWAY_ERROR');" >/dev/null
echo "update creator_payout_accounts set status='suspended' where creator_id='$A';" | q >/dev/null
expect_eq "suspended payouts: no transfer claim" "as_service \"select count(*) from claim_membership_transfer('pay_CHARGE0002');\"" "0"
expect_eq "reason recorded" "echo \"select transfer_status||'|'||transfer_error from membership_charges where razorpay_payment_id='pay_CHARGE0002';\" | q" "failed|payout_account_inactive"
echo "update creator_payout_accounts set status='activated' where creator_id='$A';" | q >/dev/null
expect_eq "purchase analytics counted once per membership" "echo \"select sum(event_count) from creator_storefront_analytics where event_type='purchase' and creator_id='$A';\" | q" "1"

echo "== member page"
T1=$(echo "select manage_token from memberships where id='$M1';" | q)
T3=$(echo "select manage_token from memberships where id='$M3';" | q)
page() { as_anon "select status||'|'||coalesce(community_url,'-')||'|'||has_access||'|'||can_cancel||'|'||can_erase from get_membership_by_token('$1');"; }
expect_eq "active member sees the community link" "page $T1" "active|https://t.me/+secretInvite|true|true|false"
expect_eq "perks parsed (bullets stripped, max 8)" "as_anon \"select array_to_string(perks,',') from get_membership_by_token('$T1');\"" "Weekly live Q&A,Private Telegram group,Early access"
expect_eq "receipts listed" "as_anon \"select jsonb_array_length(receipts) from get_membership_by_token('$T1');\"" "2"
expect_eq "unpaid checkout token shows nothing" "as_anon \"select count(*) from get_membership_by_token('$T3');\"" "0"
expect_eq "garbage token shows nothing" "as_anon \"select count(*) from get_membership_by_token('nope');\"" "0"
event sub_MEMBER0001 halted 2030-01-01T00:00:09Z 2 >/dev/null
expect_eq "halted member: no link, can erase" "page $T1" "halted|-|false|true|true"
event sub_MEMBER0001 active 2030-01-01T00:00:10Z 3 >/dev/null

echo "== RLS and studio"
expect_eq "creator reads own members" "as_user $A \"select count(*) from memberships;\"" "4"
expect_eq "other creator sees none" "as_user $B \"select count(*) from memberships;\"" "0"
expect_eq "anon sees none" "as_anon \"select count(*) from memberships;\"" "ERROR:  permission denied for table memberships"
expect_fail "creator can't read member tokens" "as_user $A \"select manage_token from memberships;\""
expect_eq "other creator sees no charges" "as_user $B \"select count(*) from membership_charges;\"" "0"
expect_eq "anon sees no charges" "as_anon \"select count(*) from membership_charges;\"" "ERROR:  permission denied for table membership_charges"
expect_eq "studio list hides unpaid checkouts" "as_user $A \"select count(*) from get_creator_members();\"" "2"
expect_eq "studio list empty for other creator" "as_user $B \"select count(*) from get_creator_members();\"" "0"
expect_fail "anon cannot list members" "as_anon \"select * from get_creator_members();\""
expect_eq "stats: active, MRR, paid" "as_user $A \"select active_count||'|'||mrr_paise||'|'||gross_30d_paise||'|'||failed_transfer_count||'|'||payout_ready from get_creator_membership_stats();\"" "1|19900|39800|1|true"
expect_fail "anon cannot read stats" "as_anon \"select * from get_creator_membership_stats();\""
expect_eq "contacts include members" "as_user $A \"select array_to_string(sources,',')||'|'||spent_paise||'|'||marketing_consent from get_creator_contacts() where email='m1@example.com';\"" "membership|39800|true"

echo "== consent"
echo "insert into creator_leads (creator_id,block_id,customer_name,customer_email,marketing_consent) values ('$A','guide','Member','m1@example.com',true);" | q >/dev/null
echo "update creator_leads set marketing_consent=false where creator_id='$A' and customer_email='m1@example.com';" | q >/dev/null
expect_eq "withdrawal on a lead reaches the membership" "echo \"select marketing_consent from memberships where id='$M1';\" | q" "f"
echo "update memberships set marketing_consent=true where id='$M1'; update creator_leads set marketing_consent=true where customer_email='m1@example.com';" | q >/dev/null
as_anon "select withdraw_membership_consent('$T1');" >/dev/null
expect_eq "member page withdrawal covers membership and lead" "echo \"select m.marketing_consent||'|'||l.marketing_consent from memberships m, creator_leads l where m.id='$M1' and l.customer_email='m1@example.com';\" | q" "false|false"

echo "== cancellation"
expect_fail "erase refused while active" "as_anon \"select erase_membership_by_token('$T1');\""
as_service "select mark_membership_cancel_requested('$M1','https://fanatic.example');" >/dev/null
expect_eq "cancel at cycle end recorded" "page $T1" "active|https://t.me/+secretInvite|true|false|false"
expect_eq "cancellation email queued" "outbox membership-cancelled:$M1" "$(want_mail 1)"
expect_eq "cycle end -> cancelled" "event sub_MEMBER0001 cancelled 2030-01-01T00:00:11Z 3" "active>cancelled|true|false"
expect_eq "cancellation email not repeated" "outbox membership-cancelled:$M1" "$(want_mail 1)"
expect_eq "cancelled is terminal" "event sub_MEMBER0001 active 2030-01-01T00:00:12Z 4" "cancelled>cancelled|false|false"
expect_eq "churn counted this month" "as_user $A \"select churned_this_month||'|'||active_count from get_creator_membership_stats();\"" "2|0"

echo "== erasure"
R=$(prep solo monthly m4@example.com | tail -1); M4=$(echo $R | cut -d'|' -f1)
as_service "select attach_membership_subscription('$M4','plan_SOLO000001','sub_MEMBER0004');" >/dev/null
event sub_MEMBER0004 active 2030-01-01T00:00:01Z 1 >/dev/null
T4=$(echo "select manage_token from memberships where id='$M4';" | q)
as_user $A "delete from creator_contact_profiles where email='m4@example.com';" >/dev/null
expect_eq "creator clearing notes doesn't erase the member" "echo \"select erased_at is null from memberships where id='$M4';\" | q" "t"
echo "insert into creator_contact_profiles (creator_id,email) values ('$A','m4@example.com');" | q >/dev/null
LT=$(echo "insert into creator_leads (creator_id,block_id,customer_name,customer_email,marketing_consent) values ('$A','guide','Four','m4@example.com',false) returning manage_token;" | q | head -1)
expect_eq "erasure via another manage link" "as_anon \"select erase_customer_data('$LT') >= 1;\"" "t"
expect_eq "membership anonymised, money kept" "echo \"select customer_email||'|'||amount_paise||'|'||(erased_at is not null)||'|'||coalesce(customer_phone,'null')||'|'||razorpay_subscription_id from memberships where id='$M4';\" | q" "erased@invalid|9900|true|null|sub_MEMBER0004"
expect_eq "erased member page is gone" "as_anon \"select count(*) from get_membership_by_token('$T4');\"" "0"
expect_eq "event on erased live membership flags it" "as_service \"select erased||'|'||status from apply_membership_event('sub_MEMBER0004','active','2030-01-02T00:00:00Z',null,null,null,1,null,null);\"" "true|active"
expect_eq "renewal after erasure: refund, no transfer" "charge sub_MEMBER0004 pay_CHARGE0004 9900" "true|9405|skipped|true"
as_service "select record_membership_charge_refund('pay_CHARGE0004','rfnd_ERASED0001',9900);" >/dev/null
expect_eq "refund recorded once" "charge sub_MEMBER0004 pay_CHARGE0004 9900" "false|9405|skipped|false"
expect_eq "erased member not in contacts" "as_user $A \"select count(*) from get_creator_contacts() where email in ('m4@example.com','erased@invalid');\"" "0"
expect_eq "member page erase after cancel" "as_anon \"select erase_membership_by_token('$T1') >= 1;\"" "t"
expect_eq "cancelled member anonymised" "echo \"select customer_email||'|'||(select count(*) from membership_charges where membership_id='$M1') from memberships where id='$M1';\" | q" "erased@invalid|2"
R=$(prep solo monthly m5@example.com | tail -1); M5=$(echo $R | cut -d'|' -f1)
as_service "select attach_membership_subscription('$M5','plan_SOLO000001','sub_MEMBER0005');" >/dev/null
event sub_MEMBER0005 active 2030-01-01T00:00:01Z 1 >/dev/null
as_user $A "select delete_creator_contact('m5@example.com');" >/dev/null
expect_eq "creator deleting a contact erases the member" "echo \"select customer_email from memberships where id='$M5';\" | q" "erased@invalid"

echo "== creator deletion keeps member records"
R=$(prep solo monthly m6@example.com | tail -1); M6=$(echo $R | cut -d'|' -f1)
echo "delete from auth.users where id='$A';" | q >/dev/null
expect_eq "memberships retained with creator_id null, not anonymised" "echo \"select (creator_id is null)||'|'||customer_email from memberships where id='$M6';\" | q" "true|m6@example.com"
expect_eq "charges retained" "echo \"select count(*) from membership_charges;\" | q" "3"
expect_eq "private links and plans removed" "echo \"select (select count(*) from membership_block_details where block_id='club' and creator_id='$A') + (select count(*) from membership_plans where creator_id='$A');\" | q" "0"

echo; echo "memberships: $ok passed, $bad failed"
