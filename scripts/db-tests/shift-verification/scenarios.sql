insert into auth.users select md5(i::text)::uuid from generate_series(1,6)i;
insert into profiles select id,id::text,'c',false from auth.users;
insert into user_roles select id,true from auth.users;
insert into rosters(date,shift,team,unit,employee_name,position)
values('2026-12-29','Morning','C','X','Test','A');

do $$
declare
  v jsonb;
  seen jsonb := '[["C","X","Test","A",null]]';
  d date := '2026-12-29';
begin
  assert not has_table_privilege('authenticated','shift_roster_reports','select');
  assert not has_function_privilege('anon','shift_verification(date,text,jsonb,text)','execute');
  assert shift_report_weight('M',-25)=5 and shift_report_weight('A',-25)=5;
  assert shift_report_weight('N',-1)=10 and shift_report_weight('N',15)=100;
  perform set_config('test.clock','2026-12-27 15:00',false);
  for i in 1..3 loop
    perform set_config('test.uid',md5(i::text),false);
    v := shift_verification(d,'M',seen,'match');
  end loop;
  assert v->>'state'='unknown' and v->>'published'='3' and v->>'prompt'='false';
  perform set_config('test.clock','2026-12-29 10:00',false);
  assert shift_verification(d,'M',seen)->>'state'='unknown';
  assert shift_verification(d,'A','[]')->>'eligible'='false';
  begin
    perform shift_verification(d,'A','[]','published');
    raise exception 'off-team vote accepted';
  exception when others then assert sqlerrm='Report not permitted'; end;
  insert into employee_schedules values(auth.uid()::text,d,'SL');
  assert shift_verification(d,'M',seen)->>'eligible'='false';
  update employee_schedules set duty_code='A+M';
  assert shift_verification(d,'A','[]')->>'eligible'='true';
  for i in 1..3 loop
    perform set_config('test.uid',md5(i::text),false);
    v := shift_verification(d,'M',seen,'match');
  end loop;
  assert v->>'published'='3' and v->>'state'='verified';
  assert shift_verification(d,'M',seen,'different')->>'state'='disputed';
  perform set_config('test.uid',md5('2'),false);
  assert shift_verification(d,'M',seen,'different')->>'state'='outdated';
  perform shift_verification(d,'M',seen,'different');
  assert (select count(*) from cron_job_queue)=1;
  update rosters set position='B';
  assert shift_verification(d,'M',seen,'match')->>'stale'='true';
  seen := '[["C","X","Test","B",null]]';
  v := shift_verification(d,'M',seen);
  assert v->>'state'='published' and v->>'issues'='0' and v->>'mine'='published';
  assert shift_verification(d,'M',seen,'undo')->>'published'='2';
  perform set_config('test.clock','2026-12-30 02:00',false);
  assert shift_verification(d,'M',seen) is null;
  assert shift_verification(d,'N','[]') is not null;
  perform set_config('test.clock','2026-12-30 07:00',false);
  assert shift_verification(d,'N','[]') is null;
end $$;
