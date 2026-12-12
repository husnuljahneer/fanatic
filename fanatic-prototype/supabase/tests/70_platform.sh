#!/bin/bash
# Platform migration checks (custom domains, tracking pixels, media kit) on a fresh database.
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
export PSQL
DB=platformtest
A=cccccccc-0000-0000-0000-000000000001
B=cccccccc-0000-0000-0000-000000000002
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
BLOCKS='[{"id":"profile","type":"hero","title":"Alpha","copy":"","active":true},{"id":"call","type":"booking","title":"Brand call","active":true,"access":"free","availability":{"timezone":"UTC","durationMinutes":30}},{"id":"site","type":"link","title":"Site","url":"https://example.com","active":true}]'
as_user $A "insert into creator_storefronts (id,handle,display_name,bio,blocks,design) values ('$A','alpha','Alpha','Food creator','$BLOCKS','{\"accent\":\"#2f7d18\",\"avatarUrl\":\"https://cdn.example.com/a.png\"}');" >/dev/null
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $B "insert into creator_storefronts (id,handle,display_name,bio,blocks) values ('$B','beta','Beta','','[{\"id\":\"profile\",\"type\":\"hero\",\"title\":\"Beta\",\"copy\":\"\",\"active\":true}]');" >/dev/null
as_user $B "select 1 from publish_creator_storefront();" >/dev/null
# The 5-second "changed too recently" guard is covered once below; elsewhere, age the row first.
# (session_replication_role=replica skips the updated_at trigger for this one statement.)
age() { printf "set session_replication_role = replica;\nupdate creator_custom_domains set updated_at = now() - interval '1 minute', last_checked_at = null where creator_id='%s';\n" "$1" | q >/dev/null; }
# Runs SQL from stdin as creator $1 (for JSON payloads that are awkward to quote inline).
sql_user() { { printf "set role authenticated; select set_config('request.jwt.claim.sub','%s',false) \\\\g /dev/null\n" "$1"; cat; } | q; }
# Saves kit JSON $2 as creator $1's draft, then publishes it.
publish_kit() { printf "update creator_media_kits set kit = \$kit\$%s\$kit\$;\nselect published from publish_creator_media_kit();\n" "$2" | sql_user "$1"; }

echo "== custom domains: validation"
for bad_domain in "https://links.alpha.in" "links.alpha.in/path" "fanatic.page" "shop.fanatic.page" "x.supabase.co" "192.168.0.1" "localhost" "intranet" "printer.local" "ab--cd.in" "-x.alpha.in" "a..b.in" "links.alpha.in:8443" "$(printf 'a%.0s' {1..64}).in"; do
  expect_fail "rejects '$bad_domain'" "as_user $A \"select set_creator_custom_domain('$bad_domain');\""
done
expect_fail "anon cannot set a domain" "as_anon \"select set_creator_custom_domain('links.alpha.in');\""
expect_eq "normalises case and trailing dot" "as_user $A \"select domain from set_creator_custom_domain(' Links.Alpha.IN. ');\"" "links.alpha.in"
expect_eq "token format" "as_user $A \"select verification_token ~ '^fanatic-verify-[0-9a-f]{32}$' from creator_custom_domains;\"" "t"
expect_eq "same domain again keeps the token" "as_user $A \"select (select verification_token from set_creator_custom_domain('links.alpha.in')) = (select verification_token from creator_custom_domains);\"" "t"
expect_fail "changing the domain within 5 s is refused" "as_user $A \"select set_creator_custom_domain('www.alpha.in');\""
expect_eq "punycode (IDN) domain accepted" "as_user $B \"select domain from set_creator_custom_domain('xn--80ak6aa92e.com');\"" "xn--80ak6aa92e.com"

