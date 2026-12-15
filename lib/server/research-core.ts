import type { SupabaseClient } from '@supabase/supabase-js';
import { isOpenAiBillingError, type AiService } from '../ai-core';
import type { ChatMessage, PlanningPreferenceDecision, ResearchMode, Workspace } from '../domain';
import type { PlanningPreferences } from '../planning-preferences';

export type ResearchPlanningInput = { details: PlanningPreferences; messageText: string; decision?: PlanningPreferenceDecision };

// These rows never leave the server. In particular, response IDs are not client input.
type Job = { id: string; plan_id: string; status: 'starting' | 'pending' | 'failed' | 'completed'; provider_response_id: string | null; created_at: string; last_polled_at: string | null };

type ResearchDetails = { providerStatus?: 'queued' | 'in_progress'; model?: string; reasoningEffort?: string; serviceTier?: string };
// Short-lived display hints only; the provider remains the source of truth.
const details = new Map<string, { value: ResearchDetails; expires: number }>();
function detailKey(workspaceId: string, id: string) { return `${workspaceId}:${id}`; }
function getDetails(workspaceId: string, id: string): ResearchDetails | undefined {
  const key = detailKey(workspaceId, id), entry = details.get(key);
  if (!entry) return undefined;
  if (entry.expires < Date.now()) { details.delete(key); return undefined; }
  return entry.value;
}
function setDetails(workspaceId: string, id: string, value: ResearchDetails) {
  for (const [key, entry] of details) if (entry.expires < Date.now()) details.delete(key);
  if (details.size >= 500) details.delete(details.keys().next().value!);
  details.set(detailKey(workspaceId, id), {value, expires: Date.now() + 60 * 60_000});
}
function clearDetails(workspaceId: string, id: string) { details.delete(detailKey(workspaceId, id)); }

