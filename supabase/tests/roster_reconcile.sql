-- Run only inside BEGIN ... ROLLBACK. Use an unused future date.
begin;
do $$
declare
  batch jsonb;
  outcome jsonb;
  bad_team text;
begin
  if exists(select from public.rosters where date between '2199-12-01' and '2199-12-20') then
    raise exception 'Test dates already in use';
  end if;
  select t from unnest(array['A','B','C']) t where public.roster_team_duty(t,date '2199-12-10') <> 'N' limit 1 into bad_team;
  select jsonb_agg(jsonb_build_object('date','2199-12-10','team',bad_team,'shift','Night',
    'employee_name','fixture'||n,'unit','Test','position','P','row_index',1,'cell_range',null))
    into batch from generate_series(1,1005) n;
  outcome := public.reconcile_roster(batch);
  if outcome->>'written' <> '1005' then raise exception 'insert %', outcome; end if;
  outcome := public.reconcile_roster(batch);
  if outcome <> '{"written":0,"removed":0,"swept":0}'::jsonb then raise exception 'unchanged %', outcome; end if;
  batch := jsonb_set(jsonb_set(batch - 0,'{0,cell_range}','"A1"'),'{1,row_index}','2');
  outcome := public.reconcile_roster(batch);
  if outcome <> '{"written":2,"removed":1,"swept":0}'::jsonb then raise exception 'diff %', outcome; end if;
  outcome := public.reconcile_roster(jsonb_build_array(jsonb_set(batch->0,'{team}','"G"')),'Night','2199-12-10');
  if outcome <> '{"written":1,"removed":0,"swept":1004}'::jsonb then raise exception 'sweep %', outcome; end if;
  update public.sync_jobs set last_run_status='partial',last_run_at=now() where job_name='roster-morning-06h';
  if not exists(select from public.get_cron_job_health() where job_name='roster-morning-06h' and health_status='partial') then
    raise exception 'Partial status not visible';
  end if;
end;
$$;
rollback;
