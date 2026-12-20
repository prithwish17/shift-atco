-- Private Apps Script pushes only the fields that the legacy feeds lose.
-- Keep the signing credential out of the public app settings and web apps.
create schema if not exists atcora_sync;
revoke all on schema atcora_sync from public, anon, authenticated;
create table if not exists atcora_sync.master_key (
  singleton boolean primary key default true check (singleton),
  digest bytea not null, last_success timestamptz, counts jsonb
);
create table if not exists atcora_sync.validity (
  emp_id text primary key, instructor jsonb not null, examiner jsonb not null
);

-- The legacy daily export can put instructor dates into examiner fields.
-- Only overlay explicitly supplied dates during that import, never manual edits.
create or replace function atcora_sync.training_dates() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v atcora_sync.validity;
begin
  if new.sync_batch_id like 'training-sync-%' and new.sync_batch_id is distinct from old.sync_batch_id then
    select * into v from atcora_sync.validity where emp_id = new.emp_id;
    if found then
      new.instructor_validity := (coalesce(new.instructor_validity,'{}') - E'REMARKS\n( Such as in Genral Shift etc.)' - E'ACC+ACC(S) or \nACC(S)') || v.instructor;
      new.examiner_validity := coalesce(new.examiner_validity,'{}') || v.examiner;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists preserve_master_dates on public.employee_training_records;
create trigger preserve_master_dates before update on public.employee_training_records
for each row execute function atcora_sync.training_dates();

create or replace function public.sync_weekly_master(secret text, records jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r record; p public.profiles; t public.employee_training_records;
  birth date; doj date; details jsonb; ratings jsonb; ins jsonb; ex jsonb;
  item record; k text; dates jsonb; result jsonb;
  matched int:=0; birthdays int:=0; rejected int:=0; flags int:=0; training int:=0; profiles_changed int:=0;
begin
  perform 1 from atcora_sync.master_key where digest=sha256(convert_to(secret,'UTF8')) for update;
  if not found then raise exception 'Unauthorized' using errcode='42501'; end if;
  if jsonb_typeof(records) is distinct from 'array' or jsonb_array_length(records) not between 1 and 3000
    or (select count(distinct el->>'id') from jsonb_array_elements(records) el) <> jsonb_array_length(records)
    then raise exception 'Invalid or duplicate master rows'; end if;
  for r in select * from jsonb_to_recordset(records) as x(id text, dob date, aai date, dos date, statuses jsonb, instructor jsonb, examiner jsonb) order by id loop
    if r.id !~ '^[0-9]+$' then raise exception 'Invalid employee number'; end if;
    select * into p from public.profiles where employee_id=r.id for update;
    if found then
      matched:=matched+1;
      doj:=coalesce(r.aai,p.date_of_joining);
      if r.aai is not null and r.aai not between date '1947-01-01' and current_date then raise exception 'Invalid joining date'; end if;
      birth:=p.date_of_birth;
      if r.dob between current_date - interval '100 years' and least(current_date,doj) - interval '16 years' then
        birth:=r.dob;
      elsif r.dob is not null then rejected:=rejected+1; end if;
      details:=p.profile_details;
      if r.dos between date '1947-01-01' and current_date + interval '75 years' then
        details:=jsonb_set(coalesce(details,'{}'),'{master_dos}',to_jsonb(r.dos));
      end if;
      if birth is distinct from p.date_of_birth then birthdays:=birthdays+1; end if;
      if (birth,doj,details) is distinct from (p.date_of_birth,p.date_of_joining,p.profile_details) then
        update public.profiles set date_of_birth=birth,date_of_joining=doj,profile_details=details where id=p.id;
        profiles_changed:=profiles_changed+1;
      end if;
    end if;
    select * into t from public.employee_training_records where emp_id=r.id for update;
    if not found then continue; end if;
    ratings:=t.rating_data;
    for item in select * from jsonb_each_text(r.statuses) loop
      if item.key not in ('ADC','APP','ACC','ACC(S)','OCC','PLR') or item.value not in ('0','1') then raise exception 'Invalid rating'; end if;
      if jsonb_typeof(ratings->item.key)='object' and (ratings->item.key->>'status') is distinct from item.value then
        ratings:=jsonb_set(ratings,array[item.key,'status'],to_jsonb(item.value));
        flags:=flags+1;
      end if;
    end loop;
    ins:=coalesce(t.instructor_validity,'{}') - E'REMARKS\n( Such as in Genral Shift etc.)' - E'ACC+ACC(S) or \nACC(S)';
    ex:=coalesce(t.examiner_validity,'{}');
    foreach k in array array['instructor','examiner'] loop
      dates:=case when k='instructor' then r.instructor else r.examiner end;
      for item in select * from jsonb_each_text(dates) loop
        if item.key not in ('ADC','APP+APP(S)','ACC','ACC+ACC(S)','OCC','PLR') or item.value is null
          or item.value::date not between date '1950-01-01' and current_date + interval '25 years' then raise exception 'Invalid validity'; end if;
        dates:=jsonb_set(dates,array[item.key],to_jsonb(to_char(item.value::date,'DD-MM-YYYY')));
      end loop;
      if k='instructor' then ins:=ins || coalesce(dates,'{}'); r.instructor:=dates;
      else ex:=ex || coalesce(dates,'{}'); r.examiner:=dates; end if;
    end loop;
    if r.instructor is not null and r.examiner is not null then
      insert into atcora_sync.validity values (r.id,r.instructor,r.examiner)
      on conflict (emp_id) do update set instructor=excluded.instructor, examiner=excluded.examiner;
    end if;
    if (ratings,ins,ex) is distinct from (t.rating_data,t.instructor_validity,t.examiner_validity) then
      update public.employee_training_records set rating_data=ratings,instructor_validity=ins,examiner_validity=ex where id=t.id;
      training:=training+1;
    end if;
  end loop;
  result:=jsonb_build_object('matched',matched,'birthdays',birthdays,'invalid_birthdays',rejected,'profile_updates',profiles_changed,'status_updates',flags,'training_updates',training);
  update atcora_sync.master_key set last_success=now(), counts=result where singleton;
  return result;
end $$;
revoke all on function public.sync_weekly_master(text,jsonb) from public,authenticated;
grant execute on function public.sync_weekly_master(text,jsonb) to anon,service_role;
