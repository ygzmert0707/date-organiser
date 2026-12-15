import type { SupabaseClient } from '@supabase/supabase-js';
import type { Workspace, Idea, StoredPlan, ChatMessage, Suggestion } from '@/lib/domain';
import { recentDailySuggestions, suggestionDay } from '@/lib/daily-suggestions';
import { evaluateSuggestedDate, selectSeasonalSuggestion, selectSuggestedDate } from '@/lib/rules';
import { inferDateScale, normalizeDateScale } from '@/lib/date-scale';
import { readChatHistory } from './chat-history-store';
import { stripDateMemoryMetadata } from './date-memory';
import { planningDetailsFromHistory } from './planning-preference-review';
export async function getWorkspace(db:SupabaseClient, userId:string, pushPublicKey: string | null = null):Promise<{workspace:Workspace;workspaceId:string;memoryRevision:number;planningPreferencesStored:boolean}|null>{
 const {data:membership,error}=await db.from('members').select('workspace_id').eq('user_id',userId).maybeSingle();
 if(error)throw error;if(!membership)return null;
 const [{data:members,error:me},{data:entries,error:ee},chat]=await Promise.all([db.from('members').select('user_id,name,known_through,available_dates').eq('workspace_id',membership.workspace_id),db.from('entries').select('id,kind,data,created_at').eq('workspace_id',membership.workspace_id).neq('id',membership.workspace_id).order('created_at',{ascending:true}),readChatHistory(db,membership.workspace_id)]);
 if(me||ee)throw me||ee;
 const today=suggestionDay();const threshold=new Date(`${today}T12:00:00Z`);threshold.setUTCDate(threshold.getUTCDate()+14);const cutoff=threshold.toISOString().slice(0,10);
 const mapped=(members||[]).map(m=>({id:m.user_id,name:m.name,knownThrough:m.known_through,availableDates:m.available_dates||[]}));
 const data=(kind:string)=>(entries||[]).filter(e=>e.kind===kind).map(e=>e.data);
 const messages = [...data('message').filter(message => message?.planId != null).map(message => stripDateMemoryMetadata(message)) as ChatMessage[], ...chat.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
 const planningPreferences = chat.planningPreferences ?? (chat.memoryRevision === 0 ? planningDetailsFromHistory(messages.slice(-120), 'defaults') : {});
 const ideas=(data('idea') as Idea[]).map(idea => {
  const described = inferDateScale(idea.title) ?? (idea.durationDays > 1 ? 'large' : undefined);
  const scale = normalizeDateScale(idea.title, idea.notes, idea.scale ?? described);
  return scale && scale !== idea.scale && (scale !== 'small' || idea.scale) ? { ...idea, scale } : idea;
 });
 const plans=(data('plan') as StoredPlan[]).map(({ planRevision: _planRevision, updatedAt: _updatedAt, calendarSequence: _calendarSequence, ...plan }) => plan);
 const currentEntry = (entries ?? []).findLast(row => row.kind === 'suggestion');
 const { historyFallback, ...storedCurrent } = (currentEntry?.data ?? {}) as Suggestion & { historyFallback?: Suggestion[] };
 const current = currentEntry ? { ...storedCurrent, publishedOn: storedCurrent.publishedOn ?? suggestionDay(new Date(currentEntry.created_at)) } : null;
 const history = [...(current ? [current] : []), ...(Array.isArray(historyFallback) ? historyFallback : []),
  ...data('dismissed').filter(row => row?.historyVersion === 1 && row.suggestion).map(row => row.suggestion as Suggestion)];
 const previousSuggestions = recentDailySuggestions(history, today).filter(suggestion => suggestion.id !== current?.id);
 const ideasById = new Map(ideas.map(idea => [idea.id, idea]));
 const workspace: Workspace = {
  mode: 'live', viewerId: userId, members: mapped, ideas, plans, messages, chatThreads: chat.chatThreads, dateMemory: chat.dateMemory, planningPreferences, ideaPreferences: chat.ideaPreferences, dateDeck: chat.dateDeck,
  suggestion: current, previousSuggestions,
  availabilityNeedsUpdate: mapped.some(member => !member.knownThrough || member.knownThrough <= cutoff), pushPublicKey, today,
 };
 const undatedTrips = plans.filter(plan => {
  if (plan.date || plan.done) return false;
  const idea = plan.ideaId ? ideasById.get(plan.ideaId) : undefined;
  return (plan.scale ?? idea?.scale) === 'large';
 });
 if (undatedTrips.length) workspace.planDateSuggestions = Object.fromEntries(undatedTrips.map(plan => {
  const idea = plan.ideaId ? ideasById.get(plan.ideaId) : undefined;
  return [plan.id, evaluateSuggestedDate(workspace, {
   scale: 'large', durationDays: plan.durationDays ?? idea?.durationDays ?? 1, leadDays: idea?.leadDays ?? 0, months: idea?.months ?? [],
  }, { excludedPlanId: plan.id, allowSingleDayLarge: plan.durationDays === 1 || idea?.durationConfirmed })];
 }));
 // Check saved suggestions against the latest calendar without changing their identity.
 const withCurrentDate = (suggestion: Suggestion) => {
  const idea = suggestion.ideaId ? ideasById.get(suggestion.ideaId) : undefined;
  if (!idea) {
   const requirements = { scale: suggestion.scale, durationDays: suggestion.durationDays ?? 1, leadDays: 0, months: [] };
   return { ...suggestion, date: suggestion.origin === 'inspired' ? selectSuggestedDate(workspace, requirements) : null };
  }
  const recalculated = selectSeasonalSuggestion({ ...workspace, ideas: [idea] });
  return { ...suggestion, scale: idea.scale, durationDays: idea.durationDays, date: recalculated?.date ?? null };
 };
 if (workspace.suggestion) workspace.suggestion = withCurrentDate(workspace.suggestion);
 workspace.previousSuggestions = previousSuggestions.map(withCurrentDate);
 return {workspaceId:membership.workspace_id,workspace,memoryRevision:chat.memoryRevision,planningPreferencesStored:chat.planningPreferences !== undefined};
}