echo "== custom domains: access control"
expect_eq "anon cannot read domains" "as_anon \"select count(*) from creator_custom_domains;\"" "ERROR:  permission denied for table creator_custom_domains"
expect_eq "other creator sees only own row" "as_user $B \"select string_agg(domain, ',') from creator_custom_domains;\"" "xn--80ak6aa92e.com"
expect_fail "creator cannot insert directly" "as_user $A \"insert into creator_custom_domains (creator_id,domain,verification_token) values ('$A','x.alpha.in','fanatic-verify-00000000000000000000000000000000');\""
expect_fail "creator cannot self-verify" "as_user $A \"update creator_custom_domains set verified_at = now();\""
expect_fail "creator cannot claim a DNS check" "as_user $A \"select * from claim_custom_domain_check('$A');\""
expect_fail "creator cannot record a DNS check" "as_user $A \"select record_custom_domain_check('$A','links.alpha.in',true,null);\""
expect_fail "anon cannot call the validator" "as_anon \"select is_valid_custom_domain('links.alpha.in');\""
expect_fail "anon cannot read reserved domains" "as_anon \"select count(*) from platform_reserved_domains;\""

echo "== custom domains: verification and resolution"
expect_eq "unverified domain doesn't resolve" "as_anon \"select count(*) from resolve_custom_domain('links.alpha.in');\"" "0"
age $A
expect_eq "service claims a check" "as_service \"select domain from claim_custom_domain_check('$A');\"" "links.alpha.in"
expect_fail "second check within 10 s refused" "as_service \"select domain from claim_custom_domain_check('$A');\""
expect_eq "failed check stores the error, stays unverified" "as_service \"select coalesce(verified_at::text,'null')||'|'||last_error from record_custom_domain_check('$A','links.alpha.in',false,'TXT record not found');\"" "null|TXT record not found"
expect_eq "successful check verifies" "as_service \"select verified_at is not null and last_error is null from record_custom_domain_check('$A','links.alpha.in',true,null);\"" "t"
expect_eq "verified domain resolves to the handle (anon)" "as_anon \"select handle from resolve_custom_domain('links.alpha.in');\"" "alpha"
expect_eq "resolution ignores case and trailing dot" "as_anon \"select handle from resolve_custom_domain('LINKS.alpha.in.');\"" "alpha"
expect_eq "unknown host resolves to nothing" "as_anon \"select count(*) from resolve_custom_domain('nope.alpha.in');\"" "0"
expect_eq "garbage host resolves to nothing" "as_anon \"select count(*) from resolve_custom_domain('<script>');\"" "0"
expect_eq "failed re-check keeps a verified domain live" "as_service \"select verified_at is not null from record_custom_domain_check('$A','links.alpha.in',false,'dns timeout');\"" "t"
expect_eq "stale check for another domain is ignored" "as_service \"select coalesce(domain,'null') from record_custom_domain_check('$A','old.alpha.in',true,null);\"" "null"
expect_fail "unique: a second verified row for the domain" "echo \"insert into creator_custom_domains (creator_id,domain,verification_token,verified_at) values ('$B','links.alpha.in','fanatic-verify-00000000000000000000000000000000',now()) on conflict (creator_id) do update set domain=excluded.domain, verified_at=excluded.verified_at;\" | q"
age $B
expect_fail "B can't take A's verified domain" "as_user $B \"select set_creator_custom_domain('links.alpha.in');\""
echo "update creator_custom_domains set verified_at = null where creator_id='$A';" | q >/dev/null
age $B
expect_eq "B may claim the domain while it is unverified" "as_user $B \"select domain from set_creator_custom_domain('links.alpha.in');\"" "links.alpha.in"
echo "update creator_custom_domains set verified_at = now() where creator_id='$A';" | q >/dev/null
expect_eq "B proving DNS control moves the domain to B" "as_service \"select verified_at is not null from record_custom_domain_check('$B','links.alpha.in',true,null);\"" "t"
expect_eq "A lost verification" "echo \"select coalesce(verified_at::text,'null')||'|'||last_error from creator_custom_domains where creator_id='$A';\" | q" "null|Verified by another Fanatic account."
expect_eq "domain now resolves to B" "as_anon \"select handle from resolve_custom_domain('links.alpha.in');\"" "beta"
as_user $B "select 1 from unpublish_creator_storefront();" >/dev/null
expect_eq "unpublished page: domain doesn't resolve" "as_anon \"select count(*) from resolve_custom_domain('links.alpha.in');\"" "0"
as_user $B "select remove_creator_custom_domain();" >/dev/null
expect_eq "remove deletes the row" "echo \"select count(*) from creator_custom_domains where creator_id='$B';\" | q" "0"
as_user $B "select 1 from publish_creator_storefront();" >/dev/null

