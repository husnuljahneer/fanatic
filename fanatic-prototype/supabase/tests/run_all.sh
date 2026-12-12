#!/bin/bash
# SQL regression suites. Each runs against a fresh database with all migrations applied.
#   Local:  docker run -d --rm --name fanatic-pgtest -e POSTGRES_PASSWORD=test postgres:17 && bash supabase/tests/run_all.sh
#   CI:     PSQL="psql -h localhost" PGPASSWORD=... bash supabase/tests/run_all.sh
cd "$(dirname "$0")" || exit 1
export PSQL="${PSQL:-docker exec -i fanatic-pgtest psql}"
status=0
fresh() { $PSQL -U postgres -q -c "drop database if exists $1" >/dev/null 2>&1; $PSQL -U postgres -q -c "create database $1" >/dev/null || exit 1; bash apply_all.sh "$1" | grep -v '^applied' && status=1; }
check() { echo "$1"; if grep -q '^FAIL' <<<"$2" || ! grep -qE '(0 failed|^PASS)' <<<"$2"; then grep -E '^FAIL|FAILED' <<<"$2"; status=1; fi; }
fresh hardening; $PSQL -U postgres -d hardening -q < 10_seed.sql >/dev/null 2>&1
out=$(DB=hardening bash 20_checks.sh); check "hardening: $(grep -c '^PASS' <<<"$out") passed, $(grep -c '^FAIL' <<<"$out") failed" "$out"
fresh features
out=$(DB=features bash 30_features.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(bash 40_payments.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(bash 50_email.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(bash 60_commerce.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(bash 70_platform.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(FULL=1 bash 80_integrations.sh); check "$(tail -1 <<<"$out")" "$out"
out=$(bash 90_memberships.sh); check "$(tail -1 <<<"$out")" "$out"
exit $status
