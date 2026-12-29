-- ─────────────────────────────────────────────────────────────────────────────
-- Push reliability. Runs after 20261229120000_push_delivery (already applied).
-- Safe to run more than once.
--
--   1. Leave, duty exchange and BA test notifications are created by the
--      database in the same transaction as the event. They used to be sent by
--      the approver's browser afterwards, so a closed tab or a failed request
--      lost them.
--   2. A dedupe ledger that survives clearing the inbox.
--   3. Retries continue until the message expires, not for a fixed six attempts.
--   4. A message with no reachable device waits for one, and is always visible
--      in the inbox if it was never pushed.
--   5. A browser can rotate its own subscription without a login.
--   6. A health report: is the worker running, and what is unconfirmed.
--   7. Reminders 3 days and 1 day before an extra duty, or a duty that differs
--      from the person's team; and alerts for names on the BA test list.
--   8. The daily reminder jobs are registered through the job queue.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Tables ────────────────────────────────────────────────────────────────
create table if not exists public.notification_dedupe (
  key text primary key,
  created_at timestamptz not null default now()
);
create index if not exists notification_dedupe_created on public.notification_dedupe(created_at);

-- An event that committed but whose notification could not be written. The
-- approval must not fail with it, so it is kept here, retried by the worker and
-- counted on the Push Delivery page.
create table if not exists public.notification_failures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  title text not null,
  body text,
  category text not null,
  metadata jsonb not null default '{}',
  error text not null,
  created_at timestamptz not null default now()
);

-- One row: when the duty reminders last ran.
create table if not exists public.duty_reminder_run (
  id boolean primary key default true check (id),
  last_run timestamptz,
  last_error text
);

alter table public.notification_dedupe enable row level security;
alter table public.notification_failures enable row level security;
alter table public.duty_reminder_run enable row level security;
revoke all on public.notification_dedupe, public.notification_failures,
  public.duty_reminder_run from public, anon, authenticated;
grant all on public.notification_dedupe, public.notification_failures,
  public.duty_reminder_run to service_role;

create index if not exists push_notification on public.push_deliveries(notification_id);

-- ── 2. Queue trigger ─────────────────────────────────────────────────────────
-- metadata.dedupe_key    exact key set by scheduled jobs; never repeats
-- metadata.source='db'   written by an event trigger below; always goes through
-- anything else          an older app version announcing an event the database
--                        has already announced; dropped if seen in the last hour
create or replace function public.queue_push_on_notification() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  kind text := coalesce(new.category,'general');
  prefs public.notification_preferences;
  target uuid;
  expiry timestamptz := now()+interval '24 hours';
  message jsonb;
  duty text := new.metadata->>'duty_date';
  fixed_key text := new.metadata->>'dedupe_key';
  event_key text;
  queued int := 0;
