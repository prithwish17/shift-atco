-- Daily IST enqueue times. Shared minutes intentionally enqueue both shifts.
-- claim_next_queue_job serializes the actual Google Sheets requests.
do $$
declare
  slot record;
  job_key text;
  expr text;
  args jsonb;
  wanted text[] := '{}';
begin
  for slot in
    select shift, hhmm, make_time(left(hhmm,2)::int, right(hhmm,2)::int, 0) - interval '5 hours 30 minutes' as utc_time
    from (values
      ('Morning',   '0500 0600 0630 0700 0730 0800 1000 1100 1200 1300 1500 1700 1800 1900 2000 2030 2100 2200 2300'),
      ('Afternoon', '0630 0730 0830 0930 1030 1130 1200 1230 1300 1330 1530 1830 1930 2030 2130 2230 2330'),
      ('Night',     '0815 0915 1015 1115 1215 1315 1415 1515 1615 1715 1755 1815 1855 1915 2015 2115')
    ) as shifts(shift, times)
    cross join lateral unnest(string_to_array(times,' ')) as times(hhmm)
  loop
    job_key := 'roster-' || lower(slot.shift) || '-' || left(slot.hhmm,2) || 'h'
      || case when right(slot.hhmm,2) = '00' then '' else right(slot.hhmm,2) end;
    wanted := array_append(wanted, job_key);
    expr := format('%s %s * * *', extract(minute from slot.utc_time)::int, extract(hour from slot.utc_time)::int);
    args := jsonb_build_object('shift',slot.shift);
    perform cron.schedule(job_key, expr, format(
      'INSERT INTO public.cron_job_queue(job_name,edge_function_name,payload,triggered_by) VALUES (%L,''sync-roster'',%L::jsonb,''cron_job'');',
      job_key, args::text));
    insert into public.sync_jobs(job_name,edge_function_name,cron_schedule,is_active,payload,updated_at)
    values(job_key,'sync-roster',expr,true,args,now())
    on conflict(job_name) do update set cron_schedule=excluded.cron_schedule,
      is_active=true,payload=excluded.payload,updated_at=now()
    where sync_jobs.edge_function_name='sync-roster';
  end loop;

  -- Retire superseded roster definitions only. Run logs and queue history stay intact.
  for job_key in select job_name from public.sync_jobs
    where edge_function_name='sync-roster' and job_name ~ '^roster-(morning|afternoon|night)-[0-9]{2}h([0-9]{2})?$'
      and not (job_name = any(wanted))
  loop
    if exists(select from cron.job where jobname=job_key) then
      perform cron.unschedule(job_key);
    end if;
    delete from public.sync_jobs where job_name=job_key and edge_function_name='sync-roster';
  end loop;

  if cardinality(wanted) <> 52 or
     (select count(*) from cron.job c join public.sync_jobs s on s.job_name=c.jobname
      where c.jobname=any(wanted) and c.active and s.is_active and c.schedule=s.cron_schedule
      and s.edge_function_name='sync-roster' and c.command like '%cron_job_queue%') <> 52 or
     (select count(*) from cron.job where active and jobname like 'roster-%') <> 52 then
    raise exception 'Expected 52 queued roster jobs';
  end if;
end;
$$;
