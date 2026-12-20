-- Shared by manual and automatic imports. All comparisons and cleanup stay
-- inside one transaction, independent of the PostgREST response row limit.
create or replace function public.reconcile_roster(
  p_rows jsonb, p_shift text default null, p_target date default null
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  written integer;
  removed integer;
  swept integer := 0;
begin
  if jsonb_array_length(p_rows) is not distinct from 0 or p_rows is null then
    raise exception 'Empty roster';
  end if;
  perform pg_advisory_xact_lock(hashtext('public.reconcile_roster'));

  with incoming as materialized (
    select date, shift, team, employee_name, unit, "position", row_index, cell_range
    from jsonb_populate_recordset(null::public.rosters, p_rows)
  ), changed as (
    insert into public.rosters as r
      (date, shift, team, employee_name, unit, "position", row_index, cell_range)
    select * from incoming
    on conflict (date, shift, team, employee_name, unit, "position")
    do update set row_index = excluded.row_index, cell_range = excluded.cell_range
    where (r.row_index, r.cell_range) is distinct from (excluded.row_index, excluded.cell_range)
    returning 1
  ), stale as (
    -- Never remove an absent team's roster when its source failed.
    delete from public.rosters r using (select distinct date, shift, team from incoming) s
    where (r.date,r.shift,r.team) = (s.date,s.shift,s.team)
      and not exists (select from incoming i where
        (i.date,i.shift,i.team,i.employee_name,i.unit,i."position") =
        (r.date,r.shift,r.team,r.employee_name,r.unit,r."position"))
    returning 1
  )
  select (select count(*) from changed), (select count(*) from stale) into written, removed;

  if p_target is not null and p_shift is not null then
    delete from public.rosters r using public.v_roster_rotation_violations v
    where r.id = v.id and v.shift = p_shift
      and v.date between to_char(p_target - 7, 'YYYY-MM-DD') and to_char(p_target + 7, 'YYYY-MM-DD');
    get diagnostics swept = row_count;
  end if;
  return jsonb_build_object('written', written, 'removed', removed, 'swept', swept);
end;
$$;
revoke all on function public.reconcile_roster(jsonb,text,date) from public, anon, authenticated;
grant execute on function public.reconcile_roster(jsonb,text,date) to service_role;

-- Partial is a finished run, never a pending retry or a complete success.
alter table public.cron_job_queue drop constraint cron_job_queue_status_check;
alter table public.cron_job_queue add constraint cron_job_queue_status_check
  check (status in ('pending','running','completed','partial','failed','cancelled'));

-- Preserve project-specific notification and queue health checks.
do $$
declare
  definition text := pg_get_functiondef('public.get_cron_job_health()'::regprocedure);
begin
  if position('''partial''' in definition) = 0 then
    definition := regexp_replace(definition, 'ELSE ''healthy''\s+END AS health_status',
      'WHEN last_run_status = ''partial'' THEN ''partial'' ELSE ''healthy'' END AS health_status');
    definition := replace(definition, 's.health_status NOT IN (''failed'', ''stale'')', 's.health_status NOT IN (''failed'', ''stale'', ''partial'')');
    if position('''partial'' THEN ''partial''' in definition) = 0 then
      raise exception 'Unexpected cron health function';
    end if;
    execute definition;
  end if;
end;
$$;

do $$
declare
  routine regprocedure;
begin
  for routine in select oid::regprocedure from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'purge_old_data'
  loop
    execute replace(pg_get_functiondef(routine),
      '(''completed'', ''failed'', ''cancelled'')',
      '(''completed'', ''partial'', ''failed'', ''cancelled'')');
  end loop;
end;
$$;