begin
  -- Restored to the inbox by surface_undelivered_push(); already attempted.
  if new.metadata->>'source'='undelivered' then return new; end if;

  if fixed_key is not null then
    insert into public.notification_dedupe(key) values(fixed_key||':'||new.user_id) on conflict do nothing;
    if not found then return null; end if;
  else
    event_key := case
      when kind='leave_status' then 'leave:'||(new.metadata->>'leave_request_id')||':'||(new.metadata->>'status')
      when kind in ('duty_change','duty_exchange') then kind||':'||(new.metadata->>'exchange_id')
      when kind='ba_test_selected' then 'ba:'||(new.metadata->>'ba_test_id')
    end||':'||new.user_id;
    if event_key is not null then
      insert into public.notification_dedupe as d(key) values(event_key)
      on conflict(key) do update set created_at=now()
        where new.metadata->>'source'='db' or d.created_at<now()-interval '1 hour';
      if not found then return null; end if;
    end if;
  end if;

  if kind='leave_approval' then kind:='leave_request'; end if;
  select * into prefs from public.notification_preferences
    where user_id=new.user_id and event_type=kind;
  if kind='push_test' then
    target := (new.metadata->>'device')::uuid;
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
    if exists(select from public.push_deliveries where user_id=new.user_id and category=kind
              and created_at>now()-interval '30 seconds') then
      raise exception 'Please wait 30 seconds between tests';
    end if;
    expiry := now()+interval '5 minutes';
  elsif new.metadata->>'source'='db' and new.metadata ? 'push_until' then
    expiry := greatest((new.metadata->>'push_until')::timestamptz,now()+interval '5 minutes');
  elsif kind in ('leave_status','leave_request','license_expiry','license_expired','compoff_expiry','compoff_expired') then
    expiry := now()+interval '7 days';
  elsif kind in ('ope_reminder','duty_change','duty_exchange') and duty ~ '^\d{4}-\d{2}-\d{2}' then
    -- A decision about a duty that has already passed still has to arrive.
    expiry := greatest(now()+interval '6 hours',
      least((left(duty,10)::date+1)::timestamp at time zone 'Asia/Kolkata', now()+interval '7 days'));
  end if;
  -- Avoid putting feedback text on a lock screen.
  message := jsonb_build_object('title',new.title,'body',case when kind='feedback'
    then 'Open Atcora to review feedback.' else new.body end,'url',new.metadata->>'url');
  if coalesce(prefs.push,true) then
    insert into public.push_deliveries(notification_id,user_id,subscription_id,category,payload,state,next_attempt_at,expires_at)
    select new.id,new.user_id,s.id,kind,message,'queued',
      now()+case when kind='push_test' then interval '10 seconds' else interval '0' end,expiry
    from public.push_subscriptions s where s.user_id=new.user_id and (kind<>'push_test' or s.id=target);
    get diagnostics queued = row_count;
    if queued=0 then
      if kind='push_test' then raise exception 'Reconnect this device before testing'; end if;
      -- Keeps the message, so a device connected before it expires still gets it.
      insert into public.push_deliveries(notification_id,user_id,category,payload,state,expires_at)
      values(new.id,new.user_id,kind,message,'unregistered',expiry);
    end if;
  end if;
  -- "Inbox off" only applies when a push is on its way instead.
  if prefs.in_app is false and (queued>0 or prefs.push is false) then return null; end if;
  return new;
end $$;

-- ── 3. A push that conclusively failed must still be visible somewhere ───────
create or replace function public.surface_undelivered_push() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.category<>'push_test'
    -- Otherwise the inbox row was written at the time; if it is gone, the user cleared it.
    and exists(select from public.notification_preferences p
      where p.user_id=new.user_id and p.event_type=new.category and not p.in_app)
    and not exists(select from public.push_deliveries d where d.notification_id=new.notification_id
      and (d.received_at is not null or d.state in ('queued','sending','accepted')))
  then
    insert into public.notifications(id,user_id,title,body,category,metadata)
    values(new.notification_id,new.user_id,coalesce(new.payload->>'title','Notification'),new.payload->>'body',new.category,
      jsonb_build_object('url',coalesce(new.payload->>'url','/'),'source','undelivered'))
    on conflict(id) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists surface_undelivered_push on public.push_deliveries;
create trigger surface_undelivered_push after update of state on public.push_deliveries
  for each row when (new.state in ('failed','expired','unregistered') and old.state is distinct from new.state)
  execute function public.surface_undelivered_push();

-- ── 4. A newly connected device receives what no device has accepted yet ─────
create or replace function public.requeue_for_new_device() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.push_deliveries(notification_id,user_id,subscription_id,category,payload,state,expires_at)
  select w.notification_id,new.user_id,new.id,w.category,w.payload,'queued',w.expires_at
  from (
    select distinct on (d.notification_id) d.*
    from public.push_deliveries d
    where d.user_id=new.user_id and d.expires_at>now() and d.category<>'push_test' and d.payload ? 'title'
      and not exists(select from public.push_deliveries x where x.notification_id=d.notification_id
        and (x.state in ('accepted','disabled') or x.received_at is not null))
      -- Read in the app already.
      and not exists(select from public.notifications n where n.id=d.notification_id and n.read)
    order by d.notification_id,d.created_at desc
  ) w
  order by w.created_at desc limit 10
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists requeue_for_new_device on public.push_subscriptions;
create trigger requeue_for_new_device after insert on public.push_subscriptions
  for each row execute function public.requeue_for_new_device();

