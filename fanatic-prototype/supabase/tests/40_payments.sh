#!/bin/bash
# Payments migration checks on a fresh database.
DB=paytest
A=bbbbbbbb-0000-0000-0000-000000000001
B=bbbbbbbb-0000-0000-0000-000000000002
$PSQL -U postgres -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
bash $(dirname $0)/apply_all.sh $DB | grep -v '^applied' 
q() { $PSQL -U postgres -d $DB -v ON_ERROR_STOP=1 -qtA 2>&1; }
as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
as_service() { printf "set role service_role;\n%s\n" "$1" | q; }
ok=0; bad=0
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-110)"; ok=$((ok+1)); else echo "FAIL  $1  -> $out"; bad=$((bad+1)); fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; ok=$((ok+1)); else echo "FAIL  $1  -> got '$out' want '$3'"; bad=$((bad+1)); fi; }

echo "insert into auth.users values ('$A'), ('$B');" | q >/dev/null
WEEK='[{"day":1,"enabled":true,"start":"00:00","end":"23:30"},{"day":2,"enabled":true,"start":"00:00","end":"23:30"},{"day":3,"enabled":true,"start":"00:00","end":"23:30"},{"day":4,"enabled":true,"start":"00:00","end":"23:30"},{"day":5,"enabled":true,"start":"00:00","end":"23:30"},{"day":6,"enabled":true,"start":"00:00","end":"23:30"},{"day":7,"enabled":true,"start":"00:00","end":"23:30"}]'
BLOCKS="[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"P\",\"copy\":\"\",\"active\":true},
 {\"id\":\"pb\",\"type\":\"booking\",\"title\":\"Paid call\",\"active\":true,\"access\":\"paid\",\"price\":\"499.50\",\"location\":\"Zoom\",\"meetingUrl\":\"https://zoom.example.com/c\",\"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":30,\"minNoticeMinutes\":60,\"windowDays\":3,\"weekly\":$WEEK}},
 {\"id\":\"pw\",\"type\":\"webinar\",\"title\":\"Paid live\",\"active\":true,\"access\":\"paid\",\"price\":\"199\",\"capacity\":1,\"timezone\":\"UTC\",\"startsAt\":\"2030-01-01T10:00:00Z\",\"meetingUrl\":\"https://zoom.example.com/w\"},
 {\"id\":\"pd\",\"type\":\"download\",\"title\":\"Ebook\",\"active\":true,\"access\":\"paid\",\"price\":\"99\",\"filePath\":\"$A/book.pdf\",\"fileName\":\"book.pdf\"},
 {\"id\":\"bad\",\"type\":\"download\",\"title\":\"Bad\",\"active\":true,\"access\":\"paid\",\"price\":\"0.50\",\"filePath\":\"$A/x.pdf\",\"fileName\":\"x.pdf\"}]"
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','payee','Payee','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
prep() { as_service "select id||'|'||amount_paise||'|'||platform_fee_paise||'|'||creator_amount_paise||'|'||coalesce(appointment_id::text,'-') from prepare_paid_order('payee','$1','Buyer','$2','+91 98765 43210','','$3'::boolean, $4, 'insta', 500);"; }

echo "== access control"
expect_fail "anon cannot prepare orders" "as_anon \"select prepare_paid_order('payee','pd','X','x@example.com',null,'',false,null,'',500);\""
expect_fail "creator cannot prepare orders" "as_user $A \"select prepare_paid_order('payee','pd','X','x@example.com',null,'',false,null,'',500);\""
expect_fail "anon cannot fulfil" "as_anon \"select fulfill_paid_order(gen_random_uuid(),'pay_ABCDEFGH',100);\""
expect_fail "creator cannot insert orders" "as_user $A \"insert into orders (creator_handle,block_id,block_type,title,amount_paise,platform_fee_paise,creator_amount_paise,customer_name,customer_email,linked_account_id) values ('payee','pd','download','x',100,0,100,'x','x@e.com','acc_X');\""
expect_fail "creator cannot self-activate payouts" "as_user $A \"insert into creator_payout_accounts (creator_id,status,razorpay_account_id) values ('$A','activated','acc_ABCDEFGH');\""

echo "== checkout gating"
expect_fail "no payout account -> refused" "prep pd buyer@example.com false null"
echo "insert into creator_payout_accounts (creator_id,razorpay_account_id,status) values ('$A','acc_TESTACCOUNT1','under_review');" | q >/dev/null
expect_fail "payout under review -> refused" "prep pd buyer@example.com false null"
echo "update creator_payout_accounts set status='activated' where creator_id='$A';" | q >/dev/null
expect_fail "price below Rs 1 refused" "prep bad buyer@example.com false null"
expect_fail "free block refused" "as_service \"select prepare_paid_order('payee','profile','B','b@example.com',null,'',false,null,'',500);\""
expect_fail "bad phone refused" "as_service \"select prepare_paid_order('payee','pd','B','b@example.com','12ab','',false,null,'',500);\""
expect_fail "fee bps out of range refused" "as_service \"select prepare_paid_order('payee','pd','B','b@example.com',null,'',false,null,'',9000);\""

echo "== paid download"
R=$(prep pd buyer@example.com true null | tail -1); O1=$(echo $R | cut -d'|' -f1)
expect_eq "amount/fee/creator split (5%)" "echo '$R' | cut -d'|' -f2-4" "9900|495|9405"
expect_fail "amount mismatch rejected" "as_service \"select fulfill_paid_order('$O1','pay_AAAAAAAA1',100);\""
expect_eq "fulfil download returns file path" "as_service \"select fulfillment_status||'|'||file_path||'|'||needs_refund from fulfill_paid_order('$O1','pay_AAAAAAAA1',9900);\"" "fulfilled|$A/book.pdf|false"
expect_eq "fulfil is idempotent" "as_service \"select fulfillment_status||'|'||(manage_token = (select manage_token from orders where id='$O1')) from fulfill_paid_order('$O1','pay_AAAAAAAA1',9900);\"" "fulfilled|true"
expect_eq "second different payment flagged for refund" "as_service \"select fulfillment_error||'|'||needs_refund from fulfill_paid_order('$O1','pay_BBBBBBBB2',9900);\"" "duplicate_payment|true"
OT=$(echo "select manage_token from orders where id='$O1';" | q)
expect_eq "manage page shows the purchase" "as_anon \"select record_type||'|'||status||'|'||is_paid||'|'||title from get_customer_record('$OT');\"" "order|paid|true|Ebook"
expect_eq "purchase analytics event" "echo \"select sum(event_count) from creator_storefront_analytics where event_type='purchase';\" | q" "1"
expect_eq "creator reads own order" "as_user $A \"select count(*) from orders;\"" "1"
expect_eq "other creator sees none" "as_user $B \"select count(*) from orders;\"" "0"
expect_eq "anon sees none" "as_anon \"select count(*) from orders;\"" "ERROR:  permission denied for table orders"
expect_eq "order totals" "as_user $A \"select paid_count||'|'||gross_paise||'|'||creator_paise from get_creator_order_totals(30);\"" "1|9900|9405"
expect_eq "contacts include purchase" "as_user $A \"select purchase_count||'|'||spent_paise||'|'||marketing_consent from get_creator_contacts() where email='buyer@example.com';\"" "1|9900|true"

echo "== refunds"
expect_fail "bad refund id rejected" "as_service \"select record_order_refund('$O1','nope',100);\""
expect_eq "partial refund" "as_service \"select (record_order_refund('$O1','rfnd_PARTIAL01',900)).status;\"" "partially_refunded"
expect_eq "same refund id is idempotent" "as_service \"select (r).refunded_paise from (select record_order_refund('$O1','rfnd_PARTIAL01',900) r) x;\"" "900"
expect_eq "remaining refund -> refunded" "as_service \"select (record_order_refund('$O1','rfnd_REST00001',9000)).status;\"" "refunded"
expect_eq "over-refund is clamped" "as_service \"select (r).refunded_paise from (select record_order_refund('$O1','rfnd_EXTRA0001',500) r) x;\"" "9900"

echo "== paid booking"
SLOT=$(as_anon "select slot_start from get_available_appointment_slots('payee','pb',3) order by slot_start offset 3 limit 1;" | tail -1)
R=$(prep pb booker@example.com false "'$SLOT'" | tail -1); O2=$(echo $R | cut -d'|' -f1); AP2=$(echo $R | cut -d'|' -f5)
expect_eq "booking price 499.50 -> 49950 paise" "echo '$R' | cut -d'|' -f2" "49950"
expect_eq "hold created as pending_payment" "echo \"select status||'|'||is_paid from appointments where id='$AP2';\" | q" "pending_payment|true"
expect_eq "hold hides slot" "as_anon \"select count(*) from get_available_appointment_slots('payee','pb',3) where slot_start='$SLOT';\"" "0"
expect_fail "free booking RPC cannot take held slot" "as_anon \"select create_creator_appointment('payee','pb','$SLOT','X','x@example.com','');\""
expect_eq "fulfil confirms booking + returns meeting link" "as_service \"select fulfillment_status||'|'||meeting_url||'|'||location from fulfill_paid_order('$O2','pay_CCCCCCCC3',49950);\"" "fulfilled|https://zoom.example.com/c|Zoom"
expect_eq "appointment confirmed, hold cleared" "echo \"select status||'|'||coalesce(hold_expires_at::text,'null') from appointments where id='$AP2';\" | q" "confirmed|null"
AT=$(echo "select manage_token from appointments where id='$AP2';" | q)
expect_eq "returns appointment token" "as_service \"select manage_token = '$AT' from fulfill_paid_order('$O2','pay_CCCCCCCC3',49950);\"" "t"
expect_eq "paid booking not self-cancellable" "as_anon \"select can_cancel||'|'||is_paid from get_customer_record('$AT');\"" "false|true"
expect_fail "customer cancel blocked for paid" "as_anon \"select cancel_customer_appointment('$AT');\""

echo "== late payment"
SLOT3=$(as_anon "select slot_start from get_available_appointment_slots('payee','pb',3) order by slot_start offset 8 limit 1;" | tail -1)
R=$(prep pb late@example.com false "'$SLOT3'" | tail -1); O3=$(echo $R | cut -d'|' -f1); AP3=$(echo $R | cut -d'|' -f5)
echo "update appointments set hold_expires_at = now() - interval '1 minute' where id='$AP3';" | q >/dev/null
expect_eq "expired hold, slot still free -> confirmed" "as_service \"select fulfillment_status from fulfill_paid_order('$O3','pay_DDDDDDDD4',49950);\"" "fulfilled"
SLOT4=$(as_anon "select slot_start from get_available_appointment_slots('payee','pb',3) order by slot_start offset 12 limit 1;" | tail -1)
R=$(prep pb slow@example.com false "'$SLOT4'" | tail -1); O4=$(echo $R | cut -d'|' -f1); AP4=$(echo $R | cut -d'|' -f5)
echo "update appointments set hold_expires_at = now() - interval '1 minute' where id='$AP4';" | q >/dev/null
as_anon "select 1 from create_creator_appointment('payee','pb','$SLOT4','Fast','fast@example.com','');" >/dev/null 2>&1
echo "update creator_storefronts set published_blocks = jsonb_set(published_blocks, '{1,access}', '\"free\"') where id='$A';" | q >/dev/null
as_anon "select 1 from create_creator_appointment('payee','pb','$SLOT4','Fast','fast@example.com','');" >/dev/null
echo "update creator_storefronts set published_blocks = jsonb_set(published_blocks, '{1,access}', '\"paid\"') where id='$A';" | q >/dev/null
expect_eq "slot taken meanwhile -> failed + needs refund" "as_service \"select fulfillment_status||'|'||fulfillment_error||'|'||needs_refund from fulfill_paid_order('$O4','pay_EEEEEEEE5',49950);\"" "failed|slot_unavailable|true"
as_service "select 1 from record_order_refund('$O4','rfnd_SLOTREF01',49950);" >/dev/null
expect_eq "full refund leaves the order refunded" "echo \"select status from orders where id='$O4';\" | q" "refunded"
as_service "select 1 from record_order_refund('$O3','rfnd_BOOKREF01',49950);" >/dev/null
expect_eq "refunding paid booking cancels it" "echo \"select status||'|'||cancelled_by from appointments where id='$AP3';\" | q" "cancelled|creator"

echo "== abandon"
SLOT5=$(as_anon "select slot_start from get_available_appointment_slots('payee','pb',3) order by slot_start offset 16 limit 1;" | tail -1)
R=$(prep pb abandon@example.com false "'$SLOT5'" | tail -1); O5=$(echo $R | cut -d'|' -f1)
as_service "select abandon_paid_order('$O5');" >/dev/null
expect_eq "abandoned order releases slot" "as_anon \"select count(*) from get_available_appointment_slots('payee','pb',3) where slot_start='$SLOT5';\"" "1"

echo "== paid webinar"
expect_fail "free webinar RPC rejects paid webinar" "as_anon \"select register_creator_webinar('payee','pw','X','x@example.com',false,'');\""
R=$(prep pw w1@example.com true null | tail -1); W1=$(echo $R | cut -d'|' -f1)
R=$(prep pw w2@example.com false null | tail -1); W2=$(echo $R | cut -d'|' -f1)
expect_eq "first paid registration fulfilled with link" "as_service \"select fulfillment_status||'|'||meeting_url from fulfill_paid_order('$W1','pay_FFFFFFFF6',19900);\"" "fulfilled|https://zoom.example.com/w"
expect_eq "capacity 1: second payment -> webinar_full refund" "as_service \"select fulfillment_error||'|'||needs_refund from fulfill_paid_order('$W2','pay_GGGGGGGG7',19900);\"" "webinar_full|true"
expect_fail "already-registered email cannot buy again" "prep pw w1@example.com false null"
WT=$(as_service "select manage_token from fulfill_paid_order('$W1','pay_FFFFFFFF6',19900);" | tail -1)
expect_eq "webinar token is registration token, marked paid" "as_anon \"select record_type||'|'||is_paid from get_customer_record('$WT');\"" "webinar|true"

echo "== rate limit"
for i in 1 2 3 4 5; do prep pd spam@example.com false null >/dev/null; done
expect_fail "6th open checkout for same email refused" "prep pd spam@example.com false null"

echo "== erasure keeps money records"
expect_eq "erase buyer via token" "as_anon \"select erase_customer_data('$WT') >= 1;\"" "t"
expect_eq "order anonymised, amount kept" "echo \"select customer_email||'|'||amount_paise||'|'||(erased_at is not null)||'|'||coalesce(customer_phone,'null') from orders where id='$W1';\" | q" "erased@invalid|19900|true|null"
expect_eq "registration deleted" "echo \"select count(*) from creator_webinar_registrations where customer_email='w1@example.com';\" | q" "0"
W1T=$(echo "select manage_token from orders where id='$W1';" | q)
expect_eq "anonymised order token no longer resolves" "as_anon \"select count(*) from get_customer_record('$W1T');\"" "0"

echo "== creator deletion keeps orders"
echo "delete from auth.users where id='$A';" | q >/dev/null
expect_eq "orders retained with creator_id null" "echo \"select count(*) from orders where creator_id is null;\" | q" "$(echo "select count(*) from orders;" | q)"
expect_eq "payout account removed" "echo \"select count(*) from creator_payout_accounts;\" | q" "0"

echo; echo "payments: $ok passed, $bad failed"
