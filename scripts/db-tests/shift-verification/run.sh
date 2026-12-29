#!/bin/bash
# Private, socket-only test cluster. No Supabase credentials or external database.
set -euo pipefail
cd "$(dirname "$0")/../../.."
PGHOST=$(mktemp -d /tmp/shift-tests.XXXXXXXX)
export PGHOST
export PGPORT=55468 PGDATABASE=postgres PGUSER=$(whoami)
trap 'pg_ctl -D "$PGHOST/db" -m immediate stop >/dev/null; rm -rf "$PGHOST"' EXIT
initdb -D "$PGHOST/db" -A trust --locale=C -E UTF8 >/dev/null
pg_ctl -D "$PGHOST/db" -o "-k $PGHOST -h '' -p $PGPORT" -l "$PGHOST/log" start
{
  cat scripts/db-tests/shift-verification/schema.sql
  sed '/CREATE OR REPLACE VIEW/,$d' supabase/migrations/20260825120000_roster_rotation_violations.sql
  sed "s/now() at time zone 'Asia\/Kolkata'/current_setting('test.clock')::timestamp/" supabase/migrations/20261228193000_shift_verification.sql
  cat scripts/db-tests/shift-verification/scenarios.sql
} | psql -X -v ON_ERROR_STOP=1