-- ── 5. Event notifications, written with the event ───────────────────────────
create or replace function public.notify_event(recipient uuid, heading text, message text, kind text, details jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  if recipient is null then return; end if;
  insert into public.notifications(user_id,title,body,category,metadata)
  values(recipient,heading,message,kind,details||'{"source":"db"}');
exception when others then
  -- Never roll back an approval because its notification failed.
  insert into public.notification_failures(user_id,title,body,category,metadata,error)
  values(recipient,heading,message,kind,details||'{"source":"db"}',sqlerrm);
end $$;

create or replace function public.notify_leave_decision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- Backfills are inserted already approved, so they never reach this trigger;
  -- cancelling one later is a real decision. An amendment is not: it cancels the
  -- original first and links its replacement afterwards, so the '[Amended]'
  -- comment is the only sign of it at this point.
  if new.superseded_by_id is not null
    or (new.status='Cancelled' and new.supervisor_comments like '[Amended]%') then return null; end if;
  if new.status in ('Approved','Rejected') or (new.status='Cancelled' and old.status='Approved') then
    perform public.notify_event(new.employee_id,'Leave '||new.status,
      format('Your %s leave (%s to %s) has been %s.',new.leave_type,new.start_date,new.end_date,lower(new.status)),
      'leave_status',jsonb_build_object('url','/employee/leave','leave_request_id',new.id,'leave_type',new.leave_type,
        'status',new.status,'start_date',new.start_date,'end_date',new.end_date));
  end if;
  return null;
exception when others then
  insert into public.notification_failures(user_id,title,category,metadata,error)
  values(new.employee_id,'Leave '||new.status,'leave_status',
    jsonb_build_object('url','/employee/leave','leave_request_id',new.id,'status',new.status,'source','db'),sqlerrm);
  return null;
end $$;
drop trigger if exists notify_leave_decision on public.leave_requests;
create trigger notify_leave_decision after update of status on public.leave_requests
  for each row when (old.status is distinct from new.status) execute function public.notify_leave_decision();

-- Fires on 'approved', before execute_duty_swap() exchanges the two schedules
-- and moves the request to 'completed', so the duty codes read here are the old ones.
create or replace function public.notify_exchange_decision() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  r_name text; p_name text; r_duty text; p_duty text; on_date text; step record; details jsonb;
begin
  select p.full_name,coalesce(s.duty_code,h.duty_type::text) into r_name,r_duty
    from public.profiles p
    left join public.employee_schedules s on s.employee_code=p.employee_id and s.duty_date=new.duty_date
    left join public.shifts h on h.id=new.requesting_user_shift_id
    where p.id=new.requesting_user_id limit 1;
  select p.full_name,coalesce(s.duty_code,h.duty_type::text) into p_name,p_duty
    from public.profiles p
    left join public.employee_schedules s on s.employee_code=p.employee_id and s.duty_date=new.duty_date
    left join public.shifts h on h.id=new.exchange_partner_shift_id
    where p.id=new.exchange_partner_id limit 1;
  r_name:=coalesce(r_name,'Requester'); p_name:=coalesce(p_name,'Partner');
  on_date:=coalesce(' on '||to_char(new.duty_date,'DD Mon YYYY'),'');
  details:=jsonb_build_object('url','/employee','exchange_id',new.id,'duty_date',new.duty_date);

  if new.status='approved' then
    -- Same duty on both sides: nothing changes for either person.
    if upper(trim(r_duty))=upper(trim(p_duty)) then return null; end if;
    perform public.notify_event(new.requesting_user_id,'Duty Exchange Approved',
      'Your duty exchange with '||p_name||on_date||' has been approved.'
        ||coalesce(' Your duty changed from '||r_duty||' to '||p_duty||'.',''),
      'duty_change',details||jsonb_build_object('partner_name',p_name,'old_duty_code',r_duty,'new_duty_code',p_duty));
    perform public.notify_event(new.exchange_partner_id,'Duty Exchange Approved',
      'Your duty exchange with '||r_name||on_date||' has been approved.'
        ||coalesce(' Your duty changed from '||p_duty||' to '||r_duty||'.',''),
      'duty_change',details||jsonb_build_object('partner_name',r_name,'old_duty_code',p_duty,'new_duty_code',r_duty));
  else
    select a.approver_role,a.remarks into step from public.duty_exchange_approvals a
      where a.request_id=new.id and a.status='rejected' order by a.action_at desc nulls last limit 1;
    -- A partner declining was never announced by the app; unchanged here.
    if step.approver_role='partner' then return null; end if;
    details:=details||jsonb_build_object('requester_name',r_name,'partner_name',p_name,'remarks',step.remarks);
    perform public.notify_event(u,'Duty Exchange Rejected',
      format('Duty exchange between %s (%s) and %s (%s)%s has been rejected by %s.%s',
        r_name,coalesce(r_duty,'Unknown'),p_name,coalesce(p_duty,'Unknown'),on_date,
        case when step.approver_role='wso' then 'WSO' else 'Supervisor' end,
        coalesce(' Remarks: '||nullif(step.remarks,''),'')),
      'duty_exchange',details)
    from unnest(array[new.requesting_user_id,new.exchange_partner_id]) u;
  end if;
  return null;
exception when others then
  insert into public.notification_failures(user_id,title,category,metadata,error)
  select u,'Duty Exchange '||initcap(new.status::text),
    case when new.status='approved' then 'duty_change' else 'duty_exchange' end,
    jsonb_build_object('url','/employee','exchange_id',new.id,'duty_date',new.duty_date,'source','db'),sqlerrm
  from unnest(array[new.requesting_user_id,new.exchange_partner_id]) u;
  return null;
end $$;
drop trigger if exists notify_exchange_decision on public.duty_exchanges;
create trigger notify_exchange_decision after update of status on public.duty_exchanges
  for each row when (old.status is distinct from new.status and new.status in ('approved','rejected'))
  execute function public.notify_exchange_decision();

create or replace function public.notify_ba_selection() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform public.notify_event(p.id,'BA Test Selected',
    'You have been selected for the BA test on '||to_char(new.test_date,'DD Mon YYYY')
      ||coalesce(' for Team '||new.team_code,'')||'. Please check with the WSO.',
    'ba_test_selected',jsonb_build_object('url','/employee','ba_test_id',new.id,'test_date',new.test_date,'team_code',new.team_code))
  -- The list can also hold names without an account.
  from public.profiles p where p.id::text in (select jsonb_array_elements_text(to_jsonb(new.selected_users)));
  return null;
exception when others then
  insert into public.notification_failures(title,category,metadata,error)
  values('BA Test Selected','ba_test_selected',jsonb_build_object('ba_test_id',new.id),sqlerrm);
  return null;
end $$;
drop trigger if exists notify_ba_selection on public.ba_tests;
create trigger notify_ba_selection after insert on public.ba_tests
  for each row execute function public.notify_ba_selection();

-- The daily BA list from the sheet. Every fetch deletes and rewrites it, so the
-- key names the list, not the row. Moving from standby to main is news.
create or replace function public.notify_ba_list() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  person uuid; matches int;
  standby boolean := upper(trim(coalesce(new.list_type,'')))='STANDBY';
  shift_duty text := case when new.shift ilike '%morning%' then 'M' when new.shift ilike '%afternoon%' then 'A'
    when new.shift ilike '%night%' then 'N' end;
begin
  if new.expires_at<=now() then return null; end if;
  -- "Not Selected": the sheet has no shift yet. A later fetch will have one.
  if shift_duty is null and coalesce(new.shift,'') not ilike '%general%' then return null; end if;
  -- The fetch stamps today's date on whatever the sheet holds. If that team
  -- cannot be on that shift today, it is still an earlier day's list.
  if shift_duty<>public.roster_team_duty(new.team,new.test_date) then return null; end if;
  if trim(coalesce(new.employee_code,''))<>'' then
    select p.id into person from public.profiles p
      where upper(regexp_replace(p.employee_id,'[^A-Za-z0-9]','','g'))=upper(regexp_replace(new.employee_code,'[^A-Za-z0-9]','','g'))
      limit 1;
  else
    select (array_agg(p.id))[1],count(*) into person,matches from public.profiles p
      where lower(trim(p.full_name))=lower(trim(new.employee_name));
    if matches<>1 then person:=null; end if;
  end if;
  perform public.notify_event(person,case when standby then 'BA Test: Standby' else 'BA Test Selected' end,
    case when standby then 'You are on the standby list for the BA test' else 'You have been selected for the BA test' end
      ||coalesce(' for the '||nullif(trim(new.shift),'')||' shift','')||' on '||to_char(new.test_date,'DD Mon YYYY')
      ||coalesce(' at '||nullif(trim(new.test_time),''),'')||'.',
    'ba_test_selected',jsonb_build_object('url','/employee/ba-test-list','test_date',new.test_date,'push_until',new.expires_at,
      'dedupe_key',format('ba_list:%s:%s:%s',new.test_date,lower(coalesce(new.shift,'')),case when standby then 'standby' else 'main' end)));
  return null;
exception when others then
  insert into public.notification_failures(title,category,metadata,error)
  values('BA Test Selected','ba_test_selected',jsonb_build_object('test_date',new.test_date,'employee_code',new.employee_code),sqlerrm);
  return null;
end $$;
drop trigger if exists notify_ba_list on public.ba_test_list;
create trigger notify_ba_list after insert on public.ba_test_list
  for each row execute function public.notify_ba_list();

-- ── 5b. Duty reminders, 3 days and 1 day before ─────────────────────────────
-- Which reminder a duty code deserves, if any. Keep the extra duty codes in
-- step with OPE_CODES in src/lib/dutyConfig.ts.
create or replace function public.duty_reminder_kind(code text, team_duty text) returns text
language sql immutable set search_path='' as $$
  select case
    when code in ('M+A','A+M','NO+N','SAT+NO','SAT+N','SUN+N','SUN+M','SUN+A','SUN+NO','CO+N','CO+A','CO+M') then 'ope_reminder'
    -- General staff have no rotation to differ from.
    when team_duty is null or code=team_duty then null
    -- One kind of day off instead of another.
    when team_duty in ('NO','CO') and code in ('NO','CO','SAT','SUN','CH','NH','NA') then null
    else 'duty_change'
  end
$$;

-- Runs every 15 minutes from 18:00 to 21:59 IST. The key holds the date, the
-- code and the day count, so each reminder goes out once, a failed run is made
-- up by the next, and a code changed later that evening is still announced.
-- Extra duties use the key of the check-ope-reminders function this replaces.
create or replace function public.send_duty_reminders(at timestamptz default now()) returns void
language plpgsql security definer set search_path='' as $$
declare
  local_time timestamp := at at time zone 'Asia/Kolkata';
  duty record;
begin
  if extract(hour from local_time) between 18 and 21 then
    for duty in
      select r.*,public.duty_reminder_kind(r.code,r.team_duty) as kind from (
        select p.id as user_id,s.duty_date,d.days,upper(regexp_replace(s.duty_code,'\s','','g')) as code,
          public.roster_team_duty(p.current_shift::text,s.duty_date) as team_duty
        from (values(1),(3)) d(days)
        join public.employee_schedules s on s.duty_date=local_time::date+d.days
        join public.profiles p on p.employee_id=s.employee_code
        join auth.users account on account.id=p.id
      ) r
      -- Leave has its own message, and a blank is a gap in the sheet.
      where r.code<>'' and not public.is_leave_duty_code(r.code)
    loop
      continue when duty.kind is null;
      perform public.notify_event(duty.user_id,
        case when duty.kind='ope_reminder' then 'Extra Duty Reminder' else 'Duty Change Reminder' end,
        case when duty.kind='ope_reminder' then 'You have extra duty '||duty.code
             else 'You are on '||duty.code||' instead of '||duty.team_duty end
          ||' on '||to_char(duty.duty_date,'Dy, DD Mon YYYY')||'.',
        duty.kind,jsonb_build_object('url','/employee/schedule','duty_date',duty.duty_date,'duty_code',duty.code,
          'dedupe_key',format('%s:%s:%s:%s',case when duty.kind='ope_reminder' then 'ope' else 'duty' end,
            duty.duty_date,duty.code,duty.days)));
    end loop;
  end if;
  insert into public.duty_reminder_run(last_run) values(now())
    on conflict(id) do update set last_run=now(),last_error=null;
exception when others then
  insert into public.duty_reminder_run(last_error) values(sqlerrm)
    on conflict(id) do update set last_error=excluded.last_error;
end $$;

revoke all on function public.notify_ba_list(),public.send_duty_reminders(timestamptz),
  public.duty_reminder_kind(text,text) from public,anon,authenticated;
revoke all on function public.notify_event(uuid,text,text,text,jsonb),
  public.notify_leave_decision(),public.notify_exchange_decision(),public.notify_ba_selection(),
  public.surface_undelivered_push(),public.requeue_for_new_device(),public.queue_push_on_notification(),
  public.ensure_push_owner() from public,anon,authenticated;

-- ── 6. Claiming work ─────────────────────────────────────────────────────────
create or replace function public.claim_push_jobs(ids uuid[] default null)
returns table(job jsonb, device jsonb)
language plpgsql security definer set search_path='' as $$
declare lost public.notification_failures;
begin
  if ids is null then
    -- Proves the whole path ran: cron, credentials, edge function, database.
    update public.sync_jobs set last_run_at=now(),last_run_status='success' where job_name='process-notification-queue';
    delete from public.push_deliveries where created_at<now()-interval '30 days';
    delete from public.notification_failures where created_at<now()-interval '30 days';
    delete from public.notification_dedupe where created_at<now()-interval '120 days';
    for lost in select * from public.notification_failures f where f.user_id is not null
      and f.created_at>now()-interval '7 days' order by f.created_at limit 20 for update skip locked
    loop
      begin
        insert into public.notifications(user_id,title,body,category,metadata)
        values(lost.user_id,lost.title,lost.body,lost.category,lost.metadata);
        delete from public.notification_failures where id=lost.id;
      exception when others then
        update public.notification_failures set error=sqlerrm where id=lost.id;
      end;
    end loop;
  end if;
  return query
  with due as (
    select d.id from public.push_deliveries d
    where d.state in ('queued','sending') and d.next_attempt_at<=now()
      and (ids is null or d.notification_id=any(ids))
    order by d.next_attempt_at limit 25 for update skip locked
  ), claimed as (
    update public.push_deliveries d set
      state=case when d.received_at is not null then 'accepted'
                 when d.expires_at<=now() then 'expired'
                 when d.subscription_id is null then 'unregistered'
                 when exists(select from public.notification_preferences p
                   where p.user_id=d.user_id and p.event_type=d.category and not p.push) then 'disabled'
                 else 'sending' end,
      attempts=d.attempts+1, next_attempt_at=now()+interval '2 minutes'
    from due where d.id=due.id returning d.*
  )
  select to_jsonb(c),to_jsonb(s) from claimed c join public.push_subscriptions s
    on s.id=c.subscription_id and s.user_id=c.user_id where c.state='sending';
end $$;
revoke all on function public.claim_push_jobs(uuid[]) from public,anon,authenticated;
grant execute on function public.claim_push_jobs(uuid[]) to service_role;

create or replace function public.notification_queue_has_due_work() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.push_deliveries where state in ('queued','sending') and next_attempt_at<=now())
    or exists(select from public.push_deliveries where created_at<now()-interval '30 days')
    -- A half-hourly run even when idle, so a broken worker is noticed before it matters.
    or exists(select from public.sync_jobs where job_name='process-notification-queue'
      and coalesce(last_run_at,'-infinity')<now()-interval '30 minutes');