echo "== tracking pixels"
expect_eq "creator saves valid IDs" "as_user $A \"insert into creator_tracking_pixels (creator_id, meta_pixel_id, ga4_measurement_id) values ('$A','123456789012345','G-ABC123DEF4') returning 'ok';\"" "ok"
for bad_meta in "abc" "12345678901234" "12345678901234567" "1234567890123x5" "123456789012345 "; do
  expect_fail "rejects Meta pixel '$bad_meta'" "as_user $A \"update creator_tracking_pixels set meta_pixel_id='$bad_meta';\""
done
for bad_ga in "UA-12345-1" "g-abc123def4" "G-abc123" "G-12" "G-ABC123DEF4<" "GTM-ABC1234"; do
  expect_fail "rejects GA4 '$bad_ga'" "as_user $A \"update creator_tracking_pixels set ga4_measurement_id='$bad_ga';\""
done
expect_eq "16-digit Meta pixel accepted" "as_user $A \"update creator_tracking_pixels set meta_pixel_id='1234567890123456' returning meta_pixel_id;\"" "1234567890123456"
expect_eq "anon cannot read the table" "as_anon \"select count(*) from creator_tracking_pixels;\"" "ERROR:  permission denied for table creator_tracking_pixels"
expect_eq "other creator sees nothing" "as_user $B \"select count(*) from creator_tracking_pixels;\"" "0"
expect_eq "other creator updates nothing" "as_user $B \"with u as (update creator_tracking_pixels set meta_pixel_id=null returning 1) select count(*) from u;\"" "0"
expect_fail "creator cannot add a row for someone else" "as_user $B \"insert into creator_tracking_pixels (creator_id, meta_pixel_id) values ('$A','123456789012345');\""
expect_fail "creator cannot change creator_id" "as_user $A \"update creator_tracking_pixels set creator_id='$B';\""
expect_eq "public lookup by handle" "as_anon \"select meta_pixel_id||'|'||ga4_measurement_id from get_published_tracking_pixels('alpha');\"" "1234567890123456|G-ABC123DEF4"
expect_eq "public lookup for a page without pixels" "as_anon \"select count(*) from get_published_tracking_pixels('beta');\"" "0"
as_user $A "select 1 from unpublish_creator_storefront();" >/dev/null
expect_eq "unpublished page exposes no pixels" "as_anon \"select count(*) from get_published_tracking_pixels('alpha');\"" "0"
as_user $A "select 1 from publish_creator_storefront();" >/dev/null
as_user $A "delete from creator_tracking_pixels;" >/dev/null
expect_eq "creator can remove pixels" "as_anon \"select count(*) from get_published_tracking_pixels('alpha');\"" "0"

