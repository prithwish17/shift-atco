-- Duty reminders and BA list alerts. Run by scripts/db-tests/push/run.sh.
begin;
create function pg_temp.duty(emp text,d date,code text) returns void language sql as $$
  select public.sync_employee_schedules(jsonb_build_array(jsonb_build_object('employee_code',emp,'employee_name','x','duty_date',d,'duty_code',code)))
$$;
-- Runs the job at this IST time and returns what it sent, then clears the inbox.
create function pg_temp.sent(at timestamp) returns text language plpgsql as $$
declare r text;
begin
  perform public.send_duty_reminders(at at time zone 'Asia/Kolkata');
  assert (select last_error is null from public.duty_reminder_run),(select last_error from public.duty_reminder_run);
  select string_agg(title||' | '||body,E'\n' order by title,body) into r from public.notifications;
  delete from public.notifications;
  return r;
end $$;

do $$
declare
  a uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); r text; n int;
  today date:=(now() at time zone 'Asia/Kolkata')::date; m date; co date; night_team text; other_team text;
begin
  insert into auth.users(id) values(a),(g),(b);
  insert into public.profiles(id,full_name,employee_id,current_shift) values(a,'Asha','E1','a'),(g,'Gita','E2','general'),(b,'Bimal','E3','b');
  select min(d) filter (where public.roster_team_duty('a',d)='M'),min(d) filter (where public.roster_team_duty('a',d)='CO')
    into m,co from (select today+i d from generate_series(10,14) i) x;

  -- A changed duty: nothing on assignment, then exactly 3 days and 1 day before.
  perform pg_temp.duty('E1',m,'N');
  assert not exists(select from public.notifications),'silent when assigned';
  for n in reverse 6..0 loop
    r:=pg_temp.sent(m-n+time '18:00');
    if n in (3,1) then assert r='Duty Change Reminder | You are on N instead of M on '||to_char(m,'Dy, DD Mon YYYY')||'.',r;
    else assert r is null,n||' days: '||r; end if;
    assert pg_temp.sent(m-n+time '18:15') is null,'once per evening';
    assert pg_temp.sent(m-n+time '21:45') is null,'once per evening';
  end loop;

  -- An extra duty, also for general staff. Clearing the inbox does not repeat it.
  perform pg_temp.duty('E1',co,'CO + N'); perform pg_temp.duty('E2',co,'SAT+N');
  assert pg_temp.sent(co-3+time '17:59') is null and pg_temp.sent(co-3+time '22:00') is null,'evening only';
  r:=pg_temp.sent(co-3+time '20:15');
  assert r=format('Extra Duty Reminder | You have extra duty CO+N on %1$s.'||E'\n'||'Extra Duty Reminder | You have extra duty SAT+N on %1$s.',to_char(co,'Dy, DD Mon YYYY')),r;
  assert pg_temp.sent(co-3+time '20:30') is null;
  -- The function this replaces uses the same key.
  insert into public.notifications(user_id,title,category,metadata) values(a,'Old job','ope_reminder',jsonb_build_object('dedupe_key',format('ope:%s:CO+N:3',co)));
  assert not exists(select from public.notifications),'old job adds nothing';
  -- Changed later the same evening: told once about the new code.
  perform pg_temp.duty('E2',co,'CO');
  r:=pg_temp.sent(co-1+time '18:00'); assert r like '%CO+N%' and r not like '%SAT%',r;
  perform pg_temp.duty('E1',co,'CO+A');
  r:=pg_temp.sent(co-1+time '20:15'); assert r like 'Extra Duty Reminder | %CO+A%',r;

  -- No reminder: the team's own duty, leave, a blank, another kind of day off.
  foreach r in array array['CO','SUN','CL','LEAVE',''] loop
    perform pg_temp.duty('E1',co,r); assert pg_temp.sent(co-1+time '21:00') is null,r;
  end loop;
  perform pg_temp.duty('E2',m,'N'); assert pg_temp.sent(m-1+time '18:00') is null,'general staff have no rotation';

  -- One person's failure is kept for retry and does not stop the others.
  perform pg_temp.duty('E1',co,'CO+M'); perform pg_temp.duty('E3',co,'CO+M');
  alter table public.profiles drop constraint profiles_id_fkey;
  insert into public.profiles(id,employee_id,current_shift) values(gen_random_uuid(),'GONE','a');
  perform pg_temp.duty('GONE',co,'CO+M');
  execute format('alter table public.notifications add constraint broken check(user_id<>%L)',a);
  perform public.send_duty_reminders((co-1+time '18:00') at time zone 'Asia/Kolkata');
  assert (select count(*)=1 from public.notifications where user_id=b) and (select count(*)=1 from public.notification_failures where user_id=a);
  alter table public.notifications drop constraint broken;
  perform public.claim_push_jobs();
  assert (select count(*)=1 from public.notifications where user_id=a),'retried';
  assert (select count(*)=1 from public.notifications where user_id=b),'not repeated';
  delete from public.notifications;

  -- BA list.
  select t into night_team from unnest(array['A','B','C','D','E']) t where public.roster_team_duty(t,today)='N';
  select t into other_team from unnest(array['A','B','C','D','E']) t where public.roster_team_duty(t,today)='M';
  insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_key) values(a,'https://example.org/ba','k','s');
  insert into public.ba_test_list(employee_name,employee_code,shift,team,test_date,expires_at)
    values('Asha',' e1 ','Night',other_team,today,now()+interval '2 hours');
  assert not exists(select from public.notifications),'yesterday''s list is ignored';
  insert into public.ba_test_list(employee_name,employee_code,shift,team,test_date,expires_at)
    values('Asha','E1','Night',night_team,today,now()-interval '1 minute');
  assert not exists(select from public.notifications),'an expired list is ignored';
  insert into public.ba_test_list(employee_name,employee_code,shift,team,test_date,expires_at)
    values('Asha','E1','Not selected','',today,now()+interval '2 days');
  assert not exists(select from public.notifications),'a list without a shift is ignored';
  for n in 1..2 loop
    delete from public.ba_test_list;
    insert into public.ba_test_list(employee_name,employee_code,list_type,test_time,shift,team,test_date,expires_at)
      values('Asha',' e1 ','STANDBY',null,'Night',night_team,today,now()+interval '2 hours'),
            ('bimal ',null,'MAIN','18:30','Night',night_team,today,now()+interval '2 hours'),
            ('Nobody',null,'MAIN',null,'Night',night_team,today,now()+interval '2 hours');
  end loop;
  assert (select count(*)=2 from public.notifications),'a refetch adds nothing';
  assert (select title='BA Test: Standby' from public.notifications where user_id=a);
  assert (select body='You have been selected for the BA test for the Night shift on '||to_char(today,'DD Mon YYYY')||' at 18:30.' from public.notifications where user_id=b);
  assert (select expires_at=now()+interval '2 hours' from public.push_deliveries where user_id=a and category='ba_test_selected'),'push ends with the list';
  insert into public.ba_test_list(employee_name,employee_code,shift,team,test_date,expires_at)
    values('Asha','E1','Night',night_team,today,now()+interval '2 hours');
  assert (select count(*)=2 from public.notifications where user_id=a),'standby to main is announced';

  -- Jobs: the old reminder and the instant alerts are gone, the rest use the queue.
  assert not exists(select from cron.job where jobname in ('check-ope-reminders','send-duty-alerts'));
  assert exists(select from cron.job where jobname='send-duty-reminders');
  assert (select count(*)=3 from cron.job where jobname in ('expire-records','check-compoff-expiry','check-license-expiry'));
  execute (select command from cron.job where jobname='check-compoff-expiry');
  assert (select edge_function_name='check-compoff-expiry' and payload->>'__cron_job_name'='check-compoff-expiry' from public.cron_job_queue);
  assert to_regclass('public.duty_alert_state') is null and to_regproc('public.send_duty_alerts') is null;
  assert not has_function_privilege('anon','public.send_duty_reminders(timestamptz)','execute')
    and not has_function_privilege('authenticated','public.send_duty_reminders(timestamptz)','execute');
end $$;
rollback;