$$;
revoke all on function public.notification_queue_has_due_work() from public,anon,authenticated;
grant execute on function public.notification_queue_has_due_work() to service_role;

-- ── 7. Subscription rotation from the service worker ─────────────────────────
-- pushsubscriptionchange runs without a login. Knowing the old endpoint and its
-- secret proves this is the same browser. The row keeps its id, so messages
-- already queued for it follow the new endpoint.
create or replace function public.rotate_push_subscription(
  old_endpoint text, old_auth text, new_endpoint text, new_p256dh text, new_auth text)
returns void language plpgsql security definer set search_path='' as $$
declare device public.push_subscriptions;
begin
  if new_endpoint !~ '^https://' or length(new_endpoint)>2048
    or length(new_p256dh) not between 80 and 100 or length(new_auth) not between 16 and 40 then return; end if;
  select * into device from public.push_subscriptions s
    where s.endpoint=old_endpoint and s.auth_key=old_auth for update;
  if not found then return; end if;
  if exists(select from public.push_subscriptions s where s.endpoint=new_endpoint and s.id<>device.id) then
    -- The app registered the new endpoint first; the old one is dead.
    delete from public.push_subscriptions where id=device.id;
    return;
  end if;
  update public.push_subscriptions set endpoint=new_endpoint,p256dh=new_p256dh,auth_key=new_auth where id=device.id;
