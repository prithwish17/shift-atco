-- Times are IST. Keep the existing 24 hourly job IDs for run history and
-- use minute suffixes on additional jobs. All 48 use the single-flight queue.
do $$
declare
  slot record;
  local_time time;
  utc_time time;
  expr text;
  name text;
  payload jsonb;
  times time[] := '{}';
begin
  for slot in
    select shift, split_part(spec, '@', 1) as label, split_part(spec,'@',2)::time as at_ist
    from (values
      ('Morning','00h@00:00 01h@01:00 05h30@05:30 06h@06:15 06h30@06:30 06h45@06:45 07h00@07:00 07h12@07:12 07h22@07:22 07h35@07:35 07h50@07:50 18h@18:45 20h@20:30 21h@21:30 22h@22:30 23h@23:30'),
      ('Afternoon','08h@08:20 09h@09:15 10h@10:15 11h@11:20 11h45@11:45 12h@12:15 12h25@12:25 12h35@12:35 12h45@12:45 12h52@12:52 13h08@13:08 13h16@13:16 13h25@13:25 13h35@13:35 13h45@13:45 13h55@13:55'),
      ('Night','13h@13:00 14h@14:15 15h@15:15 16h@16:15 17h@17:15 18h@18:20 18h52@18:52 19h@19:00 19h10@19:10 19h20@19:20 19h30@19:30 19h45@19:45 20h@20:15 21h@21:00 22h@22:00 23h@23:50')
    ) schedule(shift,slots) cross join lateral unnest(string_to_array(slots,' ')) spec
  loop
    local_time := slot.at_ist;
    if exists (select from unnest(times) t where abs(extract(epoch from (local_time-t))) not between 420 and 85980)
      then raise exception 'Roster jobs less than seven minutes apart near %', local_time;
    end if;
    times := array_append(times,local_time);
    utc_time := local_time - interval '5 hours 30 minutes';
    expr := format('%s %s * * *',extract(minute from utc_time)::integer,extract(hour from utc_time)::integer);
    name := 'roster-' || lower(slot.shift) || '-' || slot.label;
    payload := jsonb_build_object('shift',slot.shift);
    perform cron.schedule(name, expr, format(
      'INSERT INTO public.cron_job_queue(job_name,edge_function_name,payload,triggered_by) VALUES (%L,''sync-roster'',%L::jsonb,''cron_job'');',
      name, payload::text));
    insert into public.sync_jobs(job_name,edge_function_name,cron_schedule,is_active,payload,updated_at)
      values(name,'sync-roster',expr,true,payload,now())
    on conflict(job_name) do update set cron_schedule=excluded.cron_schedule,
      edge_function_name=excluded.edge_function_name,is_active=true,payload=excluded.payload,updated_at=now();
  end loop;
  if cardinality(times) <> 48 or
    (select count(*) from cron.job where jobname like 'roster-%' and active) <> 48 or
    (select count(*) from public.sync_jobs where edge_function_name='sync-roster' and is_active) <> 48 then
    raise exception 'Expected exactly 48 scheduled roster jobs';
  end if;
end;
$$;
