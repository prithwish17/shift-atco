-- One compact snapshot replaces profile pagination, role batches and both
-- missing-board settings requests. Aggregate to avoid the PostgREST row cap.
create or replace function public.admin_dashboard_accounts()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role = 'admin' and approved
  ) then
    raise exception 'Approved administrator required' using errcode = '42501';
  end if;

  return (
    with missing as (
      select distinct item->>'employee_id' as employee_id
      from public.app_settings s
      cross join lateral jsonb_array_elements(
        case when s.key = 'missing_employees_data' then s.value::jsonb else '[]'::jsonb end
      ) item
      where s.key = 'missing_employees_data'
    ), roles as (
      select user_id, bool_or(approved) as approved,
        bool_or(role = 'admin') as is_admin,
        (array_agg(role order by approved desc, created_at))[1] as role
      from public.user_roles group by user_id
    ), accounts as (
      select p.id, p.employee_id, p.full_name, p.designation, p.created_at,
        r.role, coalesce(r.approved, false) as approved,
        coalesce(r.is_admin, false) as is_admin,
        m.employee_id is not null as missing,
        u.last_sign_in_at,
        case when u.id is null then 'unregistered'
          when u.banned_until > now() then
            case when u.raw_app_meta_data->>'missing_api_disabled' = 'true'
              then 'disabled' else 'restricted' end
          else 'enabled' end as login
      from public.profiles p
      left join roles r on r.user_id = p.id
      left join auth.users u on u.id = p.id
      left join missing m on m.employee_id = p.employee_id
    )
    select coalesce(jsonb_agg(a order by a.created_at desc), '[]'::jsonb) from accounts a
  );
end;
$$;
revoke all on function public.admin_dashboard_accounts() from public, anon;
grant execute on function public.admin_dashboard_accounts() to authenticated;