end $$;
revoke all on function public.rotate_push_subscription(text,text,text,text,text) from public;
grant execute on function public.rotate_push_subscription(text,text,text,text,text) to anon,authenticated;

-- ── 8. Health ────────────────────────────────────────────────────────────────
create or replace function public.push_health() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select from public.user_roles where user_id=auth.uid()
      and approved and role in ('admin','supervisor')) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  return jsonb_build_object(
    'worker_last_run',(select last_run_at from public.sync_jobs where job_name='process-notification-queue'),
    'oldest_due',(select min(next_attempt_at) from public.push_deliveries
      where state in ('queued','sending') and next_attempt_at<=now()),
    'waiting',(select count(*) from public.push_deliveries where state in ('queued','sending')),
    'unwritten',(select count(*) from public.notification_failures),
    'duty_check_last_run',(select last_run from public.duty_reminder_run),
    'duty_check_error',(select last_error from public.duty_reminder_run),
    'config_error',(select last_error from public.push_deliveries where state='queued'
      and last_error like 'Push configuration%' order by created_at desc limit 1),
    -- Important messages from the last week that no device has confirmed.
    'unconfirmed',(select coalesce(jsonb_agg(to_jsonb(u) order by u.created_at desc),'[]') from (
      select d.notification_id as id,max(p.full_name) as recipient,d.category,min(d.created_at) as created_at,
        bool_or(d.state='accepted') as accepted
      from public.push_deliveries d left join public.profiles p on p.id=d.user_id
      where d.created_at between now()-interval '7 days' and now()-interval '1 hour'
        and d.category in ('duty_change','duty_exchange','leave_status','ope_reminder','ba_test_selected','license_expired')
        and not exists(select from public.notifications n where n.id=d.notification_id and n.read)
      group by d.notification_id,d.category having max(d.received_at) is null
      order by min(d.created_at) desc limit 50) u));
