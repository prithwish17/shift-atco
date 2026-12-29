-- Run by scripts/db-tests/push/run.sh against a disposable database.
begin;
do $$
declare
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); sup uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
  dev uuid:=gen_random_uuid(); ex uuid:=gen_random_uuid(); lv uuid:=gen_random_uuid(); lv2 uuid:=gen_random_uuid();
  sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); n uuid; j jsonb; d date:=current_date+3; secret text;
begin
  insert into auth.users(id) values(a),(b),(sup),(w),(c);
  insert into public.profiles(id,full_name,employee_id) values(a,'Asha','E1'),(b,'Bimal','E2'),(sup,'Sup','E3'),(w,'Wso','E4'),(c,'Chitra','E5');
  insert into public.user_roles values(sup,'supervisor',true),(w,'wso',true);
  insert into public.push_subscriptions(id,user_id,endpoint,p256dh,auth_key) values(dev,a,'https://example.org/a','k','secret-a');

  -- Leave: written with the decision, once, even if an old app announces it too.
  insert into public.leave_requests(id,employee_id,leave_type,start_date,end_date) values(lv,a,'CL',d,d);
  update public.leave_requests set status='Pending Supervisor' where id=lv;
  assert not exists(select from public.notifications where user_id=a), 'no notice before a decision';
  update public.leave_requests set status='Approved' where id=lv;
  insert into public.notifications(user_id,title,category,metadata)
    values(a,'Leave Approved','leave_status',jsonb_build_object('leave_request_id',lv,'status','Approved'));
  assert (select count(*)=1 from public.notifications where user_id=a), 'old app duplicate dropped';
  assert (select body='Your CL leave ('||d||' to '||d||') has been approved.' from public.notifications where user_id=a);
  assert (select count(*)=1 from public.push_deliveries where user_id=a);
  delete from public.notifications where user_id=a;
  insert into public.notifications(user_id,title,category,metadata)
    values(a,'Leave Approved','leave_status',jsonb_build_object('leave_request_id',lv,'status','Approved'));
  assert not exists(select from public.notifications where user_id=a), 'still deduped after clearing the inbox';
  update public.leave_requests set status='Cancelled' where id=lv;
  assert (select title='Leave Cancelled' from public.notifications where user_id=a);
  -- Bookkeeping stays quiet.
  insert into public.leave_requests(id,employee_id,leave_type,status) values(lv2,a,'CL','Approved');
  update public.leave_requests set status='Cancelled',supervisor_comments='[Amended] wrong date' where id=lv2;
  assert (select count(*)=1 from public.notifications where user_id=a), 'amendment is not announced';
  -- Cancelling a corrected or backfilled leave is.
  insert into public.leave_requests(id,employee_id,leave_type,status,origin) values(gen_random_uuid(),a,'EL','Approved','amendment') returning id into lv2;
  update public.leave_requests set status='Cancelled',supervisor_comments='[Cancelled] by mistake' where id=lv2;
  assert (select count(*)=1 from public.notifications where user_id=a and metadata->>'leave_request_id'=lv2::text), 'later cancellation is announced';
  delete from public.notifications; delete from public.push_deliveries;

  -- Exchange: the real approval function, old duty codes, each party once.
  insert into public.shifts(id,user_id,shift_date) values(sa,a,d),(sb,b,d);
  insert into public.employee_schedules(employee_code,duty_date,duty_code) values('E1',d,'M'),('E2',d,'N');
  insert into public.duty_exchanges(id,requesting_user_id,exchange_partner_id,requesting_user_shift_id,exchange_partner_shift_id,duty_date,status)
    values(ex,a,b,sa,sb,d,'pending_supervisor');
  insert into public.duty_exchange_approvals(request_id,approver_role,sequence_order) values(ex,'supervisor',4);
  perform public.process_exchange_approval(ex,sup,'approve');
  assert (select status='completed' from public.duty_exchanges where id=ex);
  assert (select count(*)=1 from public.notifications where user_id=a and body like '%with Bimal%changed from M to N.'), 'requester told';
  assert (select count(*)=1 from public.notifications where user_id=b and body like '%with Asha%changed from N to M.'), 'partner told';

  ex:=gen_random_uuid();
  insert into public.duty_exchanges(id,requesting_user_id,exchange_partner_id,requesting_user_shift_id,exchange_partner_shift_id,duty_date)
    values(ex,a,b,sa,sb,d);
  insert into public.duty_exchange_approvals(request_id,approver_role,sequence_order) values(ex,'wso',2);
  perform public.process_exchange_approval(ex,w,'reject','Short staffed');
  assert (select count(*)=2 from public.notifications where category='duty_exchange' and body like '%rejected by WSO. Remarks: Short staffed');

  -- A partner declining stays unannounced, as before.
  ex:=gen_random_uuid();
  insert into public.duty_exchanges(id,requesting_user_id,exchange_partner_id,requesting_user_shift_id,exchange_partner_shift_id,duty_date,status)
    values(ex,a,b,sa,sb,d,'pending_partner');
  insert into public.duty_exchange_approvals(request_id,approver_id,approver_role,sequence_order) values(ex,b,'partner',1);
  perform public.process_exchange_approval(ex,b,'reject');
  assert not exists(select from public.notifications where metadata->>'exchange_id'=ex::text);

  -- BA test: only people with an account.
  insert into public.ba_tests(test_date,team_code,selected_users) values(d,'A',array[a,gen_random_uuid()]);
  assert (select count(*)=1 from public.notifications where category='ba_test_selected');

  -- An approval survives a broken notification; the worker retries it.
  alter table public.notifications add constraint broken check(title<>'Leave Rejected');
  insert into public.leave_requests(id,employee_id,leave_type) values(gen_random_uuid(),b,'EL') returning id into lv;
  update public.leave_requests set status='Rejected' where id=lv;
  assert (select status='Rejected' from public.leave_requests where id=lv);
  assert (select count(*)=1 from public.notification_failures);
  perform public.claim_push_jobs();
  assert (select count(*)=1 from public.notification_failures), 'kept while still broken';
  alter table public.notifications drop constraint broken;
  perform public.claim_push_jobs();
  assert not exists(select from public.notification_failures);
  assert exists(select from public.notifications where user_id=b and title='Leave Rejected');

  -- Scheduled jobs: a key is used once per person.
  insert into public.notifications(user_id,title,category,metadata) select u,'Expiry','license_expiry','{"dedupe_key":"x:1"}' from unnest(array[a,b]) u;
  insert into public.notifications(user_id,title,category,metadata) values(a,'Expiry','license_expiry','{"dedupe_key":"x:1"}');
  assert (select count(*)=2 from public.notifications where title='Expiry');

  -- Retries are not capped at six attempts; a dead worker's lease is recovered.
  delete from public.push_deliveries;
  insert into public.notifications(user_id,title) values(a,'Keep trying') returning id into n;
  update public.push_deliveries set attempts=40 where notification_id=n;
  assert (select count(*)=1 from public.claim_push_jobs(array[n]));
  assert (select count(*)=0 from public.claim_push_jobs(array[n])), 'leased';
  update public.push_deliveries set next_attempt_at=now()-interval '1 second' where notification_id=n;
  assert (select count(*)=1 from public.claim_push_jobs(array[n])), 'recovered';

  -- A duty in the past still leaves time to deliver.
  insert into public.notifications(user_id,title,category,metadata)
    values(a,'Late','duty_change',jsonb_build_object('duty_date',current_date-5)) returning id into n;
  assert (select expires_at>now()+interval '5 hours' from public.push_deliveries where notification_id=n);

  -- No device: visible in the inbox even with "in app" off, and sent once one connects.
  insert into public.notification_preferences(user_id,event_type,push,in_app) values(c,'general',true,false);
  insert into public.notifications(user_id,title,body) values(c,'Waiting','Body') returning id into n;
  assert n is not null, 'inbox copy kept';
  insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_key) values(c,'https://example.org/c','k','s');
  select device||job into j from public.claim_push_jobs(array[n]);
  assert j->'payload'->>'title'='Waiting' and j->>'endpoint'='https://example.org/c', 'new device receives it';
  update public.push_deliveries set state='accepted' where notification_id=n and state='sending';
  insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_key) values(c,'https://example.org/c2','k','s');
  assert (select count(*)=0 from public.claim_push_jobs(array[n])), 'not repeated on a second device';

  -- Inbox off, device present: only pushed, unless the push conclusively fails.
  insert into public.notifications(user_id,title) values(c,'Push only') returning id into n;
  assert n is null and not exists(select from public.notifications where title='Push only');
  update public.push_deliveries set state='unregistered' where payload->>'title'='Push only' and subscription_id=(select id from public.push_subscriptions where endpoint='https://example.org/c');
  assert not exists(select from public.notifications where title='Push only'), 'another device may still get it';
  update public.push_deliveries set state='failed' where payload->>'title'='Push only';
  assert (select count(*)=1 from public.notifications where title='Push only'), 'falls back to the inbox';
  assert (select count(*)=2 from public.push_deliveries where payload->>'title'='Push only'), 'without pushing again';

  -- Rotation needs the old secret and keeps the row, so queued work follows it.
  perform public.rotate_push_subscription('https://example.org/a','wrong','https://example.org/new',repeat('k',87),repeat('s',22));
  assert exists(select from public.push_subscriptions where id=dev and endpoint='https://example.org/a');
  perform public.rotate_push_subscription('https://example.org/a','secret-a','https://example.org/new',repeat('k',87),repeat('s',22));
  assert (select endpoint='https://example.org/new' from public.push_subscriptions where id=dev);

  -- Cron: registered every minute, calls the worker only when there is work.
  assert (select schedule='* * * * *' from cron.job where jobname='process-notification-queue');
  select decrypted_secret into secret from vault.decrypted_secrets where name='atcora_push_worker';
  assert public.verify_push_worker(secret) and not public.verify_push_worker('nope');
  delete from public.push_deliveries; delete from net.calls;
  update public.sync_jobs set last_run_at=now() where job_name='process-notification-queue';
  execute (select command from cron.job where jobname='process-notification-queue');
  assert not exists(select from net.calls), 'idle';
  update public.sync_jobs set last_run_at=now()-interval '31 minutes' where job_name='process-notification-queue';
  execute (select command from cron.job where jobname='process-notification-queue');
  assert (select headers->>'x-atcora-worker'=secret from net.calls), 'heartbeat run';
  perform public.claim_push_jobs();
  assert not public.notification_queue_has_due_work(), 'heartbeat recorded';

  -- Health: staff only, lists what nobody confirmed.
  insert into public.push_deliveries(notification_id,user_id,category,payload,state,expires_at,created_at)
    values(gen_random_uuid(),a,'duty_change','{}','accepted',now(),now()-interval '2 hours');
  perform set_config('request.jwt.claim.sub',sup::text,true);
  j:=public.push_health();
  assert jsonb_array_length(j->'unconfirmed')=1 and j->'unconfirmed'->0->>'recipient'='Asha';
  perform set_config('request.jwt.claim.sub',a::text,true);
  begin
    perform public.push_health();
    raise exception 'health leaked';
  exception when insufficient_privilege then null; end;
end $$;

-- What the public roles can and cannot call.
do $$
declare f text;
begin
  foreach f in array array['claim_push_jobs(uuid[])','notify_event(uuid,text,text,text,jsonb)','notification_queue_has_due_work()',
    'verify_push_worker(text)','requeue_for_new_device()','surface_undelivered_push()'] loop
    assert not has_function_privilege('anon','public.'||f,'execute') and not has_function_privilege('authenticated','public.'||f,'execute'), f;
  end loop;
  assert not has_function_privilege('anon','public.push_health()','execute');
  assert has_function_privilege('anon','public.rotate_push_subscription(text,text,text,text,text)','execute');
  assert has_function_privilege('service_role','public.notification_queue_has_due_work()','execute');
  foreach f in array array['push_deliveries','notification_dedupe','notification_failures'] loop
    assert not has_table_privilege('authenticated','public.'||f,'select'), f;
  end loop;
end $$;
rollback;
