#!/bin/bash
# Commerce migration checks (discount codes, order bumps, ₹0 checkouts, paid questions, GST invoices)
# on a fresh database. Override the setup with COMMERCE_SETUP (a command that builds $DB) to test a
# migration file that is not in supabase/migrations yet.
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
DB=${DB:-commercetest}
A=cccccccc-0000-0000-0000-000000000001
B=cccccccc-0000-0000-0000-000000000002
$PSQL -U postgres -qc "drop database if exists $DB" -c "create database $DB" >/dev/null 2>&1
if [ -n "$COMMERCE_SETUP" ]; then eval "$COMMERCE_SETUP" | grep -v '^applied'; else bash "$(dirname "$0")/apply_all.sh" "$DB" | grep -v '^applied'; fi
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
 {\"id\":\"pd\",\"type\":\"download\",\"title\":\"Ebook\",\"active\":true,\"access\":\"paid\",\"price\":\"100\",\"filePath\":\"$A/book.pdf\",\"fileName\":\"book.pdf\",\"thankYouBlockId\":\"pq\"},
 {\"id\":\"pd2\",\"type\":\"download\",\"title\":\"Templates\",\"active\":false,\"access\":\"paid\",\"price\":\"50\",\"filePath\":\"$A/tpl.zip\",\"fileName\":\"tpl.zip\"},
 {\"id\":\"pdb\",\"type\":\"download\",\"title\":\"Course notes\",\"active\":true,\"access\":\"paid\",\"price\":\"100\",\"filePath\":\"$A/notes.pdf\",\"fileName\":\"notes.pdf\",\"bumpBlockId\":\"pd2\"},
 {\"id\":\"pb\",\"type\":\"booking\",\"title\":\"Paid call\",\"active\":true,\"access\":\"paid\",\"price\":\"500\",\"bumpBlockId\":\"pd2\",\"bumpPrice\":\"30\",\"location\":\"Zoom\",\"meetingUrl\":\"https://zoom.example.com/c\",\"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":30,\"minNoticeMinutes\":60,\"windowDays\":3,\"weekly\":$WEEK}},
 {\"id\":\"pq\",\"type\":\"question\",\"title\":\"Ask me\",\"active\":true,\"access\":\"paid\",\"price\":\"300\",\"replyWindow\":\"24h\",\"bumpBlockId\":\"pd2\"},
 {\"id\":\"pself\",\"type\":\"download\",\"title\":\"Self bump\",\"active\":true,\"access\":\"paid\",\"price\":\"100\",\"filePath\":\"$A/x.pdf\",\"fileName\":\"x.pdf\",\"bumpBlockId\":\"pself\"},
 {\"id\":\"fb\",\"type\":\"download\",\"title\":\"Free\",\"active\":true,\"access\":\"free\",\"filePath\":\"$A/f.pdf\",\"fileName\":\"f.pdf\"}]"
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','shop','Shop','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $B "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$B','other','Other','', '[{\"id\":\"od\",\"type\":\"download\",\"title\":\"Other\",\"active\":true,\"access\":\"paid\",\"price\":\"100\",\"filePath\":\"$B/o.pdf\",\"fileName\":\"o.pdf\"}]');" >/dev/null
as_user $B "select 1 from publish_creator_storefront();" >/dev/null
echo "insert into creator_payout_accounts (creator_id,razorpay_account_id,status) values ('$A','acc_TESTACCOUNT1','activated'), ('$B','acc_TESTACCOUNT2','activated');" | q >/dev/null

# prepare_checkout(block, email, slot, code, bump, state, question) -> order|total|transfer|discount|bump_order|is_free
pc() { as_service "select order_id||'|'||total_paise||'|'||transfer_paise||'|'||discount_paise||'|'||coalesce(bump_order_id::text,'-')||'|'||is_free from prepare_checkout('shop','$1','Buyer','$2',null,'',false,$3,'insta',500,'$4',$5,$6,$7);"; }
preview() { as_anon "select valid||'|'||discount_paise||'|'||total_paise||'|'||message from preview_discount_code('${3:-shop}','$1','$2');"; }
fulfil() { as_service "select fulfillment_status||'|'||coalesce(fulfillment_error,'-')||'|'||needs_refund||'|'||total_paise from fulfill_checkout('$1','$2',$3);"; }
code() { as_user $A "insert into discount_codes (creator_id,code,kind,percent_off,amount_off_paise,applies_to,block_ids,max_redemptions,once_per_email,starts_at,ends_at,active) values ('$A',$1);"; }

echo "== discount codes: creator management and RLS"
code "'save10','percent',10,null,'all','{}',null,false,null,null,true" >/dev/null
code "'FIXED50','fixed',null,5000,'blocks','{pd,pd}',null,false,null,null,true" >/dev/null
code "'FREE100','percent',100,null,'all','{}',2,false,null,null,true" >/dev/null
code "'EXPIRED','percent',20,null,'all','{}',null,false,now()-interval '2 days',now()-interval '1 day',true" >/dev/null
code "'FUTURE','percent',20,null,'all','{}',null,false,now()+interval '1 day',null,true" >/dev/null
code "'ONCE','percent',10,null,'all','{}',null,true,null,null,true" >/dev/null
code "'EXH','percent',10,null,'all','{}',1,false,null,null,true" >/dev/null
code "'OFF','percent',10,null,'all','{}',null,false,null,null,false" >/dev/null
code "'FIXEDBIG','fixed',null,100000,'all','{}',null,false,null,null,true" >/dev/null
code "'ALMOST','fixed',null,9950,'blocks','{pd}',null,false,null,null,true" >/dev/null
echo "update discount_codes set redemption_count = 1 where code = 'EXH';" | q >/dev/null
expect_eq "code stored upper-case, block ids de-duplicated" "as_user $A \"select code||'|'||(select string_agg(code,',') from discount_codes where code='FIXED50')||'|'||array_length((select block_ids from discount_codes where code='FIXED50'),1) from discount_codes where code='SAVE10';\"" "SAVE10|FIXED50|1"
expect_fail "duplicate code refused" "code \"'SAVE10','percent',5,null,'all','{}',null,false,null,null,true\""
expect_fail "100% code without a cap refused" "code \"'ALLFREE','percent',100,null,'all','{}',null,false,null,null,true\""
expect_fail "bad code format refused" "code \"'a b','percent',5,null,'all','{}',null,false,null,null,true\""
expect_fail "percent code with an amount refused" "code \"'MIXED','percent',5,500,'all','{}',null,false,null,null,true\""
expect_fail "creator cannot set redemption_count" "as_user $A \"update discount_codes set redemption_count = 0 where code='EXH';\""
expect_fail "creator cannot create a code for someone else" "as_user $B \"insert into discount_codes (creator_id,code,kind,percent_off) values ('$A','STEAL','percent',50);\""
expect_eq "other creator sees none of the codes" "as_user $B \"select count(*) from discount_codes;\"" "0"
expect_eq "anon cannot read codes" "as_anon \"select count(*) from discount_codes;\"" "ERROR:  permission denied for table discount_codes"
expect_eq "used code cannot be deleted" "as_user $A \"with d as (delete from discount_codes where code='EXH' returning 1) select count(*) from d;\"" "0"
expect_eq "unused code can be deleted" "as_user $A \"insert into discount_codes (creator_id,code,kind,percent_off) values ('$A','TEMP','percent',5); with d as (delete from discount_codes where code='TEMP' returning 1) select count(*) from d;\"" "1"

echo "== preview (public, enumeration-safe)"
GENERIC="This code isn't valid for this offer."
expect_eq "10% off ₹100" "preview pd save10" "true|1000|9000|Code applied: 10% off."
expect_eq "fixed ₹50 on its block" "preview pd FIXED50" "true|5000|5000|Code applied."
expect_eq "total below ₹1 is raised to ₹1" "preview pd ALMOST" "true|9900|100|Code applied."
expect_eq "100% code -> free" "preview pd FREE100" "true|10000|0|Code applied: this offer is free."
for c in NOPE EXPIRED FUTURE EXH OFF FIXEDBIG; do expect_eq "$c gets the generic answer" "preview pd $c" "false|0|10000|$GENERIC"; done
expect_eq "code for another block gets the generic answer" "preview pq FIXED50" "false|0|30000|$GENERIC"
expect_eq "another creator's code gets the generic answer" "preview od SAVE10 other" "false|0|10000|$GENERIC"
expect_fail "free block cannot be previewed" "preview fb SAVE10"
expect_eq "anon cannot read attempt counters" "as_anon \"select count(*) from discount_code_attempts;\"" "ERROR:  permission denied for table discount_code_attempts"
expect_eq "failures were counted per creator" "echo \"select sum(failures) from discount_code_attempts where creator_id='$A';\" | q" "7"

echo "== checkout amounts and fees"
R=$(pc pd buyer1@example.com null SAVE10 false null null | tail -1); O1=$(echo $R | cut -d'|' -f1)
expect_eq "10% code: total/transfer/discount" "echo '$R' | cut -d'|' -f2-6" "9000|8550|1000|-|false"
expect_eq "order row keeps list price, code and split" "echo \"select amount_paise||'|'||platform_fee_paise||'|'||creator_amount_paise||'|'||list_price_paise||'|'||discount_code||'|'||checkout_total_paise from orders where id='$O1';\" | q" "9000|450|8550|10000|SAVE10|9000"
expect_eq "redemption not counted at checkout start" "echo \"select redemption_count from discount_codes where code='SAVE10';\" | q" "0"
R=$(pc pdb bump1@example.com null '' true null null | tail -1); O2=$(echo $R | cut -d'|' -f1); C2=$(echo $R | cut -d'|' -f5)
expect_eq "bump at the add-on's own price: total covers both, one transfer" "echo '$R' | cut -d'|' -f2-4" "15000|14250|0"
expect_eq "bump is a child order row" "echo \"select (parent_order_id='$O2')::text||'|'||block_type||'|'||amount_paise||'|'||platform_fee_paise||'|'||file_path||'|'||coalesce(razorpay_order_id,'-') from orders where id='$C2';\" | q" "true|download|5000|250|$A/tpl.zip|-"
R=$(pc pdb bump2@example.com null SAVE10 true null null | tail -1); O3=$(echo $R | cut -d'|' -f1)
expect_eq "code applies to the main offer only" "echo '$R' | cut -d'|' -f2-4" "14000|13300|1000"
SLOT=$(as_anon "select slot_start from get_available_appointment_slots('shop','pb',3) order by slot_start offset 3 limit 1;" | tail -1)
R=$(pc pb booker@example.com "'$SLOT'" '' true null null | tail -1); O4=$(echo $R | cut -d'|' -f1)
expect_eq "booking + bump at a set bump price (₹30)" "echo '$R' | cut -d'|' -f2-3" "53000|50350"
expect_eq "booking hold created by the same helper" "echo \"select a.status from orders o join appointments a on a.id=o.appointment_id where o.id='$O4';\" | q" "pending_payment"
expect_fail "bump on a block without one refused" "pc pd x1@example.com null '' true null null"
expect_fail "a block cannot bump itself" "pc pself x2@example.com null '' true null null"
expect_fail "invalid code refused at checkout" "pc pd x3@example.com null NOPE false null null"
expect_fail "question needs text" "pc pq x4@example.com null '' false null null"
expect_fail "question over 2,000 characters refused" "pc pq x5@example.com null '' false null \"repeat('a',2001)\""
expect_fail "anon cannot prepare checkouts" "as_anon \"select prepare_checkout('shop','pd','X','x@example.com',null,'',false,null,'',500,'',false,null,null);\""
expect_fail "creator cannot prepare checkouts" "as_user $A \"select prepare_checkout('shop','pd','X','x@example.com',null,'',false,null,'',500,'',false,null,null);\""
expect_eq "old prepare_paid_order still works" "as_service \"select amount_paise||'|'||platform_fee_paise||'|'||creator_amount_paise from prepare_paid_order('shop','pd','Old','old@example.com',null,'',false,null,'',500);\"" "10000|500|9500"
OLD=$(echo "select id from orders where customer_email='old@example.com';" | q)
expect_eq "old fulfill_paid_order still works" "as_service \"select fulfillment_status||'|'||file_path from fulfill_paid_order('$OLD','pay_OLDPATH001',10000);\"" "fulfilled|$A/book.pdf"
expect_eq "new fulfil accepts an order from the old checkout" "fulfil $OLD pay_OLDPATH001 10000" "fulfilled|-|false|10000"

echo "== paid fulfilment with bump"
expect_fail "payment for the main offer only is rejected" "fulfil $O2 pay_BUMPPAY0001 10000"
expect_eq "fulfil parent + add-on" "as_service \"select fulfillment_status||'|'||file_path||'|'||(bump_order_id='$C2')||'|'||bump_title from fulfill_checkout('$O2','pay_BUMPPAY0001',15000);\"" "fulfilled|$A/notes.pdf|true|Templates"
expect_eq "add-on paid and delivered, no Razorpay ids of its own" "echo \"select status||'|'||fulfillment_status||'|'||coalesce(razorpay_payment_id,'-') from orders where id='$C2';\" | q" "paid|fulfilled|-"
expect_eq "fulfil is idempotent" "fulfil $O2 pay_BUMPPAY0001 15000" "fulfilled|-|false|15000"
expect_eq "second payment flagged for refund" "fulfil $O2 pay_BUMPPAY0002 15000" "fulfilled|duplicate_payment|true|15000"
expect_eq "purchase analytics for both offers" "echo \"select string_agg(block_id||':'||event_count, ',' order by block_id) from creator_storefront_analytics where event_type='purchase' and block_id in ('pdb','pd2');\" | q" "pd2:1,pdb:1"
T2=$(echo "select manage_token from orders where id='$O2';" | q)
expect_eq "manage page lists both items" "as_anon \"select string_agg(title||':'||is_addon||':'||can_download, ',') from get_customer_order_items('$T2');\"" "Course notes:false:true,Templates:true:true"
expect_eq "add-on download resolves through the parent token" "as_service \"select file_path from get_order_download('$T2','$C2');\"" "$A/tpl.zip"
expect_eq "download of an order outside the checkout refused" "as_service \"select count(*) from get_order_download('$T2','$O1');\"" "0"
expect_fail "anon cannot resolve download paths" "as_anon \"select * from get_order_download('$T2','$C2');\""
expect_eq "fulfil paid order with code" "fulfil $O1 pay_CODEPAY0001 9000" "fulfilled|-|false|9000"
expect_eq "redemption counted at fulfilment, once" "fulfil $O1 pay_CODEPAY0001 9000 >/dev/null; echo \"select redemption_count||'|'||(select count(*) from discount_redemptions) from discount_codes where code='SAVE10';\" | q" "1|1"
expect_eq "creator reads own redemptions only" "as_user $B \"select count(*) from discount_redemptions;\"" "0"

echo "== refunds across a checkout"
expect_eq "full-payment refund spills to the add-on" "as_service \"select 1 from record_checkout_refund('$O2','rfnd_GROUPREF01',15000);\" >/dev/null; echo \"select string_agg(status||':'||refunded_paise, ',' order by parent_order_id nulls first) from orders where id in ('$O2','$C2');\" | q" "refunded:10000,refunded:5000"
expect_eq "same refund id again is a no-op (via the child)" "as_service \"select (r).refunded_paise from (select record_checkout_refund('$C2','rfnd_GROUPREF01',5000) r) x;\"" "5000"
expect_eq "fulfil booking + bump" "fulfil $O4 pay_BOOKBUMP001 53000" "fulfilled|-|false|53000"
C4=$(echo "select id from orders where parent_order_id='$O4';" | q)
expect_eq "refund of the add-on only leaves the booking" "as_service \"select (record_checkout_refund('$C4','rfnd_BUMPONLY1',3000)).status;\" >/dev/null; echo \"select string_agg(o.status, ',' order by o.parent_order_id nulls first)||'|'||(select a.status from appointments a join orders p on p.appointment_id=a.id where p.id='$O4') from orders o where o.id in ('$O4','$C4');\" | q" "paid,refunded|confirmed"
expect_fail "invalid refund id rejected" "as_service \"select record_checkout_refund('$O4','nope',100);\""
expect_fail "anon cannot record refunds" "as_anon \"select record_checkout_refund('$O4','rfnd_ANONREF001',100);\""

echo "== ₹0 checkouts (no Razorpay)"
R=$(pc pd free1@example.com null FREE100 false null null | tail -1); F1=$(echo $R | cut -d'|' -f1)
expect_eq "100% code -> free order, no fee, no transfer" "echo '$R' | cut -d'|' -f2-6" "0|0|10000|-|true"
expect_eq "free order row" "echo \"select amount_paise||'|'||platform_fee_paise||'|'||creator_amount_paise||'|'||status from orders where id='$F1';\" | q" "0|0|0|created"
expect_fail "paid fulfilment refuses a ₹0 order" "fulfil $F1 pay_FREEPAY0001 0"
expect_fail "free fulfilment refuses a paid order" "as_service \"select * from fulfill_free_checkout('$O3');\""
expect_eq "free fulfilment delivers" "as_service \"select fulfillment_status||'|'||file_path||'|'||needs_refund from fulfill_free_checkout('$F1');\"" "fulfilled|$A/book.pdf|false"
expect_eq "free fulfilment is idempotent" "as_service \"select fulfillment_status from fulfill_free_checkout('$F1');\" >/dev/null; echo \"select redemption_count from discount_codes where code='FREE100';\" | q" "1"
expect_eq "free order: paid, no Razorpay ids" "echo \"select status||'|'||coalesce(razorpay_payment_id,'-')||'|'||coalesce(razorpay_order_id,'-') from orders where id='$F1';\" | q" "paid|-|-"
R=$(pc pd free2@example.com null FREE100 false null null | tail -1); F2=$(echo $R | cut -d'|' -f1)
R=$(pc pd free3@example.com null FREE100 false null null | tail -1); F3=$(echo $R | cut -d'|' -f1)
expect_eq "last allowed use is delivered" "as_service \"select fulfillment_status from fulfill_free_checkout('$F2');\"" "fulfilled"
expect_eq "cap reached: next free order is refused, nothing to refund" "as_service \"select fulfillment_status||'|'||fulfillment_error||'|'||needs_refund from fulfill_free_checkout('$F3');\"" "failed|discount_unavailable|false"
expect_eq "refused free order is closed, cap holds" "echo \"select (select status from orders where id='$F3')||'|'||redemption_count from discount_codes where code='FREE100';\" | q" "failed|2"
expect_fail "exhausted code refused at checkout start" "pc pd free4@example.com null FREE100 false null null"
code "'RACE','percent',100,null,'all','{}',1,false,null,null,true" >/dev/null
R=$(pc pd race1@example.com null RACE false null null | tail -1); RC1=$(echo $R | cut -d'|' -f1)
R=$(pc pd race2@example.com null RACE false null null | tail -1); RC2=$(echo $R | cut -d'|' -f1)
# Session 1 holds the code's row lock for 2 seconds; session 2 must wait and then see the cap.
printf "set role service_role;\nbegin;\nselect 1 from fulfill_free_checkout('%s');\nselect pg_sleep(2);\ncommit;\n" "$RC1" | q >/dev/null &
sleep 0.5
printf "set role service_role;\nselect 1 from fulfill_free_checkout('%s');\n" "$RC2" | q >/dev/null &
wait
expect_eq "concurrent free redemptions: exactly one wins" "echo \"select redemption_count||'|'||(select string_agg(status, ',' order by customer_email) from orders where id in ('$RC1','$RC2')) from discount_codes where code='RACE';\" | q" "1|paid,failed"
code "'PAIDRACE','percent',10,null,'all','{}',null,false,null,null,true" >/dev/null
R=$(pc pd prace1@example.com null PAIDRACE false null null | tail -1); PR1=$(echo $R | cut -d'|' -f1)
R=$(pc pd prace2@example.com null PAIDRACE false null null | tail -1); PR2=$(echo $R | cut -d'|' -f1)
printf "set role service_role;\nbegin;\nselect 1 from fulfill_checkout('%s','pay_PRACE00001',9000);\nselect pg_sleep(1);\ncommit;\n" "$PR1" | q >/dev/null &
printf "set role service_role;\nbegin;\nselect 1 from fulfill_checkout('%s','pay_PRACE00002',9000);\nselect pg_sleep(1);\ncommit;\n" "$PR2" | q >/dev/null &
wait
expect_eq "concurrent paid redemptions: no lost update" "echo \"select redemption_count from discount_codes where code='PAIDRACE';\" | q" "2"
R=$(pc pd once@example.com null ONCE false null null | tail -1); ON1=$(echo $R | cut -d'|' -f1)
fulfil $ON1 pay_ONCEPAY001 9000 >/dev/null
expect_fail "once-per-email code refused for the same buyer" "pc pd ONCE@example.com null ONCE false null null"
expect_eq "once-per-email code still works for another buyer" "pc pd other@example.com null ONCE false null null | tail -1 | cut -d'|' -f2" "9000"
SLOT2=$(as_anon "select slot_start from get_available_appointment_slots('shop','pb',3) order by slot_start offset 8 limit 1;" | tail -1)
R=$(pc pb freebook@example.com "'$SLOT2'" FREE100 false null null | tail -1)
expect_fail "exhausted 100% code cannot book either" "echo '$R' | grep -q '|true$' || echo ERROR"
code "'BOOKFREE','percent',100,null,'blocks','{pb}',5,false,null,null,true" >/dev/null
R=$(pc pb freebook@example.com "'$SLOT2'" BOOKFREE false null null | tail -1); FB=$(echo $R | cut -d'|' -f1)
expect_eq "free booking confirmed without Razorpay" "as_service \"select fulfillment_status||'|'||meeting_url from fulfill_free_checkout('$FB');\"" "fulfilled|https://zoom.example.com/c"

echo "== paid questions"
R=$(pc pq asker@example.com null '' false null "'How do I price my first course?'" | tail -1); Q1=$(echo $R | cut -d'|' -f1)
expect_eq "question price" "echo '$R' | cut -d'|' -f2" "30000"
expect_eq "unpaid question hidden from the creator" "as_user $A \"select count(*) from creator_questions;\"" "0"
expect_eq "fulfil opens the question with a 24h deadline" "fulfil $Q1 pay_QUESTION001 30000 >/dev/null; echo \"select status||'|'||(extract(epoch from due_at - asked_at)/3600)::int from creator_questions where order_id='$Q1';\" | q" "open|24"
expect_eq "fulfil result points at the question" "as_service \"select (question_id is not null)||'|'||block_type from fulfill_checkout('$Q1','pay_QUESTION001',30000);\"" "true|question"
QID=$(echo "select id from creator_questions where order_id='$Q1';" | q)
expect_eq "creator sees the open question" "as_user $A \"select count(*) from creator_questions where status='open';\"" "1"
expect_eq "other creator sees none" "as_user $B \"select count(*) from creator_questions;\"" "0"
expect_eq "anon cannot read questions" "as_anon \"select count(*) from creator_questions;\"" "ERROR:  permission denied for table creator_questions"
expect_fail "creator cannot write questions directly" "as_user $A \"update creator_questions set answer='x';\""
expect_fail "other creator cannot answer" "as_user $B \"select answer_creator_question('$QID','Hi');\""
expect_fail "empty answer refused" "as_user $A \"select answer_creator_question('$QID','   ');\""
expect_fail "answer over 10,000 characters refused" "as_user $A \"select answer_creator_question('$QID',repeat('a',10001));\""
expect_fail "anon cannot answer" "as_anon \"select answer_creator_question('$QID','Hi');\""
expect_eq "answer works with or without the email migration" "as_user $A \"select (answer_creator_question('$QID','Start with a pilot at ₹999.')).status;\"" "answered"
QT=$(echo "select manage_token from orders where id='$Q1';" | q)
expect_eq "buyer reads the answer on the manage page" "as_anon \"select status||'|'||answer from get_customer_question('$QT');\"" "answered|Start with a pilot at ₹999."
expect_eq "manage record type for a question" "as_anon \"select record_type||'|'||is_paid from get_customer_record('$QT');\"" "order_question|true"
# Email contract: the real outbox when the email migration is applied, else a stand-in.
if [ "$(echo "select to_regprocedure('public.enqueue_email(uuid,text,text,text,jsonb,text)') is not null;" | q)" = "t" ]; then
  OUTBOX=email_outbox
else
  OUTBOX=test_outbox
  echo "create table test_outbox (creator_id uuid, kind text, to_email text, payload jsonb, dedupe_key text unique);
create function public.enqueue_email(p_creator_id uuid, p_kind text, p_to_email text, p_to_name text, p_payload jsonb, p_dedupe_key text) returns void language sql security definer set search_path = '' as \$\$ insert into public.test_outbox values (p_creator_id, p_kind, p_to_email, p_payload, p_dedupe_key) on conflict (dedupe_key) do nothing \$\$;
revoke all on function public.enqueue_email(uuid,text,text,text,jsonb,text) from public, anon, authenticated;" | q >/dev/null
fi
R=$(pc pq asker2@example.com null '' false null "'Second question'" | tail -1); Q2=$(echo $R | cut -d'|' -f1)
fulfil $Q2 pay_QUESTION002 30000 >/dev/null
QID2=$(echo "select id from creator_questions where order_id='$Q2';" | q)
as_user $A "select 1 from answer_creator_question('$QID2','First answer');" >/dev/null
as_user $A "select 1 from answer_creator_question('$QID2','Edited answer');" >/dev/null
expect_eq "answer enqueues one notice email (edits don't resend)" "echo \"select count(*)||'|'||min(kind)||'|'||min(to_email)||'|'||min(dedupe_key) from $OUTBOX where to_email='asker2@example.com' and kind='notice';\" | q" "1|notice|asker2@example.com|question-answered:$QID2"
expect_eq "notice payload follows the contract" "echo \"select (payload ? 'subject')::text||(payload ? 'heading')::text||jsonb_typeof(payload->'lines')||(payload->>'reply_to_creator') from $OUTBOX where to_email='asker2@example.com' and kind='notice';\" | q" "truetruearrayfalse"
R=$(pc pq late@example.com null '' false null "'Overdue one'" | tail -1); Q3=$(echo $R | cut -d'|' -f1)
fulfil $Q3 pay_QUESTION003 30000 >/dev/null
echo "update creator_questions set due_at = now() - interval '1 hour' where order_id='$Q3';" | q >/dev/null
expect_eq "creator sees it overdue" "as_user $A \"select count(*) from creator_questions where status='open' and due_at < now();\"" "1"
expect_eq "full refund marks the question refunded" "as_service \"select 1 from record_checkout_refund('$Q3','rfnd_QUESTREF1',30000);\" >/dev/null; echo \"select status from creator_questions where order_id='$Q3';\" | q" "refunded"
R=$(pc pq abandon@example.com null '' true null "'Never paid'" | tail -1); QA=$(echo $R | cut -d'|' -f1)
as_service "select abandon_checkout('$QA');" >/dev/null
expect_eq "abandon: parent and add-on failed, unpaid question deleted" "echo \"select string_agg(status, ',')||'|'||(select count(*) from creator_questions where order_id='$QA') from orders where id='$QA' or parent_order_id='$QA';\" | q" "failed,failed|0"

echo "== GST: tax profile and invoices"
expect_eq "valid GSTIN" "echo \"select is_valid_gstin('27AAPFU0939F1ZV');\" | q" "t"
expect_eq "wrong check character" "echo \"select is_valid_gstin('27AAPFU0939F1ZX');\" | q" "f"
expect_eq "unknown state code" "echo \"select is_valid_gstin('99AAPFU0939F1ZV');\" | q" "f"
expect_eq "lower case rejected" "echo \"select is_valid_gstin('27aapfu0939f1zv');\" | q" "f"
expect_fail "invalid GSTIN refused" "as_user $A \"select save_creator_tax_profile(true,'27AAPFU0939F1ZX','Shop Pvt Ltd','1 MG Road, Pune','27','FAN',null);\""
expect_fail "GSTIN and state must match" "as_user $A \"select save_creator_tax_profile(true,'27AAPFU0939F1ZV','Shop Pvt Ltd','1 MG Road, Pune','29','FAN',null);\""
expect_fail "registered needs address" "as_user $A \"select save_creator_tax_profile(true,'27AAPFU0939F1ZV','Shop Pvt Ltd','','27','FAN',null);\""
expect_fail "anon cannot save tax details" "as_anon \"select save_creator_tax_profile(false,null,null,null,null,null,null);\""
expect_eq "creator saves tax profile (spaces and case normalised)" "as_user $A \"select (p).gstin||'|'||(p).state_code||'|'||(p).gst_registered from (select save_creator_tax_profile(true,' 27aapfu0939f1zv ','Shop Pvt Ltd','1 MG Road, Pune',null,'fan','998431') p) x;\"" "27AAPFU0939F1ZV|27|true"
expect_eq "other creator cannot read it" "as_user $B \"select count(*) from creator_tax_profiles;\"" "0"
expect_eq "checkout options: GST + state, codes, bump" "as_anon \"select gst_registered||'|'||creator_state_code||'|'||accepts_codes||'|'||bump_block_id||'|'||bump_price_paise from get_checkout_options('shop','pdb');\"" "true|27|true|pd2|5000"
expect_eq "checkout options without bump; other creator not registered" "as_anon \"select coalesce(bump_block_id,'-') from get_checkout_options('shop','pd');\" ; as_anon \"select gst_registered||'|'||coalesce(creator_state_code,'-')||'|'||accepts_codes from get_checkout_options('other','od');\"" "false|-|false"
FY=$(echo "select lpad((commerce_fy_start(now())%100)::text,2,'0')||'-'||lpad(((commerce_fy_start(now())+1)%100)::text,2,'0');" | q)
expect_fail "invalid buyer state refused" "pc pd gst0@example.com null '' false \"'99'\" null"
R=$(pc pd gst1@example.com null SAVE10 false null null | tail -1); G1=$(echo $R | cut -d'|' -f1)
fulfil $G1 pay_GSTINTRA01 9000 >/dev/null
expect_eq "intra-state invoice: CGST + SGST on GST-inclusive ₹90" "echo \"select invoice_number||'|'||place_of_supply||'|'||taxable_paise||'|'||cgst_paise||'|'||sgst_paise||'|'||igst_paise||'|'||total_paise from order_invoices where order_id='$G1';\" | q" "FAN/$FY/000001|27|7627|686|687|0|9000"
R=$(pc pdb gst2@example.com null '' true "'29'" null | tail -1); G2=$(echo $R | cut -d'|' -f1)
fulfil $G2 pay_GSTINTER01 15000 >/dev/null
expect_eq "inter-state invoice with add-on: IGST, two lines" "echo \"select invoice_number||'|'||place_of_supply||'|'||taxable_paise||'|'||igst_paise||'|'||cgst_paise||'|'||total_paise||'|'||jsonb_array_length(lines) from order_invoices where order_id='$G2';\" | q" "FAN/$FY/000002|29|12712|2288|0|15000|2"
SLOT3=$(as_anon "select slot_start from get_available_appointment_slots('shop','pb',3) order by slot_start offset 12 limit 1;" | tail -1)
R=$(pc pb gst3@example.com "'$SLOT3'" '' false null null | tail -1); G3=$(echo $R | cut -d'|' -f1)
# The hold lapses and someone else books the same time before the payment lands.
echo "update appointments set status='expired', hold_expires_at=now()-interval '1 minute' where id=(select appointment_id from orders where id='$G3'); insert into appointments (creator_id,block_id,title,customer_name,customer_email,starts_at,ends_at,timezone,status) select creator_id,block_id,title,'X','x@else.com',starts_at,ends_at,timezone,'confirmed' from appointments where id=(select appointment_id from orders where id='$G3');" | q >/dev/null
expect_eq "slot taken while paying -> refund flagged" "fulfil $G3 pay_GSTFAIL001 50000" "failed|slot_unavailable|true|50000"
expect_eq "failed fulfilment issues no invoice" "echo \"select count(*) from order_invoices where order_id='$G3';\" | q" "0"
R=$(pc pd gst4@example.com null '' false null null | tail -1); G4=$(echo $R | cut -d'|' -f1)
fulfil $G4 pay_GSTNEXT001 10000 >/dev/null
expect_eq "numbering stays gapless after a failure" "echo \"select invoice_number from order_invoices where order_id='$G4';\" | q" "FAN/$FY/000003"
expect_eq "₹0 orders get no invoice" "R=\$(pc pd gst5@example.com null BOOKFREE false null null 2>&1); echo \"select count(*) from order_invoices o join orders x on x.id=o.order_id where x.amount_paise=0;\" | q" "0"
FYNOW=$(echo "select commerce_fy_start(now());" | q)
echo "insert into creator_invoice_counters values ('$A', $FYNOW - 1, 57);" | q >/dev/null
R=$(pc pd gst6@example.com null '' false null null | tail -1); G6=$(echo $R | cut -d'|' -f1)
fulfil $G6 pay_GSTNEXT002 10000 >/dev/null
expect_eq "counter is per financial year" "echo \"select sequence_number||'|'||fy_start from order_invoices where order_id='$G6';\" | q" "4|$FYNOW"
expect_eq "FY boundary is 1 April IST" "echo \"select commerce_fy_start('2027-03-31 18:29:59+00')||'|'||commerce_fy_start('2027-03-31 18:30:00+00');\" | q" "2026|2027"
expect_eq "invoice numbers unique and consecutive" "echo \"select count(*)||'|'||count(distinct invoice_number)||'|'||max(sequence_number) from order_invoices where creator_id='$A' and fy_start=$FYNOW;\" | q" "4|4|4"
GT=$(echo "select manage_token from orders where id='$G2';" | q)
expect_eq "buyer reads the invoice by token" "as_anon \"select invoice_number||'|'||supplier_gstin||'|'||total_paise from get_customer_invoice('$GT');\"" "FAN/$FY/000002|27AAPFU0939F1ZV|15000"
expect_eq "creator reads own invoices" "as_user $A \"select count(*) from order_invoices;\"" "4"
expect_eq "other creator reads none" "as_user $B \"select count(*) from order_invoices;\"" "0"
expect_eq "anon cannot read invoices" "as_anon \"select count(*) from order_invoices;\"" "ERROR:  permission denied for table order_invoices"
expect_eq "unregistered creator: no invoice" "as_user $A \"select (save_creator_tax_profile(false,null,null,null,null,null,null)).gst_registered;\" >/dev/null; R=\$(pc pd gst7@example.com null '' false null null | tail -1); fulfil \$(echo \$R | cut -d'|' -f1) pay_GSTNONE001 10000 >/dev/null; echo \"select count(*) from order_invoices;\" | q" "4"

echo "== erasure"
expect_eq "erase via token anonymises invoice, deletes question" "as_anon \"select erase_customer_data('$QT') >= 1;\" >/dev/null; as_anon \"select erase_customer_data('$GT') >= 1;\" >/dev/null; echo \"select (select count(*) from creator_questions where order_id='$Q1')||'|'||(select buyer_name||'/'||buyer_email from order_invoices where order_id='$G2');\" | q" "0|Erased customer/erased@invalid"
OT=$(echo "select manage_token from orders where id='$O1';" | q)
expect_eq "erasure anonymises redemption email" "as_anon \"select erase_customer_data('$OT') >= 1;\" >/dev/null; echo \"select customer_email from discount_redemptions where order_id='$O1';\" | q" "erased@invalid"

echo "== grants"
for f in "fulfill_checkout(gen_random_uuid(),'pay_ABCDEFGH',100)" "fulfill_free_checkout(gen_random_uuid())" "abandon_checkout(gen_random_uuid())" "commerce_issue_invoice(gen_random_uuid())" "commerce_fulfil_row(gen_random_uuid())"; do
  expect_fail "anon cannot call ${f%%(*}" "as_anon \"select $f;\""
  expect_fail "creator cannot call ${f%%(*}" "as_user $A \"select $f;\""
done

echo; echo "commerce: $ok passed, $bad failed"
