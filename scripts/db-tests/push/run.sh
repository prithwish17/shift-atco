#!/usr/bin/env bash
# Notification database tests on a throwaway PostgreSQL cluster.
#   scripts/db-tests/push/run.sh
# Needs initdb, pg_ctl and psql on PATH (or PGBIN). Never touches a real database.
set -euo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
PGBIN="${PGBIN:-$(dirname "$(command -v initdb)")}"
PORT="${PORT:-55441}"
DATA="$(mktemp -d "${TMPDIR:-/tmp}/push-pg-XXXXXX")"
cleanup() { "$PGBIN/pg_ctl" -D "$DATA/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT
"$PGBIN/initdb" -D "$DATA/db" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$DATA/db" -l "$DATA/log" -w \
  -o "-p $PORT -c unix_socket_directories='' -c listen_addresses=127.0.0.1" start >/dev/null
pg() { "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
M="$ROOT/supabase/migrations"
run() { echo "→ $(basename "$1")${2:-}"; pg -f "$1" 2>&1 | { grep -v NOTICE || true; }; }

run "$HERE/fixture.sql"
run "$M/20260825120000_roster_rotation_violations.sql"
run "$M/20260921100000_harden_sync_employee_schedules.sql"
echo "→ is_leave_duty_code"
sed -n '/FUNCTION public.is_leave_duty_code(p_duty_code/,/^\$\$;/p' "$M/20260816110000_leave_backfill_rpcs.sql" | pg
run "$M/20260323240000_parallel_wso_approval.sql"
run "$M/20260323250000_fix_duty_swap_constraint.sql"
run "$M/20260325000000_push_notification_tables.sql"
run "$M/20260326000000_notification_email_system.sql"
run "$M/20261229120000_push_delivery.sql"
echo "→ leftovers of the version with instant alerts"
pg -c "create table public.duty_alert_state(x int); create table public.duty_alert_run(x int);
  create function public.send_duty_alerts() returns void language sql as 'select'; insert into cron.job(jobname) values('send-duty-alerts'),('check-ope-reminders');"
run "$M/20261229180000_push_reliability.sql"
run "$M/20261229180000_push_reliability.sql" " (again)"
run "$ROOT/supabase/tests/push_delivery.sql"
run "$ROOT/supabase/tests/push_reliability.sql"
run "$ROOT/supabase/tests/duty_alerts.sql"

echo "→ two workers at once"
pg -c "insert into auth.users(id) values('00000000-0000-0000-0000-0000000000aa');
  insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_key)
    select '00000000-0000-0000-0000-0000000000aa','https://example.org/c'||i,'a','b' from generate_series(1,40) i;
  insert into public.notifications(user_id,title) values('00000000-0000-0000-0000-0000000000aa','Many devices');"
# The cron run and an immediate send overlap: they must split the work, not repeat it.
all="(select array_agg(notification_id) from public.push_deliveries)"
pg -At -c "begin; select job->>'id' from public.claim_push_jobs(); select pg_sleep(1); commit;" >"$DATA/a" & first=$!
sleep 0.4
pg -At -c "begin; select job->>'id' from public.claim_push_jobs($all); commit;" >"$DATA/b" & second=$!
wait $first; wait $second
total=$(cat "$DATA/a" "$DATA/b" | grep -c -- '-' || true)
unique=$(cat "$DATA/a" "$DATA/b" | grep -- '-' | sort -u | wc -l | tr -d ' ')
[[ "$total" == 40 && "$unique" == 40 ]] || { echo "claimed $total jobs, $unique unique, expected 40"; exit 1; }
echo "All notification database tests passed."