export function createResearch(options: {
  adminClient: () => SupabaseClient;
  ai: Pick<AiService, 'startPlanResearch' | 'pollPlanResearch' | 'cancelPlanResearch' | 'forgetPlanResearch'>;
}) {
  async function beginResearch(workspaceId: string, workspace: Workspace, planId: string, userText: string, researchMode: ResearchMode = 'standard', planning?: ResearchPlanningInput): Promise<'started'|'active'|'limit'|'failed'> {
  const admin = options.adminClient();
  const id = crypto.randomUUID();
  const incoming: ChatMessage = {id:crypto.randomUUID(), role:'user', authorId:workspace.viewerId, content:planning?.messageText ?? userText, planId, createdAt:new Date().toISOString(), ...(planning?.decision ? {planningPreferenceDecision:planning.decision} : {})};
  const {data, error} = await admin.rpc('reserve_research_job', {wid:workspaceId, pid:planId, jid:id, message_data:incoming});
  if (error) throw error;
  if (data === 'active' || data === 'limit') return data;
  if (data !== 'reserved') throw new Error('Unexpected research reservation result');
  try {
    const started = await options.ai.startPlanResearch({workspace, planId, messages:workspace.messages, userText, researchMode, planningDetails:planning?.details});
    const {responseId} = started;
    setDetails(workspaceId, id, {model:started.model, reasoningEffort:started.reasoningEffort, serviceTier:started.serviceTier, ...(started.status === 'queued' || started.status === 'in_progress' ? {providerStatus:started.status} : {})});
    const {data:updated, error:saveError} = await admin.from('research_jobs').update({status:'pending',provider_response_id:responseId}).eq('workspace_id',workspaceId).eq('id',id).eq('status','starting').select('id');
    if (saveError || !updated?.length) {
      // Do not delete an unpersisted provider response: it may contain a paid result.
      if (saveError) throw saveError;
      return 'failed';
    }
    return 'started';
  } catch (error) {
    console.error('Research start failed', error instanceof Error ? error.message : 'unknown');
    const {error:markError} = await admin.from('research_jobs').update({status:'failed'}).eq('workspace_id',workspaceId).eq('id',id).eq('status','starting');
    if (markError) throw markError;
    if (isOpenAiBillingError(error)) throw error;
    return 'failed';
  }
}

  async function researchJobs(workspaceId: string, poll: boolean) {
  const admin = options.adminClient();
  // A process may stop during the initial provider request. Never start another
  // generation automatically, since the provider may already have accepted it.
  const stale = new Date(Date.now()-5*60_000).toISOString();
  const {error:staleError} = await admin.from('research_jobs').update({status:'failed'}).eq('workspace_id',workspaceId).eq('status','starting').lt('created_at',stale);
  if (staleError) throw staleError;
  const columns = 'id,plan_id,status,provider_response_id,created_at,last_polled_at';
  const [active, failed] = await Promise.all([
    admin.from('research_jobs').select(columns).eq('workspace_id',workspaceId).in('status',['starting','pending']).order('created_at',{ascending:true}).limit(50),
    admin.from('research_jobs').select(columns).eq('workspace_id',workspaceId).eq('status','failed').order('created_at',{ascending:false}).limit(50),
  ]);
  if (active.error || failed.error) throw active.error || failed.error;
  const jobs = [...(active.data || []), ...(failed.data || [])] as Job[];
  if (poll) {
    const candidate = jobs.find(j => j.status === 'pending' && j.provider_response_id && (!j.last_polled_at || Date.now()-Date.parse(j.last_polled_at)>=15_000));
    if (candidate) {
      const timestamp = new Date().toISOString();
      let claim = admin.from('research_jobs').update({last_polled_at:timestamp}).eq('workspace_id',workspaceId).eq('id',candidate.id).eq('status','pending');
      claim = candidate.last_polled_at ? claim.eq('last_polled_at',candidate.last_polled_at) : claim.is('last_polled_at',null);
      const {data:claimed,error:claimError} = await claim.select('id');
      if (claimError) throw claimError;
      if (claimed?.length) {
        try {
          const result = await options.ai.pollPlanResearch(candidate.provider_response_id!);
          if (result.status === 'pending') {
            setDetails(workspaceId, candidate.id, {...getDetails(workspaceId, candidate.id), model:result.model ?? getDetails(workspaceId, candidate.id)?.model, reasoningEffort:result.reasoningEffort ?? getDetails(workspaceId, candidate.id)?.reasoningEffort, serviceTier:result.serviceTier ?? getDetails(workspaceId, candidate.id)?.serviceTier, providerStatus:result.providerStatus});
          } else if (result.status === 'cancelled') {
            const {error:e} = await admin.from('research_jobs').delete().eq('workspace_id',workspaceId).eq('id',candidate.id).eq('status','pending');
            if (e) throw e;
            candidate.status = 'completed';
            clearDetails(workspaceId, candidate.id);
          } else if (result.status === 'failed') {
            const {error:e} = await admin.from('research_jobs').update({status:'failed'}).eq('workspace_id',workspaceId).eq('id',candidate.id).eq('status','pending');
            if (e) throw e;
            candidate.status = 'failed';
            clearDetails(workspaceId, candidate.id);
          } else if (result.status === 'complete') {
            const outgoing:ChatMessage = {id:candidate.id,role:'assistant',planId:candidate.plan_id,createdAt:new Date().toISOString(),...result.reply};
            const {error:e} = await admin.from('entries').insert({id:candidate.id,workspace_id:workspaceId,kind:'message',data:outgoing});
            if (e?.code === '23505') {
              // A retry can find the message already persisted after a partial failure.
              // Replace only the matching workspace's message, never an unrelated row.
              const {data:existing,error:replaceError} = await admin.from('entries').update({data:outgoing}).eq('id',candidate.id).eq('workspace_id',workspaceId).eq('kind','message').select('id');
              if (replaceError || !existing?.length) throw replaceError || new Error('Research message ID conflict');
            } else if (e) throw e;
            const {error:finishError} = await admin.from('research_jobs').update({status:'completed'}).eq('workspace_id',workspaceId).eq('id',candidate.id).eq('status','pending');
            if (finishError) throw finishError;
            candidate.status = 'completed';
            clearDetails(workspaceId, candidate.id);
            await options.ai.forgetPlanResearch(candidate.provider_response_id!);
          }
        } catch (error) {
          // Transient polling or persistence errors leave the job retryable.
          console.error('Research poll failed',error instanceof Error ? error.message : 'unknown');
        }
      }
    }
  }
  return jobs.filter(j => j.status !== 'completed').map(j => ({id:j.id,planId:j.plan_id,status:j.status === 'failed' ? 'failed' as const : 'pending' as const,createdAt:j.created_at,canCancel:j.status === 'pending' && Boolean(j.provider_response_id),...getDetails(workspaceId, j.id)}));
}

  async function cancelResearch(workspaceId: string, jobId: string): Promise<'cancelled'|'not_found'|'finished'|'failed'> {
    const admin = options.adminClient();
    const {data, error} = await admin.from('research_jobs').select('id,status,provider_response_id').eq('workspace_id',workspaceId).eq('id',jobId).maybeSingle();
    if (error) throw error;
    if (!data) return 'not_found';
    if (data.status !== 'pending' || !data.provider_response_id) return data.status === 'starting' ? 'failed' : 'finished';
    const result = await options.ai.cancelPlanResearch(data.provider_response_id);
    if (result.status !== 'cancelled') return result.status === 'complete' ? 'finished' : 'failed';
    const {data:deleted,error:deleteError} = await admin.from('research_jobs').delete().eq('workspace_id',workspaceId).eq('id',jobId).eq('status','pending').select('id');
    if (deleteError) throw deleteError;
    if (!deleted?.length) return 'finished';
    clearDetails(workspaceId, jobId);
    return 'cancelled';
  }

  return { beginResearch, researchJobs, cancelResearch };
}
