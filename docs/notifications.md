# Push and in-app notifications

## What is guaranteed

Web Push cannot promise that a phone shows a message: permission can be off, the app removed, or the phone offline until the message expires. What the app does promise:

1. A leave, duty exchange or BA test notification is saved in the same database transaction as the event. If saving it fails, the event still goes through, the failure is kept in `notification_failures` and counted on Push Delivery, and the worker retries it for 7 days. (If the whole BA test list cannot be read there is no recipient to retry, so it is only counted.)
2. Every push is retried until the push service accepts it, refuses it for good, or it expires.
3. Every message is visible in the in-app inbox. The one exception is a category where the user turned the inbox off, and then only while a push is under way or accepted.
4. Every push has a recorded status. **Admin → Push Delivery** shows a stopped sender, a stuck queue, and important messages no device has confirmed.

"Accepted" means Google, Apple, Mozilla or Microsoft took the message. "Received" means the service worker showed it.

## Path

| Step | Where |
|---|---|
| Event | Triggers `notify_leave_decision`, `notify_exchange_decision`, `notify_ba_selection`, `notify_ba_list`, `feedback_items_notify_admins`; `send_duty_reminders`; scheduled jobs through `tryNotify` |
| Dedupe, preferences, one job per device | Trigger `queue_push` on `notifications` → `push_deliveries` |
| Send | `process-notification-queue`, every minute when work is due; `send-notification` also sends at once |
| Retry | `_shared/push.ts`: 30 s, 2, 5, 15, 30, then 60 minutes, until expiry. Honours `Retry-After`. 401/403 waits 30 minutes or more (our key is wrong, not the message) |
| Dead device | 404/410 deletes the subscription. A device connected later gets up to 10 unread, unexpired messages that no device accepted |
| Address change | `pushsubscriptionchange` in `public/sw.js` → `rotate_push_subscription`; otherwise re-registered when the app is opened |
| Receipt | `record_push_receipt` from the service worker |

Expiry: duty and OPE messages last until the end of the duty day (at least 6 hours, at most 7 days). Leave, licence and comp-off messages last 7 days. BA list messages end with the list. Everything else lasts 24 hours.

## Extra duty and duty change reminders

`send_duty_reminders()` runs in the database every 15 minutes from 18:00 to 21:59 IST. It reads `employee_schedules` for tomorrow and for the day 3 days ahead, and sends:

| Code | Reminder |
|---|---|
| An extra duty code (`OPE_CODES`, such as `CO+N`) | Extra Duty Reminder |
| Different from the A–E rotation for the person's team | Duty Change Reminder |
| Leave, blank, one kind of day off for another, the team's own duty | None |

Nothing is sent when a duty is assigned, changed or cancelled. Each date, code and day count is sent once per person. If the code changes during the evening, the new code gets its own reminder. A change after 22:00 on the previous day, or on the day itself, gets none.

General staff have no rotation, so they are only reminded of extra duties. The team is `profiles.current_shift`; if it is wrong, that person gets wrong reminders. An approved duty exchange still has its own message at approval, and the new duty is reminded like any other change.

This replaces the `check-ope-reminders` job, which ran at 23:35 IST. Rows in the ATC grid's `extra_duties` table are not covered: the screen saves them without an employee.