echo "== media kit"
KIT='{"headline":"  Home cooking for busy people  ","niche":"Food","audience":"25-34, metro India","asOf":"2026-12-01","showStats":true,"evil":"<script>","platforms":[{"platform":"youtube","followers":"120000","url":"https://youtube.com/@alpha"},{"platform":"instagram","followers":45000},{"platform":"myspace","followers":5},{"platform":"x","followers":""}],"collaborations":[{"name":"Spice Co","url":"https://spice.example.com"},{"name":"  "}],"packages":[{"name":"Reel","description":"One 60s reel","priceInr":"25000"},{"name":"Story set","priceInr":""}],"contact":{"type":"email","email":"Brands@Alpha.example"}}'
expect_fail "anon cannot read kits" "as_anon \"select count(*) from creator_media_kits;\""
expect_fail "anon cannot publish" "as_anon \"select publish_creator_media_kit();\""
expect_fail "publish before saving is refused" "as_user $A \"select publish_creator_media_kit();\""
expect_eq "creator saves a draft" "as_user $A \"insert into creator_media_kits (creator_id, kit) values ('$A', '{}') returning 'ok';\"" "ok"
expect_fail "creator cannot publish by writing columns" "as_user $A \"update creator_media_kits set published = true, published_kit = kit;\""
expect_fail "creator cannot write another creator's kit" "as_user $B \"insert into creator_media_kits (creator_id, kit) values ('$A', '{}');\""
expect_eq "other creator can't read A's kit" "as_user $B \"select count(*) from creator_media_kits;\"" "0"
expect_eq "draft isn't public" "as_anon \"select count(*) from get_published_media_kit('alpha');\"" "0"
expect_eq "unpublished kit: no stats" "as_anon \"select count(*) from get_media_kit_stats('alpha');\"" "0"
expect_fail "oversized draft refused" "as_user $A \"update creator_media_kits set kit = jsonb_build_object('headline', repeat('x', 70000));\""
BAD_KITS=(
  '{"headline":""}'
  '{"headline":"H","platforms":[{"platform":"instagram","followers":"-5"}]}'
  '{"headline":"H","platforms":[{"platform":"instagram","followers":"12.5"}]}'
  '{"headline":"H","platforms":[{"platform":"instagram","followers":"1","url":"javascript:alert(1)"}]}'
  '{"headline":"H","collaborations":[{"name":"X","url":"http://insecure.example.com"}]}'
  '{"headline":"H","collaborations":[{"name":"X","url":"https://evil.example.com/\"><script>"}]}'
  '{"headline":"H","packages":[{"name":"X","priceInr":"abc"}]}'
  '{"headline":"H","packages":[{"name":"X","priceInr":"100000001"}]}'
  '{"headline":"H","contact":{"type":"email","email":"not-an-email"}}'
  '{"headline":"H","contact":{"type":"booking","blockId":"site"}}'
  '{"headline":"H","contact":{"type":"booking","blockId":"draft-only"}}'
  '{"headline":"H","asOf":"2999-01-01"}'
  '{"headline":"H","asOf":"2026-02-30"}'
)
for i in "${!BAD_KITS[@]}"; do
  expect_fail "publish rejects $(echo "${BAD_KITS[$i]}" | cut -c14-80)" "publish_kit $A \"\${BAD_KITS[$i]}\""
done
expect_eq "publish succeeds" "publish_kit $A \"\$KIT\"" "t"
expect_eq "public copy is sanitised (trimmed, unknown keys dropped)" "as_anon \"select (kit->>'headline')||'|'||(kit ? 'evil')::text||'|'||(kit->'contact'->>'email') from get_published_media_kit('alpha');\"" "Home cooking for busy people|false|brands@alpha.example"
expect_eq "platforms: known only, fixed order, numeric counts" "as_anon \"select string_agg((p->>'platform')||':'||(p->>'followers'), ',') from get_published_media_kit('alpha'), jsonb_array_elements(kit->'platforms') p;\"" "instagram:45000,youtube:120000"
expect_eq "blank collaborations and prices dropped" "as_anon \"select jsonb_array_length(kit->'collaborations')||'|'||coalesce(kit->'packages'->1->>'priceInr','null')||'|'||(kit->'packages'->0->>'priceInr') from get_published_media_kit('alpha');\"" "1|null|25000"
expect_eq "profile fields come from the published page" "as_anon \"select handle||'|'||display_name||'|'||avatar_url||'|'||accent from get_published_media_kit('alpha');\"" "alpha|Alpha|https://cdn.example.com/a.png|#2f7d18"
expect_eq "booking contact accepted for a published booking" "publish_kit $A \"\$(echo \"\$KIT\" | sed 's/\"contact\":{[^}]*}/\"contact\":{\"type\":\"booking\",\"blockId\":\"call\"}/')\" >/dev/null; as_anon \"select kit->'contact'->>'type'||':'||(kit->'contact'->>'blockId') from get_published_media_kit('alpha');\"" "booking:call"
as_user $A "update creator_media_kits set kit = jsonb_set(kit, '{headline}', '\"Draft change\"');" >/dev/null
expect_eq "draft edits don't change the public kit" "as_anon \"select kit->>'headline' from get_published_media_kit('alpha');\"" "Home cooking for busy people"
expect_eq "old handle (alias) still finds the kit" "echo \"insert into creator_storefront_handle_aliases (handle, creator_id) values ('alpha-old', '$A');\" | q >/dev/null; as_anon \"select handle from get_published_media_kit('alpha-old');\"" "alpha"

