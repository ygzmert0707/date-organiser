-- Run once in Supabase SQL Editor, then follow the owner setup in docs/setup-for-couples.md.
begin;

create extension if not exists pgcrypto;
create table public.workspaces (id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now());
create table public.members (workspace_id uuid not null references public.workspaces on delete cascade, user_id uuid not null references auth.users on delete cascade, name text not null check (length(name) between 1 and 80), known_through date, available_dates date[] not null default '{}', primary key(workspace_id,user_id), unique(user_id));
create table public.entries (id uuid primary key, workspace_id uuid not null references public.workspaces on delete cascade, kind text not null check(kind in ('idea','plan','message','suggestion','dismissed')), data jsonb not null, created_at timestamptz not null default now());
create index entries_workspace_kind_created_idx on public.entries(workspace_id,kind,created_at);
create table public.push_subscriptions (endpoint text primary key, workspace_id uuid not null references public.workspaces on delete cascade, user_id uuid not null references auth.users on delete cascade, subscription jsonb not null, created_at timestamptz not null default now());
create index push_subscriptions_workspace_idx on public.push_subscriptions(workspace_id,user_id);
create table public.daily_usage (workspace_id uuid not null references public.workspaces on delete cascade, day date not null, kind text not null check(kind in ('ordinary','research')), count integer not null default 0, primary key(workspace_id,day,kind));
create table public.notification_log (workspace_id uuid not null references public.workspaces on delete cascade, user_id uuid not null references auth.users on delete cascade, kind text not null, sent_at timestamptz not null default now(), primary key(workspace_id,user_id,kind));
create function public.is_workspace_member(wid uuid) returns boolean language sql stable security definer set search_path = '' as $$ select exists(select 1 from public.members m where m.workspace_id=wid and m.user_id=(select auth.uid())) $$;
revoke all on function public.is_workspace_member(uuid) from public, anon, authenticated, service_role;
grant execute on function public.is_workspace_member(uuid) to authenticated;
alter table public.workspaces enable row level security;
alter table public.members enable row level security;
alter table public.entries enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.daily_usage enable row level security;
alter table public.notification_log enable row level security;
create policy workspace_read on public.workspaces for select to authenticated using ((select public.is_workspace_member(id)));
create policy member_read on public.members for select to authenticated using ((select public.is_workspace_member(workspace_id)));
create policy member_update_self on public.members for update to authenticated using (user_id=(select auth.uid()) and (select public.is_workspace_member(workspace_id))) with check (user_id=(select auth.uid()) and (select public.is_workspace_member(workspace_id)));
create policy entry_read on public.entries for select to authenticated using ((select public.is_workspace_member(workspace_id)));
create policy entry_insert on public.entries for insert to authenticated with check ((select public.is_workspace_member(workspace_id)));
create policy entry_update on public.entries for update to authenticated using ((select public.is_workspace_member(workspace_id))) with check ((select public.is_workspace_member(workspace_id)));
create policy entry_delete on public.entries for delete to authenticated using ((select public.is_workspace_member(workspace_id)));
create policy push_read_own on public.push_subscriptions for select to authenticated using (user_id=(select auth.uid()) and (select public.is_workspace_member(workspace_id)));

-- Supabase does not automatically expose tables through the Data API in new projects.
revoke all on table public.workspaces, public.members, public.entries,
  public.push_subscriptions, public.daily_usage, public.notification_log
  from public, anon, authenticated, service_role;
grant select on table public.workspaces, public.members to authenticated;
grant update (known_through, available_dates) on table public.members to authenticated;
grant select, insert, update, delete on table public.entries to authenticated;
grant select on table public.workspaces, public.members to service_role;
grant select, insert, update, delete on table public.entries, public.push_subscriptions to service_role;

-- Record usage for existing clients and research without enforcing a request quota.
create function public.consume_ai_budget(wid uuid, usage_kind text) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if usage_kind is null or usage_kind not in ('ordinary','research') then raise exception 'invalid usage kind'; end if;
  insert into public.daily_usage as u(workspace_id,day,kind,count) values(wid,(now() at time zone 'Europe/London')::date,usage_kind,1)
  on conflict(workspace_id,day,kind) do update set count=u.count+1;
  return true;
end $$;
revoke all on function public.consume_ai_budget(uuid,text) from public, anon, authenticated;
grant execute on function public.consume_ai_budget(uuid,text) to service_role;
create unique index entries_one_suggestion_per_workspace on public.entries(workspace_id) where kind='suggestion';
create function public.claim_notification(wid uuid, uid uuid, notice_kind text) returns boolean language plpgsql security definer set search_path = '' as $$
declare claimed timestamptz;
begin
 insert into public.notification_log as n(workspace_id,user_id,kind,sent_at) values(wid,uid,notice_kind,now())
 on conflict(workspace_id,user_id,kind) do update set sent_at=now() where n.sent_at < now()-interval '7 days' returning sent_at into claimed;
 return claimed is not null;
