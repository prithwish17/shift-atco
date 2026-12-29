-- Private history. Only the aggregate and the caller's own answer leave this function.
create table public.shift_roster_reports (
  id bigint generated always as identity primary key,
  duty_date date not null,
  shift text not null check (shift in ('M','A','N')),
  reporter uuid not null references auth.users(id) on delete cascade,
  reported_at timestamptz not null default now(),
  weight smallint not null check (weight between 1 and 100),
  answer text not null check (answer in ('pending','published','match','different')),
  revision text not null,
  active boolean not null default true
);
create unique index shift_report_current on public.shift_roster_reports(duty_date,shift,reporter) where active;
alter table public.shift_roster_reports enable row level security;
revoke all on public.shift_roster_reports from public, anon, authenticated;

-- Hours relative to midnight on the duty date, in IST. Freeze at submission.
create function public.shift_report_weight(s text, h numeric)
returns integer language sql immutable as $$
  select case s
    when 'M' then case when h < -24 then 5 when h < -12 then 20 when h < -7 then 50 when h < -3 then 90 else 100 end
    when 'A' then case when h < -24 then 5 when h < -6 then 20 when h < 0 then 50 when h < 7 then 70 when h < 10 then 90 else 100 end
    when 'N' then case when h < -24 then 2 when h < 0 then 10 when h < 9 then 30 when h < 12 then 60 when h < 15 then 85 else 100 end
  end
$$;