echo "== media kit stats"
# replica role skips the trigger that stamps every event with today's date, so we can backdate rows.
printf "set session_replication_role = replica;\n%s\n" "insert into creator_storefront_analytics (creator_id, event_type, block_id, event_date, event_count, source) values
  ('$A','page_view','',current_date,10,''), ('$A','page_view','',current_date - 3,5,'instagram'),
  ('$A','landing_page_view','launch',current_date,2,''), ('$A','content_click','site',current_date,4,''),
  ('$A','social_click','s1',current_date - 1,1,''), ('$A','page_view','',current_date - 40,1000,''),
  ('$A','lead_submit','dl',current_date,7,''), ('$B','page_view','',current_date,999,'');" | q >/dev/null
expect_eq "30-day totals only (views|clicks|days)" "as_anon \"select page_views||'|'||clicks||'|'||period_days from get_media_kit_stats('alpha');\"" "17|5|30"
expect_eq "stats return one aggregated row, no breakdown" "as_anon \"select count(*) from get_media_kit_stats('alpha');\"" "1"
as_user $B "insert into creator_media_kits (creator_id, kit) values ('$B', '{}');" >/dev/null
publish_kit $B '{"headline":"B","showStats":true}' >/dev/null
echo "delete from creator_storefront_analytics where creator_id='$B';" | q >/dev/null
expect_eq "zero traffic gives zeros, not nothing" "as_anon \"select page_views||'|'||clicks from get_media_kit_stats('beta');\"" "0|0"
as_user $A "update creator_media_kits set kit = jsonb_set(kit, '{showStats}', 'false'); select 1 from publish_creator_media_kit();" >/dev/null
expect_eq "stats hidden when the creator turns them off" "as_anon \"select count(*) from get_media_kit_stats('alpha');\"" "0"
expect_fail "anon cannot read raw analytics" "as_anon \"select count(*) from creator_storefront_analytics;\""

echo "== media kit unpublish"
expect_eq "unpublish" "as_user $A \"select published from unpublish_creator_media_kit();\"" "f"
expect_eq "unpublished kit is hidden" "as_anon \"select count(*) from get_published_media_kit('alpha');\"" "0"
as_user $A "select 1 from publish_creator_media_kit();" >/dev/null
as_user $A "select 1 from unpublish_creator_storefront();" >/dev/null
expect_eq "kit hidden when the page is unpublished" "as_anon \"select count(*) from get_published_media_kit('alpha');\"" "0"
expect_fail "can't publish a kit while the page is unpublished" "as_user $A \"select publish_creator_media_kit();\""

echo "== account deletion"
echo "delete from auth.users where id='$A';" | q >/dev/null
expect_eq "creator rows removed" "echo \"select (select count(*) from creator_media_kits where creator_id='$A') + (select count(*) from creator_custom_domains where creator_id='$A') + (select count(*) from creator_tracking_pixels where creator_id='$A');\" | q" "0"

echo; echo "platform: $ok passed, $bad failed"
