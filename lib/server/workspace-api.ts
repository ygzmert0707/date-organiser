import OpenAI from 'openai';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PlanChatInput, PlanChatResult } from '@/lib/ai-core';
import { CATEGORIES, type ChatMessage, type DateCard, type DateCardSource, type Idea, type Plan, type ResearchJob, type ResearchMode, type StoredPlan, type Suggestion, type Workspace } from '@/lib/domain';
import { getTonightSavedSuggestion, selectSuggestedDate, suggestDateCardDay, isSuggestedWindowAvailable } from '@/lib/rules';
import { extractDurationDays, inferDateScale, normalizeDateScale } from '@/lib/date-scale';
import { AIServiceError, isOpenAiBillingError, isTonightRequest } from '@/lib/ai-core';
import { getWorkspace } from './workspace';
import { refreshDailySuggestion } from './suggestion-history';
import { recentDailySuggestions } from '@/lib/daily-suggestions';
import { extractDateMemoryNotes, sanitizeDateMemoryNotes } from './date-memory';
import { appendChatTurn, appendDateMemoryNotes, createNewChat, resetChatMemory, changeDateDeck, finishDateDeck, removeSavedDateCard, claimDateCard, releaseDateCard, savePlanningPreferences } from './chat-history-store';
import { extractPlanningPreferences, isPlanningPreferenceNote } from '@/lib/planning-preferences';
import { planningPreferenceAnswer, reviewPlanningPreferences } from './planning-preference-review';
import type { ResearchPlanningInput } from './research-core';
import { ideaMemoryFingerprint } from './idea-memory';
import { canFinalizePlanReply } from '@/lib/planning';
import { findExistingIdea, insertIdeaOnce } from './idea-insert';
import { heartbeat } from './partner-presence';

type Classification = Pick<Idea, 'category' | 'leadDays' | 'durationDays' | 'months' | 'scale'>;
export type WorkspaceApiDependencies = {
  userClient: () => Promise<SupabaseClient>;
  adminClient: () => SupabaseClient;
  ai: {
    hasOpenAiKey: () => boolean;
    classifyIdea: (input: Pick<Idea, 'title' | 'notes'>) => Promise<Classification>;
    replyToPlanChat: (input: PlanChatInput & { research?: boolean }) => Promise<PlanChatResult>;
    suggestDateIdea?: (workspace: Workspace) => Promise<Suggestion>;
    generateDateCards?: (workspace: Workspace, source: DateCardSource, seenTitles: string[], count?: 1 | 2, retry?: boolean) => Promise<DateCard[]>;
  };
  research: {
    beginResearch: (workspaceId: string, workspace: Workspace, planId: string, userText: string, researchMode?: ResearchMode, planning?: ResearchPlanningInput) => Promise<'started' | 'active' | 'limit' | 'failed'>;
    cancelResearch: (workspaceId: string, jobId: string) => Promise<'cancelled' | 'not_found' | 'finished' | 'failed'>;
    researchJobs: (workspaceId: string, poll: boolean) => Promise<ResearchJob[]>;
  };
  pollIdeaMemory?: (db: SupabaseClient, workspaceId: string, ideas: Idea[]) => Promise<boolean>;
  pushPublicKey?: string | null;
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) =>
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value);
const id = z.string().uuid();
const text = z.string().trim().min(1).max(2000);
const cardAnswer = z.string().trim().min(1).max(450);
const dateDetails = {
  scale: z.enum(['small', 'medium', 'large']).optional(),
  durationDays: z.number().int().min(1).max(366).optional(),
};
const definedDateDetails = ({ scale, durationDays }: Pick<Plan, 'scale' | 'durationDays'>) => ({
  ...(scale ? { scale } : {}),
  ...(durationDays !== undefined ? { durationDays } : {}),
});
const dateCard = z.object({
  id, ideaId: id.nullable(), title: text, category: z.enum(CATEGORIES),
  what: cardAnswer, fit: cardAnswer, start: cardAnswer,
  model: z.string().trim().max(160).optional(),
  ...dateDetails,
});
const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('addIdea'), text, notes: z.string().max(4000).optional(), ...dateDetails }),
  z.object({ action: z.literal('generateIdea') }),
  z.object({ action: z.literal('startDateDeck'), source: z.enum(['saved', 'new']) }),
  z.object({ action: z.literal('fillDateDeck'), retry: z.boolean().optional() }),
  z.object({ action: z.literal('advanceDateDeck'), expectedCardId: id }),
  z.object({ action: z.literal('removeDateCardIdea'), expectedCardId: id }),
  z.object({ action: z.literal('previousDateCard'), expectedCardId: id }),
  z.object({ action: z.literal('loadDateCards'), source: z.enum(['saved', 'new']), seenTitles: z.array(text).max(40) }),
  z.object({ action: z.literal('saveDateCardIdea'), card: dateCard, sharedDeck: z.boolean().optional() }),
  z.object({ action: z.literal('makeDateCardPlan'), card: dateCard, date: date.nullable(), sharedDeck: z.boolean().optional(), automaticDate: z.boolean().optional(), ...dateDetails }),
  z.object({ action: z.literal('saveChatDecision'), title: text, date: date.nullable(), notes: z.string().max(4000).optional(), planId: id.optional(), ...dateDetails }),
  z.object({ action: z.literal('editPlan'), id, title: text, date: date.nullable(), notes: z.string().max(4000), ...dateDetails }),
  z.object({ action: z.literal('deletePlan'), id }),
  z.object({ action: z.literal('editCategory'), id, category: z.enum(CATEGORIES) }),
  z.object({ action: z.literal('editIdea'), id, title: text, notes: z.string().max(4000), category: z.enum(CATEGORIES), ...dateDetails }),
  z.object({ action: z.literal('deleteIdea'), id }),
  z.object({ action: z.literal('nextSuggestion'), id: id.optional() }),
  z.object({ action: z.literal('suggestDate'), id: id.optional() }),
  z.object({ action: z.literal('setDay'), date, available: z.boolean() }),
  z.object({ action: z.literal('setHorizon'), date: date.nullable() }),
  z.object({ action: z.literal('setDays'), dates: z.array(date).min(1).max(366), available: z.boolean() }),
  z.object({ action: z.literal('addPlan'), title: text, notes: z.string().max(4000).optional(), date: date.nullable(), ...dateDetails }),
  z.object({
    action: z.literal('acceptSuggestion'),
    suggestion: z.object({
      id, title: text, detail: z.string().max(4000), ideaId: id.nullable(), date: date.nullable(),
      origin: z.enum(['saved', 'inspired']),
    }),
    date: date.nullable().optional(),
    automaticDate: z.boolean().optional(),
    ...dateDetails,
  }),
  z.object({ action: z.literal('dismissSuggestion'), id }),
  z.object({ action: z.literal('completePlan'), id }),
  z.object({ action: z.literal('finishPlanning'), planId: id, messageId: id }),
  z.object({ action: z.literal('setPlanDate'), id, date: date.nullable(), automaticDate: z.boolean().optional(), ...dateDetails }),
  z.object({ action: z.literal('newChat') }),
  z.object({ action: z.literal('resetMemory') }),
  z.object({ action: z.literal('cancelResearch'), jobId: id }),
  z.object({ action: z.literal('chat'), text, planId: id.nullable().optional(), chatId: id.optional(), research: z.boolean().optional(), researchMode: z.enum(['standard', 'flex']).optional(), preferenceReviewId: id.optional() }),
  z.object({
    action: z.literal('subscribe'),
    subscription: z.object({
      endpoint: z.string().url().max(2048),
      keys: z.object({ p256dh: z.string().max(512), auth: z.string().max(512) }),
    }),
  }),
  z.object({ action: z.literal('unsubscribe'), endpoint: z.string().url().max(2048) }),
]);

