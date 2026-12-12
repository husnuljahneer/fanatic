#!/bin/bash
# Each check runs in its own psql session. expect_ok / expect_fail print PASS/FAIL.
A=aaaaaaaa-0000-0000-0000-000000000001
B=bbbbbbbb-0000-0000-0000-000000000002
q() { $PSQL -U postgres -d ${DB:-postgres} -v ON_ERROR_STOP=1 -qtA 2>&1; }
as_user() { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n%s\n" "$1" "$2" | q; }
as_anon() { printf "set role anon;\n%s\n" "$1" | q; }
expect_fail() { out=$(eval "$2"); if echo "$out" | grep -q ERROR; then echo "PASS  $1  -> $(echo "$out" | grep ERROR | head -1 | cut -c1-110)"; else echo "FAIL  $1  -> $out"; fi; }
expect_eq() { out=$(eval "$2" | grep -v '^$' | tail -1); if [ "$out" = "$3" ]; then echo "PASS  $1  -> $out"; else echo "FAIL  $1  -> got '$out' want '$3'"; fi; }

echo "== bug 1: published_* / handle no longer client-writable"
expect_fail "B sets published_handle=alpha"  "as_user $B \"update creator_storefronts set published_handle='alpha', published=true where id='$B';\""
expect_fail "B sets published_blocks"         "as_user $B \"update creator_storefronts set published_blocks='[]' where id='$B';\""
expect_fail "B updates handle directly"       "as_user $B \"update creator_storefronts set handle='alpha2' where id='$B';\""
expect_fail "B inserts row w/ published cols" "as_user $B \"insert into creator_storefronts (id,handle,display_name,published,published_handle) values ('$B','x-y-z','X',true,'alpha');\""
expect_fail "unique published_handle (superuser bypass)" "echo \"update creator_storefronts set published=true, published_handle='alpha' where id='$B';\" | q"
expect_eq   "B saves draft blocks" "as_user $B \"update creator_storefronts set blocks='[{\\\"id\\\":\\\"profile\\\",\\\"type\\\":\\\"hero\\\",\\\"title\\\":\\\"Beta\\\",\\\"copy\\\":\\\"\\\",\\\"active\\\":true},{\\\"id\\\":\\\"web1\\\",\\\"type\\\":\\\"webinar\\\",\\\"title\\\":\\\"W\\\",\\\"active\\\":true,\\\"meetingUrl\\\":\\\"https://meet.example.com/abc\\\"}]' where id='$B' returning 'ok';\"" "ok"

echo "== bug 8: meeting link only goes live on publish"
expect_eq   "no webinar details after draft save" "echo \"select count(*) from creator_webinar_details where creator_id='$B';\" | q" "0"
expect_fail "B writes webinar details directly" "as_user $B \"insert into creator_webinar_details (creator_id,block_id,meeting_url) values ('$B','web1','https://evil.example');\""
expect_eq   "B publishes via RPC -> published_handle" "as_user $B \"select published_handle from publish_creator_storefront();\"" "beta"
expect_eq   "meetingUrl stripped from published blocks" "echo \"select count(*) from creator_storefronts, jsonb_array_elements(published_blocks) b where id='$B' and b ? 'meetingUrl';\" | q" "0"
expect_eq   "webinar details synced on publish" "echo \"select meeting_url from creator_webinar_details where creator_id='$B';\" | q" "https://meet.example.com/abc"
expect_eq   "block order preserved" "echo \"select string_agg(b->>'id', ',' order by o) from creator_storefronts, jsonb_array_elements(published_blocks) with ordinality t(b,o) where id='$B';\" | q" "profile,web1"
as_user $B "update creator_storefronts set blocks = blocks - 1 where id='$B';" >/dev/null
expect_eq   "removed webinar: details kept until publish" "echo \"select count(*) from creator_webinar_details where creator_id='$B';\" | q" "1"
as_user $B "select 1 from publish_creator_storefront();" >/dev/null
expect_eq   "removed webinar: details deleted on publish" "echo \"select count(*) from creator_webinar_details where creator_id='$B';\" | q" "0"
expect_fail "publish rejects webinar w/o link" "as_user $B \"update creator_storefronts set blocks = blocks || '[{\\\"id\\\":\\\"w2\\\",\\\"type\\\":\\\"webinar\\\",\\\"active\\\":true,\\\"meetingUrl\\\":\\\"javascript:alert(1)\\\"}]' where id='$B'; select publish_creator_storefront();\""
expect_fail "anon cannot publish" "as_anon \"select publish_creator_storefront();\""

echo "== bug 2: settings change publishes only name/handle/bio"
as_user $B "update creator_storefronts set blocks='[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"Beta\",\"copy\":\"\",\"active\":true},{\"id\":\"draft-only\",\"type\":\"link\",\"active\":true}]' where id='$B';" >/dev/null
expect_fail "B takes alpha's handle via settings" "as_user $B \"select update_creator_profile_details('alpha','Beta','');\""
expect_eq   "B renames to beta-two" "as_user $B \"select published_handle||'|'||handle from update_creator_profile_details('beta-two','Beta Two','New bio');\"" "beta-two|beta-two"
expect_eq   "draft-only block NOT published" "echo \"select count(*) from creator_storefronts, jsonb_array_elements(published_blocks) b where id='$B' and b->>'id'='draft-only';\" | q" "0"
expect_eq   "published hero patched" "echo \"select b->>'title'||'|'||(b->>'copy') from creator_storefronts, jsonb_array_elements(published_blocks) b where id='$B' and b->>'type'='hero';\" | q" "Beta Two|New bio"
expect_eq   "old handle kept as alias" "echo \"select creator_id from creator_storefront_handle_aliases where handle='beta';\" | q" "$B"
expect_eq   "alias still resolves publicly" "as_anon \"select handle from get_published_storefront('beta');\"" "beta-two"

echo "== bug 4: handle availability"
expect_eq "alpha taken"        "as_anon \"select is_creator_handle_available('alpha');\"" "f"
expect_eq "beta (alias) taken" "as_anon \"select is_creator_handle_available('beta');\"" "f"
expect_eq "gamma free"         "as_anon \"select is_creator_handle_available('gamma');\"" "t"
expect_eq "invalid 'ab'"       "as_anon \"select is_creator_handle_available('ab');\"" "f"
expect_eq "own alias free for owner" "as_user $B \"select is_creator_handle_available('beta');\"" "t"

echo "== bug 7: appointments cancel-only"
SLOT=$(as_anon "select slot_start from get_available_appointment_slots('alpha','book1',14) limit 1;" | tail -1)
APPT=$(as_anon "select appointment_id from create_creator_appointment('alpha','book1','$SLOT','Eve','eve@example.com','');" | tail -1)
expect_fail "A edits customer_name" "as_user $A \"update appointments set customer_name='x' where id='$APPT';\""
expect_eq   "A cancels"             "as_user $A \"update appointments set status='cancelled' where id='$APPT' and status='confirmed' returning status;\"" "cancelled"
expect_fail "A re-confirms cancelled" "as_user $A \"update appointments set status='confirmed' where id='$APPT' returning 1;\" | grep -q . && echo ok || echo 'ERROR: 0 rows (blocked by RLS)'"

echo "== bug 6: booking cap per email + analytics source cap"
for i in 1 2 3; do S=$(as_anon "select slot_start from get_available_appointment_slots('alpha','book1',14) offset $i limit 1;" | tail -1); as_anon "select create_creator_appointment('alpha','book1','$S','Mallory','mal@example.com','');" >/dev/null; done
S=$(as_anon "select slot_start from get_available_appointment_slots('alpha','book1',14) offset 9 limit 1;" | tail -1)
expect_fail "4th upcoming booking same email" "as_anon \"select create_creator_appointment('alpha','book1','$S','Mallory','MAL@example.com','');\""
expect_eq   "3 bookings stored" "echo \"select count(*) from appointments where customer_email='mal@example.com' and status='confirmed';\" | q" "3"
as_anon "select record_creator_storefront_event('alpha','page_view',null,'src'||g) from generate_series(1,70) g;" >/dev/null
expect_eq "distinct sources capped (50 + other)" "echo \"select count(distinct source) from creator_storefront_analytics where creator_id='$A';\" | q" "51"
expect_eq "all 70 views counted"                 "echo \"select sum(event_count) from creator_storefront_analytics where creator_id='$A' and event_type='page_view';\" | q" "70"
as_anon "select record_creator_storefront_event('alpha','page_view',null,'src1');" >/dev/null
expect_eq "existing source still increments" "echo \"select event_count from creator_storefront_analytics where creator_id='$A' and source='src1';\" | q" "2"
