-- Run against a disposable database with notification migrations installed.
begin;
do $$
declare
  u uuid:=gen_random_uuid(); other_user uuid:=gen_random_uuid();
  first_device uuid:=gen_random_uuid(); second_device uuid:=gen_random_uuid();
  test_id uuid:=gen_random_uuid(); token uuid; received timestamptz;
begin
  insert into auth.users(id) values(u),(other_user);
  perform set_config('request.jwt.claim.sub',u::text,true);
  insert into public.push_subscriptions(id,user_id,endpoint,p256dh,auth_key)
    values(first_device,u,'https://example.org/a','a','b'),(second_device,u,'https://example.org/b','a','b');
  insert into public.notifications(id,user_id,title,category,metadata)
    values(test_id,u,'Test','push_test',jsonb_build_object('device',first_device));
  assert (select count(*)=1 from public.push_deliveries where notification_id=test_id and subscription_id=first_device);
  assert not exists(select from public.claim_push_jobs(array[test_id]));
  update public.push_deliveries set next_attempt_at=now() where notification_id=test_id;
  select (job->>'receipt_token')::uuid into token from public.claim_push_jobs(array[test_id]);
  assert token is not null;
  assert not exists(select from public.claim_push_jobs(array[test_id]));
  perform public.record_push_receipt(token,false);
  select received_at into received from public.push_history(false,first_device);
  assert received is not null;
  perform public.record_push_receipt(token,true);
  assert exists(select from public.push_history(false,first_device) where opened_at is not null and received_at=received);
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  assert not exists(select from public.push_history(false));
  begin
    perform public.push_history(true);
    raise exception 'Team access leaked';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.notifications(user_id,title,category,metadata)
    values(other_user,'Test','push_test',jsonb_build_object('device',first_device));
    raise exception 'Device access leaked';
  exception when others then if sqlerrm not like 'Reconnect%' then raise; end if; end;
  insert into public.notification_preferences(user_id,event_type,push,in_app) values(u,'leave_status',true,false),(u,'general',false,true);
  insert into public.notifications(user_id,title,category) values(u,'Push only','leave_status'),(u,'Inbox only','general');
  assert not exists(select from public.notifications where user_id=u and category='leave_status');
  assert exists(select from public.notifications where user_id=u and category='general');
  assert not exists(select from public.push_deliveries where user_id=u and category='general');
  assert (select count(*)=2 from public.push_deliveries where user_id=u and category='leave_status');
  assert not exists(select from public.notification_queue where user_id=u);
end $$;
rollback;