**BA list.** Names on `ba_test_list` are told when the sheet is fetched, main and standby separately, once per list. Expired lists and lists without a shift are ignored, and so is a list whose team cannot be on that shift today (the fetch puts today's date on an old sheet). The push expires with the list.

**Comp-off.** 30 and 15 days before expiry, and on expiry.

## Adding a notification

Create it from a database trigger with `notify_event(...)`. Do not send it from the browser after a save: a closed tab loses it, and `supabase.functions.invoke` returns HTTP errors instead of throwing them. A scheduled job must pass a `dedupeKey` that names the event.

## Deploying

`20261229120000_push_delivery.sql` is already applied. So is an earlier version of the file in step 1, which sent an alert as soon as a duty changed; pasting the current file again removes that. In this order:

1. Paste `supabase/migrations/20261229180000_push_reliability.sql` into the SQL editor. It can be run again safely.
2. Straight after, deploy the functions: `send-notification process-notification-queue notification-preferences check-ope-reminders check-compoff-expiry check-license-expiry expire-records`.
3. Deploy the frontend. **Never before step 1**: the new frontend no longer sends leave, exchange and BA notifications itself. If Vercel deploys from `master`, pushing **is** this step.

Avoid 23:25–00:10 IST, when the reminder jobs run. Older open app versions keep working; their duplicate sends are dropped.

No new secrets. `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and optionally `VAPID_SUBJECT` must stay set. The cron credential lives in Vault as `atcora_push_worker` and is created by the migration.

### Check before step 1

Read-only. How many upcoming duties would count as an extra duty or a change, by team and code. If one team or code dominates, that team or `current_shift` is probably not what the rotation expects; sort that out first.

```sql
with d as (
  select p.id, p.current_shift::text as team,
    upper(regexp_replace(s.duty_code, '\s', '', 'g')) as code,
    public.roster_team_duty(p.current_shift::text, s.duty_date) as expected
  from public.employee_schedules s
  join public.profiles p on p.employee_id = s.employee_code
  where s.duty_date >= (now() at time zone 'Asia/Kolkata')::date
)
select team, expected, code, count(*) as duties, count(distinct id) as people
from d
where code <> '' and not public.is_leave_duty_code(code)
  and (code like '%+%' or (code <> expected
    and not (expected in ('NO','CO') and code in ('NO','CO','SAT','SUN','CH','NH','NA'))))
group by 1, 2, 3 order by duties desc;
```

Extra duties and duty changes that are only on the daily roster sheet, where `employee_schedules` shows no difference. These people get no alert, so the count should be near zero:

```sql
select r.unit, count(*) as not_in_schedule
from public.rosters r
join public.profiles p on lower(trim(p.full_name)) = lower(trim(r.employee_name))
left join public.employee_schedules s on s.employee_code = p.employee_id
  and s.duty_date::text = r.date
where r.date ~ '^\d{4}-\d{2}-\d{2}$'
  and r.date >= (now() at time zone 'Asia/Kolkata')::date::text
  and upper(trim(r.unit)) in ('EXTRA DUTY', 'DUTY CHANGE')
  and (s.duty_code is null or (s.duty_code not like '%+%'
    and upper(trim(s.duty_code)) = public.roster_team_duty(p.current_shift::text, s.duty_date)))
group by 1;
```

It matches by exact name, so names spelt differently are not counted.

### Check afterwards

```sql
-- One row, schedule "* * * * *".
select jobname, schedule, active from cron.job where jobname = 'process-notification-queue';

-- Four rows: the duty reminders and three daily jobs.
select jobname, schedule, active from cron.job
where jobname in ('send-duty-reminders', 'send-duty-alerts', 'check-ope-reminders', 'expire-records', 'check-compoff-expiry', 'check-license-expiry');

-- After 18:00 IST: last_run is this evening, last_error empty.
select last_run, last_error from public.duty_reminder_run;

-- After the first night: a success for each daily job.
select job_name, status, message, created_at from public.api_call_logs
where job_name in ('check-license-expiry', 'check-compoff-expiry') order by created_at desc limit 4;

-- Within the last 30 minutes, even when idle.
select last_run_at from public.sync_jobs where job_name = 'process-notification-queue';

-- Every host must be one that allowedEndpoint() in _shared/push.ts accepts.
select split_part(endpoint, '/', 3) as host, count(*) from public.push_subscriptions group by 1;
```

`https://atcora.in/api/functions/send-notification` opened without signing in must show the public key; the service worker relies on it.

The unconfirmed list stays noisy for a few days, until phones pick up the new service worker and start reporting.

Then use **Settings → Send Test Notification** on one Android phone and one iPhone (installed to the Home Screen).

## Tests

```sh
scripts/db-tests/push/run.sh
deno test --node-modules-dir=none --no-lock --allow-env --allow-net=esm.sh supabase/tests/push_test.ts
npx vitest run src/utils/pushWorker.test.ts src/lib/pushHealth.test.ts
```
