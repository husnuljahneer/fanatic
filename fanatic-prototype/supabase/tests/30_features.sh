#!/bin/bash
A=aaaaaaaa-0000-0000-0000-000000000001
q() { $PSQL -U postgres -d ${DB:-postgres} -v ON_ERROR_STOP=1 -qtA 2>&1; }
as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
as_service() { printf "set role service_role;\n%s\n" "$1" | q; }
ok=0; bad=0
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-100)"; ok=$((ok+1)); else echo "FAIL  $1  -> $out"; bad=$((bad+1)); fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; ok=$((ok+1)); else echo "FAIL  $1  -> got '$out' want '$3'"; bad=$((bad+1)); fi; }

echo "insert into auth.users values ('$A');" | q >/dev/null
TOMORROW=$(echo "select ((now() at time zone 'UTC')::date + 1)::text;" | q)
BLOCKS="[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"A\",\"copy\":\"\",\"active\":true},
 {\"id\":\"book\",\"type\":\"booking\",\"title\":\"Chat\",\"active\":true,\"access\":\"free\",\"location\":\"Google Meet\",\"meetingUrl\":\"https://meet.example.com/a\",
  \"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":60,\"bufferMinutes\":30,\"minNoticeMinutes\":120,\"maxPerDay\":2,\"windowDays\":3,\"blockedDates\":[\"$TOMORROW\"],
  \"weekly\":[{\"day\":1,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":2,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":3,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":4,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":5,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":6,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":7,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"}]}},
 {\"id\":\"paidbook\",\"type\":\"booking\",\"title\":\"Paid chat\",\"active\":true,\"access\":\"paid\",\"price\":\"499\",
  \"availability\":{\"timezone\":\"UTC\",\"durationMinutes\":30,\"windowDays\":2,\"weekly\":[{\"day\":1,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":2,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":3,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":4,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":5,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":6,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"},{\"day\":7,\"enabled\":true,\"start\":\"00:00\",\"end\":\"23:30\"}]}},
 {\"id\":\"web\",\"type\":\"webinar\",\"title\":\"Live\",\"active\":true,\"access\":\"free\",\"capacity\":2,\"timezone\":\"UTC\",\"startsAt\":\"2030-01-01T10:00:00Z\",\"meetingUrl\":\"https://zoom.example.com/w\",\"replayUrl\":\"https://youtu.be/x\"},
 {\"id\":\"dl\",\"type\":\"download\",\"title\":\"Guide\",\"active\":true,\"access\":\"lead\",\"filePath\":\"$A/guide.pdf\",\"fileName\":\"guide.pdf\"}]"
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$A','alpha','Alpha','', '$(echo $BLOCKS | tr -d '\n')');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null

echo "== booking engine"
expect_eq "booking meeting link stored privately on publish" "echo \"select meeting_url from creator_webinar_details where block_id='book';\" | q" "https://meet.example.com/a"
expect_eq "meetingUrl not in published blocks" "echo \"select count(*) from creator_storefronts, jsonb_array_elements(published_blocks) b where b ? 'meetingUrl';\" | q" "0"
expect_eq "min notice: no slot within 2h" "as_anon \"select count(*) from get_available_appointment_slots('alpha','book',14) where slot_start < now() + interval '120 minutes';\"" "0"
expect_eq "blocked date skipped" "as_anon \"select count(*) from get_available_appointment_slots('alpha','book',14) where slot_date = '$TOMORROW';\"" "0"
expect_eq "window 3 days caps p_days=14" "as_anon \"select count(distinct slot_date) <= 3 from get_available_appointment_slots('alpha','book',14);\"" "t"
S1=$(as_anon "select slot_start from get_available_appointment_slots('alpha','book',14) where slot_date > '$TOMORROW' order by slot_start offset 4 limit 1;" | tail -1)
D1=$(as_anon "select slot_date from get_available_appointment_slots('alpha','book',14) where slot_start='$S1';" | tail -1)
R=$(as_anon "select appointment_id||'|'||manage_token||'|'||coalesce(meeting_url,'-')||'|'||coalesce(location,'-') from create_creator_appointment('alpha','book','$S1','Eve','eve@example.com','');" | tail -1)
TOKEN=$(echo "$R" | cut -d'|' -f2)
expect_eq "free booking returns meeting link + location" "echo '$R' | cut -d'|' -f3,4" "https://meet.example.com/a|Google Meet"
expect_eq "token is 64 hex" "echo -n '$TOKEN' | grep -cE '^[0-9a-f]{64}$'" "1"
expect_eq "buffer: adjacent slot (start+60m) blocked" "as_anon \"select count(*) from get_available_appointment_slots('alpha','book',14) where slot_start = '$S1'::timestamptz + interval '60 minutes';\"" "0"
expect_eq "buffer: slot +120m still open" "as_anon \"select count(*) from get_available_appointment_slots('alpha','book',14) where slot_start = '$S1'::timestamptz + interval '120 minutes';\"" "1"
S2=$(as_anon "select slot_start from get_available_appointment_slots('alpha','book',14) where slot_date='$D1' order by slot_start desc limit 1;" | tail -1)
as_anon "select 1 from create_creator_appointment('alpha','book','$S2','Bob','bob@example.com','');" >/dev/null
expect_eq "max 2 per day reached -> day closed" "as_anon \"select count(*) from get_available_appointment_slots('alpha','book',14) where slot_date='$D1';\"" "0"
expect_fail "free RPC rejects paid block" "as_anon \"select create_creator_appointment('alpha','paidbook',(select slot_start from get_available_appointment_slots('alpha','paidbook',2) limit 1),'X','x@example.com','');\""
expect_fail "anon cannot call reserve directly" "as_anon \"select reserve_creator_appointment('alpha','paidbook',now(),'X','x@example.com','',true);\""
P1=$(as_anon "select slot_start from get_available_appointment_slots('alpha','paidbook',2) order by slot_start offset 10 limit 1;" | tail -1)
echo "select (reserve_creator_appointment('alpha','paidbook','$P1','Pay','pay@example.com','',true)).status;" | q >/dev/null
expect_eq "paid hold blocks the slot" "as_anon \"select count(*) from get_available_appointment_slots('alpha','paidbook',2) where slot_start='$P1';\"" "0"
echo "update appointments set hold_expires_at = now() - interval '1 minute' where status='pending_payment';" | q >/dev/null
expect_eq "expired hold frees the slot" "as_anon \"select count(*) from get_available_appointment_slots('alpha','paidbook',2) where slot_start='$P1';\"" "1"

echo "== customer self-service"
expect_eq "get record by token" "as_anon \"select record_type||'|'||status||'|'||can_cancel||'|'||coalesce(meeting_url,'-') from get_customer_record('$TOKEN');\"" "appointment|confirmed|true|https://meet.example.com/a"
expect_eq "bad token -> no rows" "as_anon \"select count(*) from get_customer_record('nope');\"" "0"
as_anon "select cancel_customer_appointment('$TOKEN');" >/dev/null
expect_eq "customer cancel stamps metadata" "echo \"select status||'|'||cancelled_by||'|'||(cancelled_at is not null) from appointments where manage_token='$TOKEN';\" | q" "cancelled|customer|true"
expect_fail "cannot cancel twice" "as_anon \"select cancel_customer_appointment('$TOKEN');\""
expect_eq "cancelled -> meeting link hidden" "as_anon \"select coalesce(meeting_url,'hidden') from get_customer_record('$TOKEN');\"" "hidden"
LT=$(as_service "select manage_token from capture_creator_lead('alpha','dl','Eve','eve@example.com',true,'ig');" | tail -1)
expect_eq "lead token returned" "echo -n '$LT' | grep -cE '^[0-9a-f]{64}$'" "1"
expect_eq "lead record has consent" "as_anon \"select record_type||'|'||title||'|'||marketing_consent from get_customer_record('$LT');\"" "download|Guide|true"
WT=$(as_anon "select manage_token from register_creator_webinar('alpha','web','Eve','eve@example.com',true,null);" | tail -1)
expect_eq "webinar record: replay + link" "as_anon \"select record_type||'|'||status||'|'||replay_url||'|'||meeting_url from get_customer_record('$WT');\"" "webinar|registered|https://youtu.be/x|https://zoom.example.com/w"
as_anon "select withdraw_customer_consent('$LT');" >/dev/null
expect_eq "withdraw applies to all of Eve's records" "echo \"select bool_or(marketing_consent) from (select marketing_consent from creator_leads where customer_email='eve@example.com' union all select marketing_consent from creator_webinar_registrations where customer_email='eve@example.com') x;\" | q" "f"
expect_eq "re-signup does not silently flip consent back... (opt-in again allowed)" "as_service \"select 1 from capture_creator_lead('alpha','dl','Eve','eve@example.com',false,null);\" >/dev/null; echo \"select marketing_consent from creator_leads where customer_email='eve@example.com';\" | q" "f"

echo "== contacts"
expect_eq "unified contact for Eve" "as_user $A \"select array_to_string(sources,',')||'|'||booking_count||'|'||download_count||'|'||webinar_count from get_creator_contacts() where email='eve@example.com';\"" "booking,download,webinar|1|1|1"
as_user $A "insert into creator_contact_profiles (creator_id,email,tags,note) values ('$A','bob@example.com','{vip}','Prefers mornings');" >/dev/null
expect_eq "tags + note joined" "as_user $A \"select tags[1]||'|'||note from get_creator_contacts() where email='bob@example.com';\"" "vip|Prefers mornings"
expect_eq "customer erase via token" "as_anon \"select erase_customer_data('$WT');\"" "3"
expect_eq "Eve fully erased" "as_user $A \"select count(*) from get_creator_contacts() where email='eve@example.com';\"" "0"
expect_eq "creator deletes Bob (1 booking row; profile removed too)" "as_user $A \"select delete_creator_contact('bob@example.com');\"" "1"
expect_eq "Bob's profile gone" "echo \"select count(*) from creator_contact_profiles where email='bob@example.com';\" | q" "0"
expect_fail "anon cannot list contacts" "as_anon \"select * from get_creator_contacts();\""

echo "== webinars"
expect_fail "free RPC rejects paid webinar" "as_user $A \"update creator_storefronts set blocks = jsonb_set(blocks, '{3,access}', '\\\"paid\\\"') where id='$A'; select 1 from publish_creator_storefront();\" >/dev/null; as_anon \"select register_creator_webinar('alpha','web','Z','z@example.com',false,null);\""
as_user $A "update creator_storefronts set blocks = jsonb_set(blocks, '{3,access}', '\"free\"') where id='$A'; select 1 from publish_creator_storefront();" >/dev/null
as_anon "select 1 from register_creator_webinar('alpha','web','Zed','zed@example.com',false,null);" >/dev/null
as_user $A "update creator_storefronts set blocks = jsonb_set(blocks, '{3,startsAt}', '\"2031-06-01T09:00:00Z\"') where id='$A'; select 1 from publish_creator_storefront();" >/dev/null
expect_eq "reschedule syncs registrations on publish" "echo \"select starts_at = '2031-06-01T09:00:00Z' from creator_webinar_registrations where customer_email='zed@example.com';\" | q" "t"

echo "== timezone, unpublish, landing pages"
expect_fail "invalid timezone rejected" "as_user $A \"update creator_storefronts set timezone='Mars/Base' where id='$A';\""
as_user $A "update creator_storefronts set timezone='Pacific/Kiritimati' where id='$A';" >/dev/null
as_anon "select record_creator_storefront_event('alpha','page_view',null,null);" >/dev/null
expect_eq "event_date uses creator tz" "echo \"select event_date = (now() at time zone 'Pacific/Kiritimati')::date from creator_storefront_analytics where creator_id='$A' and event_type='page_view';\" | q" "t"
as_user $A "select 1 from unpublish_creator_storefront();" >/dev/null
expect_eq "unpublished -> public RPC empty" "as_anon \"select count(*) from get_published_storefront('alpha');\"" "0"
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $A "insert into creator_landing_pages (creator_id,slug,title,published,published_at) values ('$A','spring-guide','Spring',true,'2000-01-01');" >/dev/null
expect_eq "published_at set by server, not client" "echo \"select published_at > now() - interval '1 minute' from creator_landing_pages where slug='spring-guide';\" | q" "t"
expect_fail "slug frozen after publish" "as_user $A \"update creator_landing_pages set slug='summer-guide' where slug='spring-guide';\""
as_user $A "update creator_landing_pages set published=false, title='Spring 2' where slug='spring-guide';" >/dev/null
expect_eq "unpublish keeps first published_at" "echo \"select published_at is not null from creator_landing_pages where slug='spring-guide';\" | q" "t"
echo "RESULT: $ok passed, $bad failed"
