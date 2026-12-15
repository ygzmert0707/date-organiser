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

