-- Retire operational email jobs without deleting historical records or changing auth.
update public.app_settings set value='false' where key='email_system_enabled';
update public.notification_queue set status='dead_letter', last_error='Notification email disabled'
where channel='email' and status in ('pending','failed','processing');
alter table public.notification_preferences alter column email set default false;
update public.notification_preferences set email=false where email;

-- One delivery per browser. A cleared inbox item must not erase receipt history.
create table public.push_deliveries (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null,
  user_id uuid not null references auth.users on delete cascade,
  subscription_id uuid references public.push_subscriptions on delete set null,
  category text not null,
  payload jsonb not null,
  receipt_token uuid unique not null default gen_random_uuid(),
  state text not null check (state in ('queued','sending','accepted','failed','expired','unregistered','disabled')),
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  received_at timestamptz,
  opened_at timestamptz,
  last_error text,
  unique(notification_id,subscription_id)
);
alter table public.push_deliveries enable row level security;
revoke all on public.push_deliveries from public, anon, authenticated;
grant all on public.push_deliveries to service_role;
create index push_due on public.push_deliveries(next_attempt_at) where state in ('queued','sending');
create index push_recent on public.push_deliveries(user_id,created_at desc);
create index push_created on public.push_deliveries(created_at desc);
create index push_device on public.push_deliveries(subscription_id);

-- Only trusted producers may insert notifications. This also covers SQL feedback alerts.
drop policy if exists "Service role insert notifications" on public.notifications;
revoke insert on public.notifications from anon, authenticated;
create function public.queue_push_on_notification() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  kind text := coalesce(new.category,'general');
  prefs public.notification_preferences;
  target uuid;
  expiry timestamptz := now()+interval '24 hours';
  message jsonb;
  duty text := new.metadata->>'duty_date';
begin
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
  elsif kind in ('leave_status','license_expiry','license_expired','compoff_expiry','compoff_expired') then
    expiry := now()+interval '7 days';
  elsif kind in ('ope_reminder','duty_change','duty_exchange') and duty ~ '^\d{4}-\d{2}-\d{2}$' then
    expiry := least((duty::date+1)::timestamp at time zone 'Asia/Kolkata', now()+interval '7 days');
  end if;
  -- Avoid putting feedback text on a lock screen.
  message := jsonb_build_object('title',new.title,'body',case when kind='feedback'
    then 'Open Atcora to review feedback.' else new.body end,'url',new.metadata->>'url');
  if coalesce(prefs.push,true) then
    insert into public.push_deliveries(notification_id,user_id,subscription_id,category,payload,state,next_attempt_at,expires_at)
    select new.id,new.user_id,s.id,kind,message,'queued',
      now()+case when kind='push_test' then interval '10 seconds' else interval '0' end,expiry
    from public.push_subscriptions s where s.user_id=new.user_id and (kind<>'push_test' or s.id=target);
    if not found then
      if kind='push_test' then raise exception 'Reconnect this device before testing'; end if;
      insert into public.push_deliveries(notification_id,user_id,category,payload,state,expires_at)
      values(new.id,new.user_id,kind,'{}','unregistered',expiry);
    end if;
  end if;
  if prefs.in_app is false then return null; end if;
  return new;
end $$;
create trigger queue_push before insert on public.notifications
  for each row execute function public.queue_push_on_notification();

-- Lock and lease atomically. A crashed worker can be recovered after 2 minutes.
create function public.claim_push_jobs(ids uuid[] default null)
returns table(job jsonb, device jsonb)
language plpgsql security definer set search_path='' as $$
begin
  if ids is null then
    delete from public.push_deliveries where created_at<now()-interval '30 days';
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
                 when d.attempts>=6 then 'failed'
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

-- A worker running without a login can only acknowledge the opaque token in its push.
create function public.record_push_receipt(token uuid, opened boolean)
returns void language sql security definer set search_path='' as $$
  update public.push_deliveries set received_at=coalesce(received_at,now()),
    opened_at=case when opened then coalesce(opened_at,now()) else opened_at end
  where receipt_token=token and attempts>0 and (received_at is null or (opened and opened_at is null));
$$;
grant execute on function public.record_push_receipt(uuid,boolean) to anon,authenticated;

create function public.push_history(team boolean default false, device_id uuid default null)
returns table(id uuid, recipient text, category text, state text, attempts int,
  created_at timestamptz, accepted_at timestamptz, received_at timestamptz, opened_at timestamptz, last_error text)
language plpgsql stable security definer set search_path='' as $$
begin
  if team and not exists(select from public.user_roles where user_id=auth.uid()
      and approved and role in ('admin','supervisor')) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  return query select d.id,p.full_name::text,d.category,d.state,d.attempts,
    d.created_at,d.accepted_at,d.received_at,d.opened_at,d.last_error
    from public.push_deliveries d left join public.profiles p on p.id=d.user_id
    where (team or d.user_id=auth.uid()) and (device_id is null or d.subscription_id=device_id)
    order by d.created_at desc limit 100;
end $$;
revoke all on function public.push_history(boolean,uuid) from public,anon;
grant execute on function public.push_history(boolean,uuid) to authenticated;

-- A shared browser must not keep receiving alerts for the previous account.
create function public.ensure_push_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.endpoint,1));
  delete from public.push_subscriptions where endpoint=new.endpoint and user_id<>new.user_id
    and p256dh=new.p256dh and auth_key=new.auth_key;
  return new;
end $$;
create trigger ensure_push_owner before insert on public.push_subscriptions
  for each row execute function public.ensure_push_owner();
create unique index push_one_owner on public.push_subscriptions(endpoint);

-- Older installations gate the cron call on the email toggle. Check only push work.
create or replace function public.notification_queue_has_due_work() returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.push_deliveries where state in ('queued','sending')
    and next_attempt_at<=now())
    or exists(select from public.push_deliveries where created_at<now()-interval '30 days');
$$;
revoke all on function public.notification_queue_has_due_work() from public,anon,authenticated;

-- Use a purpose-specific credential. Neither the cron command nor the worker
-- request has to contain a service-role key. Plain Postgres tests have no Vault.
do $$
begin
  if to_regclass('vault.decrypted_secrets') is not null and to_regclass('cron.job') is not null then
    if not exists(select from vault.decrypted_secrets where name='atcora_push_worker') then
      perform vault.create_secret(gen_random_uuid()::text,'atcora_push_worker');
    end if;
    perform cron.schedule('process-notification-queue','*/2 * * * *',$job$
      select net.http_post(
        url:='https://ilkrqlxrqaelflslbdnx.supabase.co/functions/v1/process-notification-queue',
        headers:=jsonb_build_object('Content-Type','application/json','x-atcora-worker',
          (select decrypted_secret from vault.decrypted_secrets where name='atcora_push_worker')),
        body:='{}'::jsonb,timeout_milliseconds:=60000)
      where public.notification_queue_has_due_work();
    $job$);
  end if;
end $$;

create function public.verify_push_worker(credential text) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
  return exists(select from vault.decrypted_secrets where name='atcora_push_worker' and decrypted_secret=credential);
end $$;
revoke all on function public.verify_push_worker(text) from public,anon,authenticated;
grant execute on function public.verify_push_worker(text) to service_role;
