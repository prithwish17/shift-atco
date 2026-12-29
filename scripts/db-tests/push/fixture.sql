-- Minimal Supabase stand-in for the notification migrations.
create role anon; create role authenticated; create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
grant usage on schema public to anon,authenticated,service_role;
create schema auth; create schema cron; create schema vault; create schema net;
grant usage on schema auth to anon,authenticated,service_role;
create table auth.users(id uuid primary key default gen_random_uuid());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;

create table cron.job(jobid serial,jobname text unique,schedule text,command text,active boolean default true);
create function cron.schedule(n text,s text,c text) returns bigint language sql as $$
  insert into cron.job(jobname,schedule,command) values(n,s,c)
  on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid::bigint $$;
create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid=id returning true $$;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create function vault.create_secret(s text,n text) returns uuid language sql as $$
  insert into vault.decrypted_secrets values(n,s); select gen_random_uuid() $$;
create table net.calls(url text,headers jsonb);
create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$
  insert into net.calls values(url,headers); select 1::bigint $$;

create type app_role as enum('admin','supervisor','wso','employee');
create type exchange_status as enum('pending_wso','pending_supervisor','approved','rejected','cancelled','pending_partner','completed');
create table public.app_settings(key text primary key,value text);
create table public.sync_jobs(id uuid default gen_random_uuid(),job_name text unique not null,edge_function_name text not null,
  cron_schedule text not null,is_active boolean default true,last_run_at timestamptz,last_run_status text,payload jsonb,
  created_at timestamptz default now(),updated_at timestamptz default now());
create type shift_type as enum('general','a','b','c','d','e');
create table public.profiles(id uuid primary key references auth.users,full_name text,employee_id text unique,email text,
  current_shift shift_type not null default 'general');
create table public.user_roles(user_id uuid,role app_role,approved boolean);
create function public.has_role(u uuid,r app_role) returns boolean language sql stable as $$
  select exists(select from public.user_roles where user_id=u and role=r and approved) $$;
create table public.shifts(id uuid primary key default gen_random_uuid(),user_id uuid,shift_date date,duty_type text,
  schedule_status text default 'active',updated_at timestamptz,constraint shifts_user_id_shift_date_key unique(user_id,shift_date));
create table public.employee_schedules(employee_code text not null,employee_name text not null default '',duty_date date not null,
  duty_code text not null default '',duty_description text not null default '',updated_at timestamptz not null default now(),
  unique(employee_code,duty_date));
create table public.rosters(id uuid primary key default gen_random_uuid(),date text,shift text,team text,unit text,employee_name text,position text);
create table public.cron_job_queue(id uuid primary key default gen_random_uuid(),job_name text not null,edge_function_name text not null,
  payload jsonb not null default '{}',triggered_by text);
create table public.ba_test_list(id uuid primary key default gen_random_uuid(),employee_name text not null,employee_code text,
  list_type text not null default 'MAIN',test_time text,shift text,team text,test_date date not null,expires_at timestamptz not null);
create table public.duty_exchanges(id uuid primary key default gen_random_uuid(),requesting_user_id uuid,exchange_partner_id uuid,
  requesting_user_shift_id uuid,exchange_partner_shift_id uuid,duty_date date,status exchange_status default 'pending_wso',updated_at timestamptz);
create table public.duty_exchange_approvals(id uuid primary key default gen_random_uuid(),request_id uuid,approver_id uuid,
  approver_role text,sequence_order int,status text default 'pending',remarks text,action_at timestamptz);
create table public.leave_requests(id uuid primary key default gen_random_uuid(),employee_id uuid not null,employee_name text,leave_type text,
  start_date date,end_date date,status text default 'Pending WSO',supervisor_comments text,origin text not null default 'employee',superseded_by_id uuid);
create table public.ba_tests(id uuid primary key default gen_random_uuid(),test_date date,team_code text,selected_users uuid[]);
-- As live, unless a test sets test.keep_updated_at.
create function public.touch_schedule() returns trigger language plpgsql as $$ begin
  if current_setting('test.keep_updated_at',true) is distinct from 'on' then new.updated_at:=now(); end if; return new; end $$;
create trigger update_employee_schedules_updated_at before update on public.employee_schedules
  for each row execute function public.touch_schedule();
