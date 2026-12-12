#!/bin/bash
# Apply Supabase stand-ins + every migration in filename order to database $1. Prints failures only.
set -o pipefail
DB=${1:?database name}
HERE=$(cd "$(dirname "$0")" && pwd)
M="$HERE/../migrations"
: "${PSQL:=docker exec -i fanatic-pgtest psql}"
q() { $PSQL -U postgres -d "$DB" -v ON_ERROR_STOP=1 -q "$@" 2>&1 | grep -vE "NOTICE|^$"; }
# Roles are cluster-wide: create them once, ignore "already exists".
grep "^create role" "$HERE/00_stubs.sql" | while read -r line; do $PSQL -U postgres -d "$DB" -q -c "$line" >/dev/null 2>&1 </dev/null; done
grep -v "^create role" "$HERE/00_stubs.sql" | q
for f in $(ls "$M"/*.sql | sort); do out=$(q -1 < "$f"); if [ -n "$out" ]; then echo "FAILED $(basename "$f"): $out"; exit 1; fi; echo "applied $(basename "$f")"; done