const responseError = (message: string, status: number) => Response.json({ error: message }, { status });

export function createWorkspaceApi(deps: WorkspaceApiDependencies): {
  GET(): Promise<Response>;
  POST(request: Request): Promise<Response>;
} {
  const pushPublicKey = deps.pushPublicKey ?? null;

  async function session() {
    const db = await deps.userClient();
    const { data: { user }, error } = await db.auth.getUser();
    if (error || !user) return null;
    const state = await getWorkspace(db, user.id, pushPublicKey);
    return state ? { db, user, ...state } : null;
  }

  async function insert(db: SupabaseClient, workspaceId: string, kind: string, data: { id: string }) {
    const { error } = await db.from('entries').insert({ id: data.id, workspace_id: workspaceId, kind, data });
    if (error) throw error;
  }

  // A stable ID serializes new decisions for the same title across clients without a new table.
  async function decisionId(workspaceId: string, title: string, generation: number): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${workspaceId}:${normalizeTitle(title)}:${generation}`)));
    digest[6] = (digest[6] & 0x0f) | 0x50;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const hex = Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function normalizeTitle(title: string) { return title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US'); }

  async function updatePlan(db: SupabaseClient, workspaceId: string, plan: StoredPlan, changes: Partial<Plan>) {
    const calendarChanged = (['title', 'date', 'durationDays', 'ideaId'] as const).some(field => field in changes && changes[field] !== plan[field]);
    const query = db.from('entries').update({ data: { ...plan, ...changes, planRevision: crypto.randomUUID(),
      ...(calendarChanged ? { updatedAt: new Date().toISOString(), calendarSequence: (plan.calendarSequence ?? 0) + 1 } : {}),
    } })
      .eq('workspace_id', workspaceId).eq('id', plan.id).eq('kind', 'plan');
    const current = plan.planRevision
      ? query.eq('data->>planRevision', plan.planRevision)
      : query.is('data->>planRevision', null);
    const { data, error } = await current.select('id');
    if (error) throw error;
    return Boolean(data?.length);
  }

  async function changePlan(db: SupabaseClient, workspaceId: string, planId: string, changes: Partial<Plan>, keepDuration = false): Promise<'saved' | 'missing' | 'conflict'> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await db.from('entries').select('data')
        .eq('workspace_id', workspaceId).eq('id', planId).eq('kind', 'plan').maybeSingle();
      if (error) throw error;
      if (!data) return 'missing';
      const plan = data.data as StoredPlan;
      if (keepDuration && plan.durationDays !== undefined) return 'saved';
      const scoped = { ...changes };
      if (!keepDuration && ('scale' in changes || 'title' in changes || 'notes' in changes)) {
        scoped.scale = normalizeDateScale(changes.title ?? plan.title, changes.notes ?? plan.notes, changes.scale ?? plan.scale);
        if ('durationDays' in changes && scoped.scale !== 'large') scoped.durationDays = 1;
      }
      if (await updatePlan(db, workspaceId, plan, scoped)) return 'saved';
    }
    return 'conflict';
  }

  async function preserveLinkedDuration(db: SupabaseClient, workspaceId: string, workspace: Workspace, idea: Idea) {
    for (const plan of workspace.plans.filter(item => item.ideaId === idea.id && item.durationDays === undefined)) {
      if (await changePlan(db, workspaceId, plan.id, { durationDays: idea.durationDays }, true) === 'conflict') return false;
    }
    return true;
  }

  async function deleteSharedIdea(db: SupabaseClient, workspaceId: string, workspace: Workspace, ideaId: string): Promise<'deleted' | 'missing' | 'conflict'> {
    const idea = workspace.ideas.find(item => item.id === ideaId);
    if (idea && idea.durationDays > 1 && !await preserveLinkedDuration(db, workspaceId, workspace, idea)) return 'conflict';
    const { data, error } = await db.from('entries').delete().eq('workspace_id', workspaceId).eq('id', ideaId).eq('kind', 'idea').select('id');
    if (error) throw error;
    return data?.length ? 'deleted' : 'missing';
  }

  async function saveDecision(db: SupabaseClient, workspaceId: string, input: Pick<Plan, 'scale' | 'durationDays'> & {
    title: string; date: string | null; notes?: string; planId?: string; ideaId?: string; keepExistingNotes?: boolean; suggestionId?: string;
  }): Promise<'saved' | 'missing' | 'conflict'> {
    const scale = normalizeDateScale(input.title, input.notes, input.scale);
    input = { ...input, scale, ...(input.durationDays !== undefined && scale !== 'large' ? { durationDays: 1 } : {}) };
    const { suggestionId } = input;
    for (let attempt = 0; attempt < 5; attempt++) {
      const query = db.from('entries').select('data').eq('workspace_id', workspaceId).eq('kind', 'plan');
      const { data, error } = await (input.planId ? query.eq('id', input.planId) : query);
      if (error) throw error;
      const plans = (data || []).map(row => row.data as StoredPlan);
      if (suggestionId && plans.some(plan => plan.suggestionIds?.includes(suggestionId))) return 'saved';
      let match: StoredPlan | undefined;
      if (input.planId) {
        match = plans.find(plan => plan.id === input.planId);
        if (!match) return 'missing';
      } else {
        const open = plans.filter(plan => !plan.done);
        const normalized = normalizeTitle(input.title);
        const sameTitle = open.filter(plan => normalizeTitle(plan.title) === normalized && (!input.ideaId || !plan.ideaId || plan.ideaId === input.ideaId));
        const linked = input.ideaId ? open.filter(plan => plan.ideaId === input.ideaId) : [];
        const matching = linked.length ? linked : sameTitle;
        const exact = matching.filter(plan => plan.date === input.date);
        const candidates = exact.length ? exact : matching;
        if (candidates.length > 1) return 'conflict';
        match = candidates[0];
      }
      if (match) {
        const changes: Partial<Plan> = {
          title: input.planId ? input.title : match.title,
          date: input.date ?? match.date,
          notes: input.notes?.trim() && (!input.keepExistingNotes || !match.notes?.trim()) ? input.notes : match.notes,
          ...definedDateDetails({ scale: input.scale, durationDays: match.date && match.durationDays !== undefined ? match.durationDays : input.durationDays }),
          ...(input.ideaId && !match.ideaId ? { ideaId: input.ideaId } : {}),
          ...(input.suggestionId ? { suggestionIds: [...(match.suggestionIds ?? []), input.suggestionId] } : {}) };
        if (await updatePlan(db, workspaceId, match, changes)) return 'saved';
        continue;
      }
      let generation = 0;
      let newId = await decisionId(workspaceId, input.title, generation);
      while (plans.some(plan => plan.id === newId)) newId = await decisionId(workspaceId, input.title, ++generation);
      const plan: Plan = { id: newId, title: input.title, notes: input.notes?.trim() || '', date: input.date,
        done: false, createdAt: new Date().toISOString(), ...(input.ideaId ? { ideaId: input.ideaId } : {}),
        ...definedDateDetails(input),
        ...(input.suggestionId ? { suggestionIds: [input.suggestionId] } : {}) };
      const { error: insertError } = await db.from('entries').insert({ id: plan.id, workspace_id: workspaceId, kind: 'plan', data: plan });
      if (!insertError) return 'saved';
      if (insertError.code !== '23505') throw insertError;
      // Another client may have created the same decision; reread before retrying.
    }
    return 'conflict';
  }

  async function setDays(
    db: SupabaseClient,
    workspaceId: string,
    userId: string,
    dates: string[],
    available: boolean,
  ): Promise<'updated' | 'missing' | 'conflict'> {
    const selected = new Set(dates);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { data: member, error: readError } = await db.from('members')
        .select('available_dates')
        .eq('workspace_id', workspaceId)
        .eq('user_id', userId)
        .maybeSingle();
      if (readError) throw readError;
      if (!member) return 'missing';

      const previous: string[] = member.available_dates;
      const next = available
        ? [...new Set([...previous, ...selected])]
        : previous.filter((day) => !selected.has(day));

      // Match the exact array so concurrent single-day or bulk edits are not lost.
      const { data, error: updateError } = await db.from('members')
        .update({ available_dates: next.sort() })
        .eq('workspace_id', workspaceId)
        .eq('user_id', userId)
        .eq('available_dates', `{${previous.join(',')}}`)
        .select('user_id');
      if (updateError) throw updateError;
      if (data?.length) return 'updated';
    }
    return 'conflict';
  }

  async function GET(): Promise<Response> {
    try {
      const current = await session();
      if (!current) return responseError('Sign in to access your workspace.', 401);
      const [jobs] = await Promise.all([
        deps.research.researchJobs(current.workspaceId, true),
        deps.pollIdeaMemory?.(current.db, current.workspaceId, current.workspace.ideas),
        !current.planningPreferencesStored && Object.keys(current.workspace.planningPreferences ?? {}).length
          ? savePlanningPreferences(current.db, current.workspaceId, {}, current.memoryRevision, current.workspace.planningPreferences)
          : undefined,
      ]);
      const refreshed = await getWorkspace(current.db, current.user.id, pushPublicKey);
      if (refreshed && await refreshDailySuggestion(current.db, current.workspaceId, refreshed.workspace)) {
        const updated = await getWorkspace(current.db, current.user.id, pushPublicKey);
        return Response.json({ ...updated!.workspace, researchJobs: jobs });
      }
      return Response.json({ ...refreshed!.workspace, researchJobs: jobs });
    } catch {
      return responseError('Could not load your data.', 500);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const body = await request.json();
      if (body && typeof body === 'object' && body.action === 'heartbeat') {
        const db = await deps.userClient();
        const { data: { user }, error } = await db.auth.getUser();
        if (error || !user) return responseError('Sign in to access your workspace.', 401);
        const partnerOnline = await heartbeat(db, user.id, Date.now(), body.active !== false);
        if (partnerOnline === null) return responseError('Sign in to access your workspace.', 401);
        return Response.json({ partnerOnline });
      }
      const current = await session();
      if (!current) return responseError('Sign in to access your workspace.', 401);
      const parsed = action.parse(body);
      const { db, workspaceId, workspace, user, memoryRevision } = current;
      const now = new Date().toISOString();
      let generatedIdea: Workspace['generatedIdea'];
      let ideaSaveResult: Workspace['ideaSaveResult'];
      let researchCancelResult: 'cancelled' | 'finished' | undefined;

      switch (parsed.action) {
        case 'startDateDeck':
        case 'fillDateDeck':
        case 'advanceDateDeck':
        case 'previousDateCard': {
          const claimId = crypto.randomUUID();
          const change = parsed.action === 'startDateDeck' ? { type: 'start' as const, source: parsed.source } : parsed.action === 'fillDateDeck' ? { type: 'fill' as const }
            : { type: parsed.action === 'advanceDateDeck' ? 'advance' as const : 'previous' as const, expectedCardId: parsed.expectedCardId };
          const result = await changeDateDeck(db, workspaceId, change, claimId);
          if (result.conflict) return responseError('This card has changed. Refresh to see the current card.', 409);
          if (result.claimed) {
            try {
              if (!deps.ai.generateDateCards || !deps.ai.hasOpenAiKey()) {
                await finishDateDeck(db, workspaceId, claimId, null);
                return responseError('AI is not configured yet.', 503);
              }
              let source = result.source!;
              const retry = parsed.action === 'fillDateDeck' && parsed.retry === true;
              const count = retry ? 1 : result.count;
              let cards = await deps.ai.generateDateCards(workspace, source, result.seenTitles!, count, retry);
              // The saved generator returns before contacting the provider when
              // there are no eligible saved ideas. One explicit X can then get
              // a fresh batch without a second paid request.
              if (parsed.action !== 'startDateDeck' && source === 'saved' && !cards.length) {
                source = 'new';
                cards = await deps.ai.generateDateCards(workspace, source, result.seenTitles!, count, retry);
              }
              await finishDateDeck(db, workspaceId, claimId, cards, source);
            } catch (error) {
              await finishDateDeck(db, workspaceId, claimId, null);
              if (isOpenAiBillingError(error)) throw error;
              if (error instanceof OpenAI.APIConnectionTimeoutError) {
                console.warn('Date Cards request timed out');
                return responseError('The card request timed out. Try again.', 503);
              }
              if (error instanceof AIServiceError) {
                console.warn('Date Cards fill failed', error.code);
                if (error.code === 'AI_INCOMPLETE') return responseError('The AI did not finish writing the card. Try again.', 503);
                if (error.code === 'AI_INVALID_OUTPUT') return responseError('The AI did not return a usable new card. Try again.', 503);
              } else if (error instanceof OpenAI.APIError) {
                console.warn('Date Cards provider request failed', { status: error.status, code: error.code });
              }
              return responseError('Could not load date cards. Please try again.', 503);
            }
          }
          break;
        }
        case 'loadDateCards': {
          if (!deps.ai.generateDateCards || !deps.ai.hasOpenAiKey()) return responseError('AI is not configured yet.', 503);
          const dateCards = await deps.ai.generateDateCards(workspace, parsed.source, parsed.seenTitles);
          return Response.json({ ...workspace, dateCards });
        }
        case 'removeDateCardIdea': {
          const deck = workspace.dateDeck;
          const card = deck?.cards[deck.index];
          if (card?.id !== parsed.expectedCardId || !card.ideaId) return responseError('This saved card has changed. Refresh to see the current card.', 409);
          const claimId = await claimDateCard(db, workspaceId, card, crypto.randomUUID(), true, true);
          if (!claimId) return responseError('This card has already changed or is being saved. Refresh to see the current card.', 409);
          if (await deleteSharedIdea(db, workspaceId, workspace, card.ideaId) === 'conflict') return responseError('A linked plan changed. Try deleting the idea again.', 409);
          await removeSavedDateCard(db, workspaceId, card, claimId, card.ideaId);
          break;
        }
        case 'saveDateCardIdea':
        case 'makeDateCardPlan': {
          const { card } = parsed;
          const linked = card.ideaId ? workspace.ideas.find(idea => idea.id === card.ideaId) : undefined;
          if (card.ideaId && !linked) return responseError('This idea was removed. Choose another card.', 409);
          const sameIdea = linked ?? await findExistingIdea(db, workspaceId, card.title);
          const title = sameIdea?.title ?? card.title;
          const notes = [card.what, card.start].join('\n\n');
          const cardScale = normalizeDateScale(title, notes, sameIdea?.scale ?? card.scale ?? inferDateScale(title));
          const cardDetails = definedDateDetails({
            scale: cardScale,
            durationDays: cardScale === 'large' ? sameIdea?.durationDays ?? card.durationDays ?? extractDurationDays(title) : 1,
          });
          if (parsed.action === 'makeDateCardPlan' && parsed.automaticDate && (
            parsed.date !== suggestDateCardDay(workspace, { ...card, ...cardDetails }) ||
            Boolean(parsed.date && parsed.durationDays !== undefined && parsed.durationDays !== (cardDetails.durationDays ?? 1))
          )) {
            return responseError((cardDetails.durationDays ?? 1) > 1
              ? 'The suggested dates changed. Review them before saving.'
              : 'The suggested day changed. Review the updated day before saving.', 409);
          }
          if (parsed.action === 'makeDateCardPlan' && parsed.date && parsed.date < workspace.today) return responseError('Choose today or a future date.', 400);
          const cardClaimId = crypto.randomUUID();
          if (!await claimDateCard(db, workspaceId, card, cardClaimId, parsed.sharedDeck === true)) return responseError('This card has already changed or is being saved. Refresh to see the current card.', 409);
          if (parsed.action === 'makeDateCardPlan') {
            const result = await saveDecision(db, workspaceId, {
              title, date: parsed.date, notes, ideaId: sameIdea?.id, keepExistingNotes: true,
              ...cardDetails, ...definedDateDetails(parsed),
            });
            if (result !== 'saved') {
              await releaseDateCard(db, workspaceId, card.id, cardClaimId);
              return responseError('Matching plans changed or are ambiguous. Please refresh and choose a plan.', 409);
            }
            await removeSavedDateCard(db, workspaceId, card, cardClaimId);
            break;
          }
          const idea: Idea = { id: crypto.randomUUID(), title, notes, category: card.category, leadDays: 0,
            ...cardDetails, durationDays: cardDetails.durationDays ?? 1, months: [], createdAt: now,
            ...(cardDetails.scale === 'large' && (sameIdea?.durationConfirmed || (!sameIdea && card.durationDays !== undefined)) ? { durationConfirmed: true } : {}) };
          ideaSaveResult = (await insertIdeaOnce({ db, workspaceId, idea })).outcome;
          await removeSavedDateCard(db, workspaceId, card, cardClaimId);
          break;
        }
        case 'addIdea': {
          const existing = await findExistingIdea(db, workspaceId, parsed.text);
          const ideaText = [parsed.text, parsed.notes].filter(Boolean).join(' ');
          let classification: Classification = existing ? { category: existing.category, leadDays: existing.leadDays, durationDays: existing.durationDays, months: existing.months, scale: existing.scale } : { category: 'Other', leadDays: 0, durationDays: extractDurationDays(ideaText) ?? 1, months: [] };
          let hasDuration = existing?.durationConfirmed || parsed.durationDays !== undefined || extractDurationDays(ideaText) !== undefined;
          if (!existing && deps.ai.hasOpenAiKey()) {
            try {
              classification = await deps.ai.classifyIdea({ title: parsed.text, notes: parsed.notes || '' });
              hasDuration = true;
            }
            catch { /* Preserve the idea even if classification is unavailable. */ }
          }
          const scale = normalizeDateScale(parsed.text, parsed.notes, parsed.scale ?? classification.scale ?? inferDateScale(ideaText));
          const idea: Idea = { id: crypto.randomUUID(), title: parsed.text, notes: parsed.notes || '', createdAt: now, ...classification,
            ...definedDateDetails({ scale, durationDays: scale === 'large' ? parsed.durationDays ?? extractDurationDays(ideaText) ?? classification.durationDays : 1 }),
            ...(scale === 'large' && hasDuration ? { durationConfirmed: true } : {}) };
          ideaSaveResult = (await insertIdeaOnce({ db, workspaceId, idea })).outcome === 'created' ? 'created' : 'existing';
          break;
        }
        case 'generateIdea': {
          if (!deps.ai.suggestDateIdea || !deps.ai.hasOpenAiKey()) return responseError('AI is not configured yet.', 503);
          try {
            const suggestion = await deps.ai.suggestDateIdea(workspace);
            const title = typeof suggestion?.title === 'string' ? suggestion.title.trim().slice(0, 200) : '';
            const notes = typeof suggestion?.detail === 'string' ? suggestion.detail.trim().slice(0, 2000) : '';
            if (!title || !notes) throw new Error('AI returned an invalid date idea.');
            generatedIdea = { title, notes, ...definedDateDetails(suggestion), ...(suggestion.model ? { model: suggestion.model } : {}) };
          } catch (error) {
            if (isOpenAiBillingError(error)) throw error;
            return responseError('Could not create a date idea right now. Please try again.', 503);
          }
          break;
        }
        case 'saveChatDecision': {
          const result = await saveDecision(db, workspaceId, parsed);
          if (result === 'missing') return responseError('Plan not found.', 404);
          if (result === 'conflict') return responseError('Matching plans changed or are ambiguous. Please refresh and choose a plan.', 409);
          break;
        }
        case 'deletePlan': {
          const { data, error } = await db.from('entries').delete().eq('workspace_id', workspaceId).eq('id', parsed.id).eq('kind', 'plan').select('id');
          if (error) throw error;
          if (!data?.length) return responseError('Plan not found.', 404);
          break;
        }
        case 'editCategory': {
          const item = workspace.ideas.find((idea) => idea.id === parsed.id);
          if (!item) return responseError('Idea not found.', 404);
          const { error } = await db.from('entries').update({ data: { ...item, category: parsed.category, updatedAt: now } })
            .eq('workspace_id', workspaceId).eq('id', parsed.id).eq('kind', 'idea');
          if (error) throw error;
          break;
        }
        case 'editIdea': {
          const item = workspace.ideas.find((idea) => idea.id === parsed.id);
          if (!item) return responseError('Idea not found.', 404);
          const scale = normalizeDateScale(parsed.title, parsed.notes, parsed.scale ?? item.scale);
          const durationDays = scale === 'large' ? parsed.durationDays ?? item.durationDays : 1;
          if (durationDays !== item.durationDays && !await preserveLinkedDuration(db, workspaceId, workspace, item)) {
            return responseError('A linked plan changed. Try editing the idea again.', 409);
          }
          const { data, error } = await db.from('entries').update({ data: { ...item, title: parsed.title, notes: parsed.notes, category: parsed.category, scale, durationDays,
            ...(scale === 'large' && parsed.durationDays !== undefined ? { durationConfirmed: true } : { durationConfirmed: undefined }), updatedAt: now } })
            .eq('workspace_id', workspaceId).eq('id', parsed.id).eq('kind', 'idea').select('id');
          if (error) throw error;
          if (!data?.length) return responseError('Idea no longer exists.', 409);
          break;
        }
        case 'deleteIdea': {
          const result = await deleteSharedIdea(db, workspaceId, workspace, parsed.id);
          if (result === 'conflict') return responseError('A linked plan changed. Try deleting the idea again.', 409);
          if (result === 'missing') return responseError('Idea not found.', 404);
          break;
        }
        case 'nextSuggestion':
        case 'suggestDate':
        case 'dismissSuggestion':
          return responseError('Daily suggestions update once a day. Open Date Cards to browse more ideas.', 409);
        case 'setDay': {
          const { error } = await db.rpc('set_available_day', { wid: workspaceId, chosen_day: parsed.date, is_available: parsed.available });
          if (error) throw error;
          break;
        }
        case 'setDays': {
          const result = await setDays(db, workspaceId, user.id, parsed.dates, parsed.available);
          if (result === 'missing') return responseError('Workspace membership not found.', 404);
          if (result === 'conflict') return responseError('Availability changed repeatedly. Please try again.', 409);
          break;
        }
        case 'setHorizon': {
          const { error } = await db.from('members').update({ known_through: parsed.date }).eq('workspace_id', workspaceId).eq('user_id', user.id);
          if (error) throw error;
          break;
        }
        case 'addPlan': {
          const scale = normalizeDateScale(parsed.title, parsed.notes, parsed.scale ?? inferDateScale(parsed.title));
          const plan: Plan = { id: crypto.randomUUID(), title: parsed.title, notes: parsed.notes || '', date: parsed.date, done: false, createdAt: now,
            ...definedDateDetails({ scale, durationDays: scale === 'large' ? parsed.durationDays ?? extractDurationDays(parsed.title) : parsed.durationDays !== undefined ? 1 : undefined }) };
          await insert(db, workspaceId, 'plan', plan);
          break;
        }
        case 'acceptSuggestion': {
          const candidates = [...(workspace.suggestion ? [workspace.suggestion] : []), ...(workspace.previousSuggestions ?? [])];
          const daily = recentDailySuggestions(candidates, workspace.today).find(item => item.id === parsed.suggestion.id);
          const fromChat = workspace.messages.find(message => message.role === 'assistant' && message.suggestion?.id === parsed.suggestion.id)?.suggestion;
          const existing = daily || fromChat;
          if (!existing) return responseError('This suggestion is no longer available.', 409);
          const idea = workspace.ideas.find(idea => idea.id === existing.ideaId);
          const suggestedDate = daily || !existing.date ? existing.date : existing.fixedDate
            ? (isSuggestedWindowAvailable(workspace, existing.date, existing.durationDays ?? 1) ? existing.date : null)
            : selectSuggestedDate(workspace, idea ?? {
            scale: existing.scale, durationDays: existing.durationDays ?? 1, leadDays: 0, months: [],
          }, { allowSingleDayLarge: idea ? idea.durationConfirmed : existing.durationDays === 1 });
          const suggestedDuration = idea?.durationDays ?? existing.durationDays ?? 1;
          if (parsed.automaticDate && (
            parsed.date !== suggestedDate ||
            Boolean(parsed.date && parsed.durationDays !== undefined && parsed.durationDays !== suggestedDuration)
          )) return responseError('The suggested date changed. Review it before saving.', 409);
          const result = await saveDecision(db, workspaceId, {
            title: existing.title,
            date: parsed.date === undefined ? existing.date : parsed.date,
            notes: existing.detail,
            ideaId: idea?.id,
            ...definedDateDetails({ scale: parsed.scale ?? idea?.scale ?? existing.scale, durationDays: parsed.durationDays ?? idea?.durationDays ?? existing.durationDays }),
            keepExistingNotes: true,
            ...(daily ? { suggestionId: daily.id } : {}),
          });
          if (result !== 'saved') return responseError('Matching plans changed or are ambiguous. Please refresh and choose a plan.', 409);
          break;
        }
        case 'editPlan':
        case 'setPlanDate':
        case 'completePlan': {
          if (parsed.action === 'setPlanDate' && parsed.automaticDate && (!parsed.date || parsed.date !== workspace.planDateSuggestions?.[parsed.id]?.date)) {
            return responseError('The suggested dates changed. Review them before saving.', 409);
          }
          let changes: Partial<Plan> = { done: true };
          if (parsed.action === 'setPlanDate') changes = { date: parsed.date, ...definedDateDetails(parsed) };
          if (parsed.action === 'editPlan') {
            const previous = workspace.plans.find(plan => plan.id === parsed.id);
            const linked = workspace.ideas.find(idea => idea.id === previous?.ideaId);
            const scale = normalizeDateScale(parsed.title, parsed.notes, parsed.scale ?? previous?.scale ?? linked?.scale);
            const previousDuration = previous?.durationDays ?? linked?.durationDays ?? 1;
            const preserveRange = scale !== 'large' && previousDuration > 1 && parsed.durationDays === previousDuration;
            const durationDays = parsed.durationDays !== undefined && scale !== 'large' && !preserveRange ? 1 : parsed.durationDays;
            changes = { title: parsed.title, notes: parsed.notes, date: parsed.date,
              ...definedDateDetails({ scale: parsed.scale === undefined ? undefined : scale, durationDays }) };
          }
          const result = await changePlan(db, workspaceId, parsed.id, changes);
          if (result === 'missing') return responseError('Plan not found.', 404);
          if (result === 'conflict') return responseError('Plan changed repeatedly. Please try again.', 409);
          break;
        }
        case 'finishPlanning': {
          const { data, error } = await db.from('entries').select('data')
            .eq('workspace_id', workspaceId).eq('kind', 'message').eq('id', parsed.messageId).maybeSingle();
          if (error) throw error;
          const message = data?.data as ChatMessage | undefined;
          if (!message || message.id !== parsed.messageId || message.planId !== parsed.planId) {
            return responseError('Plan reply not found.', 404);
          }
          if (!canFinalizePlanReply(message)) return responseError('Choose a completed plan reply to save.', 400);
          const finalizedPlan = { messageId: message.id, content: message.content,
            ...(message.sources?.length ? { sources: message.sources } : {}), ...(message.model ? { model: message.model } : {}) };
          const result = await changePlan(db, workspaceId, parsed.planId, { finalizedPlan });
          if (result === 'missing') return responseError('Plan not found.', 404);
          if (result === 'conflict') return responseError('Plan changed repeatedly. Please try again.', 409);
          break;
        }
        case 'newChat': {
          await createNewChat(db, workspaceId);
          break;
        }
        case 'resetMemory': {
          await resetChatMemory(db, workspaceId, await ideaMemoryFingerprint(workspace.ideas, workspace.plans));
          break;
        }
        case 'cancelResearch': {
          const result = await deps.research.cancelResearch(workspaceId, parsed.jobId);
          if (result === 'not_found') return responseError('Research was not found in this space.', 404);
          if (result === 'failed') return responseError('OpenAI did not confirm that research stopped. Please try again.', 409);
          researchCancelResult = result;
          break;
        }
        case 'chat': {
          if (parsed.planId && parsed.chatId) return responseError('Choose a chat or a plan before sending.', 400);
          if (parsed.researchMode && !parsed.research) return responseError('Turn on live research before choosing a research mode.', 400);
          const planId = parsed.planId ?? null;
          const chatId = parsed.chatId ?? workspace.chatThreads?.[0]?.id ?? workspaceId;
          const chatRemoved = () => responseError('This chat was removed from your history. Open another chat to continue.', 409);
          if (!planId && !workspace.chatThreads?.some(thread => thread.id === chatId)) return chatRemoved();
          if (parsed.planId && !workspace.plans.some((plan) => plan.id === parsed.planId)) return responseError('Plan not found.', 404);
          if (parsed.research && !parsed.planId) return responseError('Create a plan before starting research.', 400);
          const messages = workspace.messages.filter(message => planId ? message.planId === planId : message.chatId === chatId);
          const previousMessage = messages.at(-1);
          const assistant = previousMessage?.role === 'assistant' ? previousMessage : undefined;
          const pendingReview = assistant?.planningPreferenceReview;
          if (parsed.preferenceReviewId && (!pendingReview || assistant?.id !== parsed.preferenceReviewId)) {
            return responseError('The preference check has changed. Read the latest message before replying.', 409);
          }
          const extracted = pendingReview && planningPreferenceAnswer(parsed.text) ? { defaults: {}, current: {} }
            : extractPlanningPreferences(parsed.text, { previousQuestion: assistant?.content, review: pendingReview?.values });
          const priorPreferences = workspace.planningPreferences ?? {};
          const preferences = Object.keys(extracted.defaults).length || (!current.planningPreferencesStored && Object.keys(priorPreferences).length)
            ? await savePlanningPreferences(db, workspaceId, extracted.defaults, memoryRevision, priorPreferences)
            : priorPreferences;
          const reviewed = reviewPlanningPreferences({ text: parsed.text, messages, preferences, supplied: extracted.current, memoryRevision, planId,
            researchMode: parsed.research ? parsed.researchMode ?? 'standard' : undefined });
          const planNotes = planId ? extractDateMemoryNotes(parsed.text, assistant?.content) : [];
          const noAiNeeded = Boolean(reviewed.reply) || (!reviewed.researchMode && !planId && isTonightRequest(reviewed.userText) && Boolean(getTonightSavedSuggestion(workspace)));
          if (!noAiNeeded && !deps.ai.hasOpenAiKey()) return responseError('AI is not configured yet.', 503);
          if (!reviewed.reply && reviewed.researchMode && planId) {
            const result = await deps.research.beginResearch(workspaceId, workspace, planId, reviewed.userText, reviewed.researchMode, {
              details: reviewed.details, decision: reviewed.decision, messageText: parsed.text,
            });
            if (result === 'active') return responseError('Research is already running for this plan.', 409);
            if (result === 'limit') return responseError('This space still has the old research limit. The space owner can copy the AI limits migration from Setup and run it in the Supabase SQL Editor.', 429);
            await appendDateMemoryNotes(db, workspaceId, planNotes, memoryRevision);
            break;
          }
          const reply: PlanChatResult & Pick<ChatMessage, 'planningPreferenceReview'> = reviewed.reply ?? await deps.ai.replyToPlanChat({
            workspace,
            planId,
            messages,
            userText: reviewed.userText,
            planningDetails: reviewed.details,
          });
          const memoryNotes = !planId ? sanitizeDateMemoryNotes(reply.memoryNotes, parsed.text).filter(note => !isPlanningPreferenceNote(note)) : [];
          const incoming: ChatMessage = {
            id: crypto.randomUUID(), role: 'user', authorId: user.id, content: parsed.text, planId, createdAt: now,
            ...(reviewed.decision ? { planningPreferenceDecision: reviewed.decision } : {}),
          };
          const { memoryNotes: _memoryNotes, newSuggestion, suggestion, ...publicReply } = reply;
          const chatSuggestion = suggestion || (newSuggestion ? {
            id: crypto.randomUUID(), title: newSuggestion.title, detail: newSuggestion.detail,
            ...definedDateDetails(newSuggestion),
            ...(newSuggestion.fixedStart ? { fixedDate: true } : {}),
            ideaId: null, date: newSuggestion.dateOpen ? null : newSuggestion.fixedStart ?? selectSuggestedDate(workspace, {
              scale: newSuggestion.scale, durationDays: newSuggestion.durationDays ?? 1, leadDays: 0, months: [],
            }, { allowSingleDayLarge: newSuggestion.durationDays === 1 }), origin: 'inspired' as const,
            ...(publicReply.model ? { model: publicReply.model } : {}),
          } : undefined);
          const outgoing: ChatMessage = {
            id: crypto.randomUUID(), role: 'assistant', planId, createdAt: new Date().toISOString(),
            ...publicReply, ...(planId && reviewed.reply ? { planningReady: false } : {}),
            ...(chatSuggestion ? { suggestion: chatSuggestion } : {}),
          };
          if (planId) {
            await insert(db, workspaceId, 'message', incoming);
            await insert(db, workspaceId, 'message', outgoing);
            await appendDateMemoryNotes(db, workspaceId, planNotes, memoryRevision);
          } else if (await appendChatTurn(db, workspaceId, chatId, incoming, outgoing, memoryNotes, memoryRevision) === 'missing') {
            return chatRemoved();
          }
          break;
        }
        case 'subscribe': {
          const endpoint = new URL(parsed.subscription.endpoint);
          if (endpoint.protocol !== 'https:' || !['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']
            .some((host) => endpoint.hostname === host || endpoint.hostname.endsWith(`.${host}`))) {
            return responseError('This notification provider is not supported.', 400);
          }
          const { error } = await deps.adminClient().from('push_subscriptions').upsert({
            endpoint: parsed.subscription.endpoint,
            subscription: parsed.subscription,
            user_id: user.id,
            workspace_id: workspaceId,
          });
          if (error) throw error;
          break;
        }
        case 'unsubscribe': {
          const { error } = await deps.adminClient().from('push_subscriptions').delete().eq('user_id', user.id).eq('endpoint', parsed.endpoint);
          if (error) throw error;
          break;
        }
      }

      let refreshed = await getWorkspace(db, user.id, pushPublicKey);
      if (parsed.action === 'addIdea' && refreshed && await refreshDailySuggestion(db, workspaceId, refreshed.workspace)) {
        refreshed = await getWorkspace(db, user.id, pushPublicKey);
      }
      return Response.json({ ...refreshed!.workspace, ...(generatedIdea ? { generatedIdea } : {}), ...(ideaSaveResult ? { ideaSaveResult } : {}),
        ...(researchCancelResult ? { researchCancelResult } : {}), researchJobs: await deps.research.researchJobs(workspaceId, false) });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) return responseError('Invalid request.', 400);
      if (isOpenAiBillingError(error)) return responseError('OpenAI could not accept the request because of a spending limit or exhausted credits. Check billing for the linked OpenAI project.', 429);
      console.error('Workspace operation failed', error instanceof Error ? error.message : 'unknown');
      return responseError('Something went wrong. Please try again.', 500);
    }
  }

  return { GET, POST };
}
