-- Apply once to an existing deployment. Research provider identifiers are server-only.
begin;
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

-- Reserve the plan, charge the daily budget, and persist the user's message atomically.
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
commit;