end $$;
revoke all on function public.push_health() from public,anon;
grant execute on function public.push_health() to authenticated;

-- ── 9. Every minute instead of every two: event triggers rely on this run ────
insert into public.sync_jobs(job_name,edge_function_name,cron_schedule,is_active,payload)
values('process-notification-queue','process-notification-queue','* * * * *',true,'{}')
on conflict(job_name) do update set cron_schedule=excluded.cron_schedule,is_active=true,updated_at=now();

do $$
begin
  if to_regclass('vault.decrypted_secrets') is not null and to_regclass('cron.job') is not null then
    if not exists(select from vault.decrypted_secrets where name='atcora_push_worker') then
      perform vault.create_secret(gen_random_uuid()::text,'atcora_push_worker');
    end if;
    perform cron.schedule('process-notification-queue','* * * * *',$job$
      select net.http_post(
        url:='https://ilkrqlxrqaelflslbdnx.supabase.co/functions/v1/process-notification-queue',
        headers:=jsonb_build_object('Content-Type','application/json','x-atcora-worker',
          (select decrypted_secret from vault.decrypted_secrets where name='atcora_push_worker')),
        body:='{}'::jsonb,timeout_milliseconds:=60000)
      where public.notification_queue_has_due_work();
    $job$);
  end if;