end $$;
revoke all on function public.claim_notification(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.claim_notification(uuid,uuid,text) to service_role;
create function public.set_available_day(wid uuid, chosen_day date, is_available boolean) returns void language plpgsql security invoker set search_path = '' as $$
begin
 update public.members set available_dates=case when is_available then array(select distinct d from unnest(available_dates || chosen_day) d order by d) else array_remove(available_dates,chosen_day) end where workspace_id=wid and user_id=(select auth.uid());
 if not found then raise exception 'membership missing'; end if;
end $$;
revoke all on function public.set_available_day(uuid,date,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_available_day(uuid,date,boolean) to authenticated;

-- A suggestion notification is claimed once per member and suggestion ID, without a weekly reset.
create function public.claim_suggestion_notification(wid uuid, uid uuid, suggestion_id uuid) returns boolean language plpgsql security definer set search_path = '' as $$
declare claimed timestamptz;
begin
 insert into public.notification_log(workspace_id,user_id,kind,sent_at) values(wid,uid,'suggestion:' || suggestion_id::text,now())
 on conflict(workspace_id,user_id,kind) do nothing returning sent_at into claimed;
 return claimed is not null;
end $$;
revoke all on function public.claim_suggestion_notification(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.claim_suggestion_notification(uuid,uuid,uuid) to service_role;

-- Long-running research jobs (also available as a one-time migration).
create table public.research_jobs (
 id uuid primary key,
 workspace_id uuid not null references public.workspaces on delete cascade,
 plan_id uuid not null,
 status text not null check (status in ('starting','pending','failed','completed')),
 provider_response_id text,
 created_at timestamptz not null default now(),
 last_polled_at timestamptz,
 check (status <> 'pending' or provider_response_id is not null)
);
create unique index research_jobs_one_active_plan on public.research_jobs(workspace_id,plan_id) where status in ('starting','pending');
create index research_jobs_workspace_status on public.research_jobs(workspace_id,status,created_at);
alter table public.research_jobs enable row level security;
revoke all on table public.research_jobs from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.research_jobs to service_role;

-- Reserve the plan, record usage, and persist the user's message atomically.
create function public.reserve_research_job(wid uuid, pid uuid, jid uuid, message_data jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare reserved uuid;
begin
 insert into public.research_jobs(id,workspace_id,plan_id,status)
 values(jid,wid,pid,'starting') on conflict do nothing returning id into reserved;
 if reserved is null then return 'active'; end if;
 if not public.consume_ai_budget(wid,'research') then
   delete from public.research_jobs where id=jid and workspace_id=wid;
   return 'limit';
 end if;
 delete from public.research_jobs where workspace_id=wid and plan_id=pid and status='failed' and id<>jid;
 insert into public.entries(id,workspace_id,kind,data) values ((message_data->>'id')::uuid,wid,'message',message_data);
 return 'reserved';
end $$;
revoke all on function public.reserve_research_job(uuid,uuid,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.reserve_research_job(uuid,uuid,uuid,jsonb) to service_role;

-- Partner pairing: one pending invite per workspace and service-only lifecycle RPCs.
-- Partner pairing: one pending invite per workspace and service-only lifecycle RPCs.
begin;

create table public.partner_invites (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  code_hash text not null unique
    check (code_hash ~ '^[0-9a-f]{64}$'),
  partner_email text not null
    check (partner_email = pg_catalog.lower(pg_catalog.btrim(partner_email))),
  partner_name text not null
    check (pg_catalog.length(partner_name) between 1 and 80),
  expires_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.now()
);

alter table public.partner_invites enable row level security;
revoke all on table public.partner_invites from public, anon, authenticated, service_role;

-- Provision the installation's only workspace once. The advisory lock serializes
-- first-time calls, while membership lookup makes retries safe for the attached owner.
create function public.initialize_couple(p_owner_id uuid, p_owner_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_workspace uuid;
  new_workspace uuid;
  owner_name text := pg_catalog.btrim(coalesce(p_owner_name, ''));
begin
  perform pg_catalog.pg_advisory_xact_lock(481516, 2342);

  if pg_catalog.length(owner_name) not between 1 and 80 then
    raise exception 'owner name must be between 1 and 80 characters';
  end if;

  select m.workspace_id
    into existing_workspace
    from public.members as m
   where m.user_id = p_owner_id;

  if found then
    return existing_workspace;
  end if;

  if exists (select 1 from public.workspaces) then
    raise exception 'installation already has a workspace';
  end if;

  insert into public.workspaces default values
  returning id into new_workspace;

  -- The auth.users FK validates that the owner exists.
  insert into public.members(workspace_id, user_id, name)
  values (new_workspace, p_owner_id, owner_name);

  return new_workspace;
end
$$;
revoke all on function public.initialize_couple(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.initialize_couple(uuid, text) to service_role;

-- Replace the workspace's single pending invite. Successful issue lasts 24 hours.
create function public.issue_partner_invite(
  p_owner_id uuid,
  p_partner_email text,
  p_partner_name text,
  p_code_hash text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  wid uuid;
  owner_email text;
  target_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_partner_email, '')));
  target_name text := pg_catalog.btrim(coalesce(p_partner_name, ''));
  member_count bigint;
  invite_expiry timestamptz;
begin
  -- Resolve without locking, then always lock workspace before invite state.
  select m.workspace_id into wid
    from public.members as m
   where m.user_id = p_owner_id;
  if not found then
    return null;
  end if;

  perform 1 from public.workspaces as w where w.id = wid for update;
  if not found then
    return null;
  end if;

  select count(*) into member_count
    from public.members as m
   where m.workspace_id = wid;
  if member_count <> 1 or not exists (
    select 1 from public.members as m
     where m.workspace_id = wid and m.user_id = p_owner_id
  ) then
    return null;
  end if;

  select pg_catalog.lower(pg_catalog.btrim(u.email))
    into owner_email
    from auth.users as u
   where u.id = p_owner_id;
  if owner_email is null
     or target_email = ''
     or owner_email = target_email
     or pg_catalog.length(target_name) not between 1 and 80
     or p_code_hash is null
     or p_code_hash !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  invite_expiry := pg_catalog.now() + interval '24 hours';
  begin
    insert into public.partner_invites(workspace_id, code_hash, partner_email, partner_name, expires_at)
    values (wid, p_code_hash, target_email, target_name, invite_expiry)
    on conflict (workspace_id) do update
      set code_hash = excluded.code_hash,
          partner_email = excluded.partner_email,
          partner_name = excluded.partner_name,
          expires_at = excluded.expires_at,
          created_at = pg_catalog.now();
  exception when unique_violation then
    -- A digest already used by another workspace is a conflict.
    return null;
  end;

  return invite_expiry;
end
$$;
revoke all on function public.issue_partner_invite(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.issue_partner_invite(uuid, text, text, text) to service_role;

-- Lookups reveal only a valid, unclaimed invite's normalized target email.
create function public.lookup_partner_invite(p_code_hash text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select i.partner_email
    from public.partner_invites as i
   where i.code_hash = p_code_hash
     and i.expires_at > pg_catalog.now()
$$;
revoke all on function public.lookup_partner_invite(text) from public, anon, authenticated, service_role;
grant execute on function public.lookup_partner_invite(text) to service_role;

-- Claim is serialized with invite replacement on the workspace row. Recheck the
-- hash after acquiring that lock so a concurrently regenerated code cannot be spent.
create function public.claim_partner_invite(p_code_hash text, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  wid uuid;
  locked_workspace uuid;
  invite_email text;
  invite_name text;
  invite_expiry timestamptz;
  auth_email text;
  member_count bigint;
begin
  select i.workspace_id into wid
    from public.partner_invites as i
   where i.code_hash = p_code_hash;
  if not found then
    return false;
  end if;

  select w.id into locked_workspace
    from public.workspaces as w
   where w.id = wid
   for update;
  if not found then
    return false;
  end if;

  select i.partner_email, i.partner_name, i.expires_at
    into invite_email, invite_name, invite_expiry
    from public.partner_invites as i
   where i.workspace_id = locked_workspace
     and i.code_hash = p_code_hash
   for update;
  if not found or invite_expiry <= pg_catalog.now() then
    return false;
  end if;

  select pg_catalog.lower(pg_catalog.btrim(u.email))
    into auth_email
    from auth.users as u
   where u.id = p_user_id
     and u.email_confirmed_at is not null;
  if auth_email is null or auth_email <> invite_email then
    return false;
  end if;

  select count(*) into member_count
    from public.members as m
   where m.workspace_id = locked_workspace;
  if member_count <> 1 or exists (
    select 1 from public.members as m where m.user_id = p_user_id
  ) then
    return false;
  end if;

  begin
    insert into public.members(workspace_id, user_id, name)
    values (locked_workspace, p_user_id, invite_name);
  exception when unique_violation then
    -- Covers a simultaneous claim by this user into a different workspace.
    return false;
  end;

  delete from public.partner_invites
   where workspace_id = locked_workspace
     and code_hash = p_code_hash;

  return true;
end
$$;
revoke all on function public.claim_partner_invite(text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_partner_invite(text, uuid) to service_role;

commit;
