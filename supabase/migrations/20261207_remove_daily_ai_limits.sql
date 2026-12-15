-- Apply once to databases installed before daily AI limits were removed.
-- Keep the existing research reservation, usage records, and service-role permissions.
create or replace function public.consume_ai_budget(wid uuid, usage_kind text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if usage_kind is null or usage_kind not in ('ordinary','research') then raise exception 'invalid usage kind'; end if;
  insert into public.daily_usage as u(workspace_id,day,kind,count)
  values(wid,(now() at time zone 'Europe/London')::date,usage_kind,1)
  on conflict(workspace_id,day,kind) do update set count=u.count+1;
  return true;
end $$;