end $$;

-- ── 10. Duty reminders and the daily jobs ────────────────────────────────────
-- Starts the clock for the health check; the first run is at 18:00 IST.
insert into public.duty_reminder_run(last_run) values(now()) on conflict(id) do nothing;

-- These jobs were registered only if the service role key was readable as
-- a database setting, and skipped with a warning otherwise. The queue needs no
-- key and retries a failed run. A job an admin switched off stays off.
do $$
declare j record;
begin
  if to_regclass('cron.job') is null then return; end if;
  perform cron.unschedule(jobid) from cron.job where jobname='send-duty-alerts';
  -- 12:00 to 16:59 UTC; the function itself keeps to 18:00-21:59 IST.
  perform cron.schedule('send-duty-reminders','*/15 12-16 * * *','select public.send_duty_reminders();');
  perform cron.unschedule(jobid) from cron.job where jobname='check-ope-reminders';
  update public.sync_jobs set is_active=false,updated_at=now() where job_name='check-ope-reminders';
  for j in select * from (values('expire-records','0 18 * * *'),
      ('check-compoff-expiry','15 18 * * *'),('check-license-expiry','30 18 * * *')) v(name,at)
    where not exists(select from public.sync_jobs s where s.job_name=v.name and not s.is_active)
  loop
    perform cron.schedule(j.name,j.at,format(
      $q$insert into public.cron_job_queue(job_name,edge_function_name,payload,triggered_by)
         values(%L,%L,jsonb_build_object('__cron_job_name',%L),'cron_job');$q$,j.name,j.name,j.name));
  end loop;
end $$;

-- An earlier version of this file sent an alert as soon as a duty changed.
drop function if exists public.send_duty_alerts();
drop function if exists public.duty_alert_kind(text,text,text);
drop function if exists public.clean_duty_code(text);
drop table if exists public.duty_alert_state,public.duty_alert_run;