create function public.shift_verification(p_date date, p_shift text, p_seen jsonb, p_answer text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  local_now timestamp := now() at time zone 'Asia/Kolkata';
  hours numeric := extract(epoch from local_now - p_date::timestamp)/3600;
  phase text;
  member public.profiles%rowtype;
  duty text;
  eligible boolean;
  actual jsonb;
  rev text;
  mine text;
  score int;
  pubs int; credible int; negatives int; matches int; issues int;
  pub_score int; neg_score int; match_score int; issue_score int;
  state text;
  title text;
begin
  if actor is null or p_shift is null or p_shift not in ('M','A','N') or p_date is null then
    raise exception 'Invalid shift or session';
  end if;
  select * into member from public.profiles where id=actor and not coalesce(is_hidden,false);
  if not found or not exists (select from public.user_roles where user_id=actor and approved) then raise exception 'Employee profile required'; end if;
  select m.phase into phase from public.roster_month_publications m where m.month=date_trunc('month',p_date)::date;
  if hours < -48 or hours >= (case p_shift when 'M' then 13 when 'A' then 19 else 31 end)
    or (p_date >= date_trunc('month',local_now)::date and
       ((phase='first_half' and extract(day from p_date)>15) or
        (phase is null and p_date >= (date_trunc('month',local_now)+interval '1 month')::date))) then
    if p_answer is not null then raise exception 'Reporting closed'; end if;
    return null;
  end if;

  if p_answer is not null then
    perform pg_advisory_xact_lock(hashtext('shift-report:'||p_date::text||p_shift));
    perform pg_advisory_xact_lock_shared(hashtext('public.reconcile_roster'));
  end if;
  select upper(replace(trim(duty_code),' ','')) into duty from public.employee_schedules
    where employee_code=member.employee_id and duty_date=p_date;
  -- An explicit duty assignment (including double duty) supersedes team rotation.
  eligible := coalesce(case when nullif(duty,'') is null then
      public.roster_team_duty(member.current_shift::text,p_date)=p_shift
    else p_shift=any(string_to_array(duty,'+')) end,false);

  -- Compare the rendered assignments, independent of fetch order or regenerated IDs.
  -- A legacy date or incomplete client snapshot must never certify a different roster.
  select coalesce(jsonb_agg(entry order by entry),'[]'::jsonb) into actual from (
    select jsonb_build_array(r.team,r.unit,r.employee_name,r."position",r.cell_range) entry
    from public.rosters r where r.date=p_date::text and public.roster_shift_code(r.shift)=p_shift
    and (coalesce(public.roster_team_duty(r.team,p_date),p_shift)=p_shift
      or upper(r.unit||' '||r."position") ~ 'EXTRA DUTY|DUTY CHANGE|DUTY EXCHANGE')
  ) rows_for_shift;
  if p_seen is null or jsonb_typeof(p_seen)<>'array' or jsonb_array_length(actual)<>jsonb_array_length(p_seen)
    or actual<>(select coalesce(jsonb_agg(value order by value),'[]'::jsonb) from jsonb_array_elements(p_seen)) then
    return jsonb_build_object('stale',true);
  end if;
  rev := md5(actual::text);
  score := public.shift_report_weight(p_shift,hours);
  if p_answer is not null then
    if not eligible or p_answer not in ('pending','published','match','different','undo')
      or (p_answer in ('match','different') and actual='[]'::jsonb) then
      raise exception 'Report not permitted';
    end if;
    if (select count(*) from public.shift_roster_reports where reporter=actor and duty_date=p_date
        and shift=p_shift and reported_at > now()-interval '1 minute') >= 10 and p_answer <> 'undo' then
      raise exception 'Too many changes. Try again in a minute.';
    end if;
    update public.shift_roster_reports set active=false
      where duty_date=p_date and shift=p_shift and reporter=actor and active;
    if p_answer <> 'undo' then
      insert into public.shift_roster_reports(duty_date,shift,reporter,weight,answer,revision)
      values(p_date,p_shift,actor,score,p_answer,rev);
    end if;
  end if;

  -- Publication survives a changed sheet. Comparisons belong to the exact revision.
  with votes as (
    select reporter, reported_at, weight, case when revision<>rev and answer in ('match','different')
        then 'published' else answer end a
    from public.shift_roster_reports where duty_date=p_date and shift=p_shift and active
  ), evidence as (
    select *, case when a='pending' and (reported_at < now()-interval '90 minutes' or
      (select count(*) from votes n where n.a<>'pending' and n.weight>=70 and n.reported_at>v.reported_at)>=2)
      then 0 else weight end w from votes v
  )
  select max(a) filter(where reporter=actor),count(*) filter(where a<>'pending'),
    count(*) filter(where a<>'pending' and w>=70),
    count(*) filter(where a='pending' and w>=70),count(*) filter(where a='match' and w>=70),
    count(*) filter(where a='different'),
    coalesce(sum(w) filter(where a<>'pending'),0),coalesce(sum(w) filter(where a='pending'),0),
    coalesce(sum(w) filter(where a='match'),0),coalesce(sum(w) filter(where a='different'),0)
  into mine,pubs,credible,negatives,matches,issues,pub_score,neg_score,match_score,issue_score from evidence;

  state := case
    when issues>=2 and issue_score>=140 then 'outdated'
    when issues>0 then 'disputed'
    when negatives>=2 and neg_score>pub_score then 'pending'
    when neg_score>=70 and pub_score>=70 then 'conflict'
    when matches>=3 and match_score>=210 and match_score*4>=3*(match_score+issue_score) then 'verified'
    when credible>=2 then 'published'
    else 'unknown' end;

  if p_answer='different' and state='outdated' and not exists (
    select from public.cron_job_queue where edge_function_name='sync-roster'
    and payload->>'verification_date'=p_date::text and payload->>'verification_shift'=p_shift
    and (queued_at>now()-interval '10 minutes' or status in ('pending','running'))
  ) then
    title := case p_shift when 'M' then 'Morning' when 'A' then 'Afternoon' else 'Night' end;
    insert into public.cron_job_queue(job_name,edge_function_name,payload,triggered_by)
      values('roster-verification-'||lower(title),'sync-roster',
        jsonb_build_object('shift',title,'verification_date',p_date,'verification_shift',p_shift),'cron_job');
  end if;
  return jsonb_build_object('state',state,'published',pubs,'issues',issues,'mine',mine,
    'eligible',eligible,'compare',actual<>'[]'::jsonb,'prompt',hours>=case p_shift when 'M' then -6 when 'A' then 9 else 15 end);
end
$$;
revoke all on function public.shift_verification(date,text,jsonb,text) from public,anon;
grant execute on function public.shift_verification(date,text,jsonb,text) to authenticated;
