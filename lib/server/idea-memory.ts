import OpenAI from 'openai';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Idea, Plan } from '../domain';
import { getWorkspace } from './workspace';
import {
  claimIdeaMemoryJob,
  finishIdeaMemoryJob,
  readIdeaMemoryState,
  setIdeaMemoryResponseId,
} from './chat-history-store';

const MAX_IDEAS = 30;
const MAX_DECISIONS = 15;
const MINUTE = 60_000;
const responseSchema = {
  type: 'object', additionalProperties: false,
  properties: { preferences: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 180 }, maxItems: 8 } },
  required: ['preferences'],
} as const;
const Preferences = z.object({ preferences: z.array(z.string().trim().min(1).max(180)).max(8) }).strict();

export type IdeaMemorySnapshot = {
  memoryGeneration: number;
  ideaPreferences: string[];
  lastAnalyzedFingerprint?: string;
  lastStartedAt?: string;
  lastManualRunId?: string;
  usedManualRunIds?: string[];
  analysisJob?: { claimId: string; responseId?: string; fingerprint: string; startedAt: string; manualRunId?: string };
};

export type IdeaMemoryStore = {
  read(workspaceId: string): Promise<IdeaMemorySnapshot>;
  claim(workspaceId: string, generation: number, claim: { claimId: string; fingerprint: string; startedAt: string; manualRunId?: string }): Promise<boolean>;
  setResponseId(workspaceId: string, generation: number, claimId: string, responseId: string): Promise<boolean>;
  finish(workspaceId: string, generation: number, claimId: string, responseId: string | null, fingerprint: string, notes: string[] | null): Promise<boolean>;
};

export type IdeaMemoryResponses = Pick<OpenAI['responses'], 'create' | 'retrieve' | 'cancel'>;

export type IdeaMemoryResult = 'unchanged' | 'claimed' | 'started' | 'pending' | 'completed' | 'failed' | 'stale';

const latestIdeas = (ideas: Idea[]) => ideas
  .slice()
  .sort((a, b) => (a.updatedAt ?? a.createdAt).localeCompare(b.updatedAt ?? b.createdAt) || a.id.localeCompare(b.id))
  .slice(-MAX_IDEAS)
  .map(idea => ({
    id: idea.id.slice(0, 80), title: idea.title.trim().slice(0, 140),
    notes: idea.notes.trim().slice(0, 240), category: idea.category,
  }));

/** Plans are saved decisions. Dates, notes and IDs are intentionally not part of this snapshot. */
const latestDecisions = (plans: Plan[] = []) => plans
  .slice()
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  .slice(-MAX_DECISIONS)
  .map(plan => ({ id: plan.id, ideaId: plan.ideaId, title: plan.title.trim().slice(0, 140), done: plan.done }))
  .filter(plan => plan.title.length > 0 && !isSensitiveText(plan.title));

function snapshot(ideas: Idea[], plans: Plan[] = []) {
  const decisions = latestDecisions(plans);
  const linkedIdeaIds = new Set(decisions.map(decision => decision.ideaId).filter((id): id is string => !!id));
  const savedIdeas = latestIdeas(ideas).filter(idea => !linkedIdeaIds.has(idea.id));
  return { savedIdeas, decisions: decisions.map(({ title, done }) => ({ title, done })) };
}

async function fingerprintForSnapshot(ideas: Idea[], savedIdeas: ReturnType<typeof latestIdeas>, decisions: { title: string; done: boolean }[]): Promise<string> {
  // Keep the pre-decision fingerprint stable for installations with no eligible decisions.
  // Once decisions exist, fingerprint only the fields that are actually sent to the provider.
  const providerIdeas = savedIdeas.filter(idea => !isSensitiveText(idea.title) && !isSensitiveText(idea.notes));
  const fingerprintInput = decisions.length === 0 ? latestIdeas(ideas) : { savedIdeas: providerIdeas, decisions };
  const bytes = new TextEncoder().encode(JSON.stringify(fingerprintInput));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function isSensitiveText(value: string): boolean {
  return /https?:\/\/|www\.|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\+?\d[\d ().-]{7,}\d)|password|passcode|one[- ]time code|\botp\b|\bpin\b|api[_ -]?key|secret|token|\bssn\b|\bpassport\b|account number/i.test(value);
}

export async function ideaMemoryFingerprint(ideas: Idea[], plans?: Plan[]): Promise<string> {
  const { savedIdeas, decisions } = snapshot(ideas, plans);
  return fingerprintForSnapshot(ideas, savedIdeas, decisions);
}

function readCompletedPreferences(response: OpenAI.Responses.Response): string[] | null {
  if (response.status !== 'completed' || response.output.some(item => item.type === 'message'
    && item.content.some(part => part.type === 'refusal'))) return null;
  const text = response.output_text?.trim();
  if (!text) return null;
  try {
    const parsed = Preferences.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    return parsed.data.preferences.map(note => note.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(note => note.length > 0 && note.length <= 180
        && !/https?:\/\/|www\.|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\+?\d[\d ().-]{7,}\d)|password|passcode|api[_ -]?key|secret|token|\bssn\b|\bpassport\b/i.test(note))
      .slice(0, 8);
  } catch { return null; }
}

function requestFor(ideas: ReturnType<typeof latestIdeas>, decisions: { title: string; done: boolean }[], claimId: string): OpenAI.Responses.ResponseCreateParamsNonStreaming {
  const savedIdeas = ideas.filter(idea => !isSensitiveText(idea.title) && !isSensitiveText(idea.notes))
    .map(({ title, notes, category }) => ({ title, notes, category }));
  return {
    model: 'gpt-6.1-terra',
    background: true,
    store: true,
    metadata: { date_organiser_idea_job: claimId },
    service_tier: 'flex',
    reasoning: { effort: 'high' },
    max_output_tokens: 1000,
    text: { format: { type: 'json_schema', name: 'saved_idea_preferences', strict: true, schema: responseSchema } },
    input: [
      { role: 'system', content: 'You are extracting broad shared date-activity preferences from saved date ideas and decisions. Decisions are dates they chose to plan; done indicates whether they completed them. Use decisions as evidence of activities they chose, and saved ideas as additional options they expressed interest in. Output only a JSON object with preferences. Keep at most 8 short, practical notes that can help suggest future date activities. Use only explicit themes in the supplied titles, categories and notes. Describe activities or settings they appear to choose (for example, cooking together or outdoor walks), not personality, health, identity, relationship quality, finances, location, or other sensitive traits. Do not infer dietary needs or accessibility needs. If the content does not clearly support a useful preference, return an empty array. Never include personal names, contact details or identifying facts.' },
      { role: 'user', content: JSON.stringify({ savedIdeas, decisions }) },
    ],
  };
}

/** Build the durable adapter on the existing tenant-scoped, service-role Supabase client. */
export function createIdeaMemoryStore(db: SupabaseClient): IdeaMemoryStore {
  return {
    read: readIdeaMemoryState.bind(null, db),
    claim: claimIdeaMemoryJob.bind(null, db),
    setResponseId: setIdeaMemoryResponseId.bind(null, db),
    finish: finishIdeaMemoryJob.bind(null, db),
  };
}

/** Poll one pending background response, or claim and start one changed snapshot. */
export async function runIdeaMemoryCycle(input: {
  workspaceId: string;
  ideas: Idea[];
  plans?: Plan[];
  store: IdeaMemoryStore;
  responses: IdeaMemoryResponses;
  now?: Date;
  pollOnly?: boolean;
  /** Explicit operator authorization token; a UUID is consumed at most once per workspace. */
  manualRunId?: string;
}): Promise<IdeaMemoryResult> {
  if (input.manualRunId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.manualRunId)) {
    throw new TypeError('manualRunId must be a UUID');
  }
  const now = input.now ?? new Date();
  const state = await input.store.read(input.workspaceId);
  const pending = state.analysisJob;

  if (pending) {
    if (!pending.responseId) {
      if (now.getTime() - Date.parse(pending.startedAt) < 15 * MINUTE) return 'pending';
      await input.store.finish(input.workspaceId, state.memoryGeneration, pending.claimId, null, pending.fingerprint, null);
      return 'failed';
    }
    let response: OpenAI.Responses.Response;
    try {
      response = await input.responses.retrieve(pending.responseId, {}, { timeout: 5_000, maxRetries: 0 });
    } catch (error) {
      if (!(error instanceof OpenAI.APIError && error.status === 404)) return 'pending';
      await input.store.finish(input.workspaceId, state.memoryGeneration, pending.claimId, pending.responseId, pending.fingerprint, null);
      return 'failed';
    }
    if (response.metadata?.date_organiser_idea_job !== pending.claimId) {
      await input.store.finish(input.workspaceId, state.memoryGeneration, pending.claimId, pending.responseId, pending.fingerprint, null);
      return 'failed';
    }
    if (response.status === 'queued' || response.status === 'in_progress') return 'pending';
    const notes = readCompletedPreferences(response);
    const saved = await input.store.finish(input.workspaceId, state.memoryGeneration, pending.claimId, pending.responseId, pending.fingerprint, notes);
    if (!saved) return 'stale';
    return notes === null ? 'failed' : 'completed';
  }

  if (input.pollOnly) return 'unchanged';
  // A consumed ID remains consumed through errors and resets, so retries cannot
  // accidentally generate another paid request.
  if (input.manualRunId && (state.lastManualRunId === input.manualRunId || state.usedManualRunIds?.includes(input.manualRunId))) return 'unchanged';
  const { savedIdeas, decisions } = snapshot(input.ideas, input.plans);
  const hasContent = savedIdeas.some(idea => !isSensitiveText(idea.title) && !isSensitiveText(idea.notes)) || decisions.length > 0;
  if (!hasContent) return 'unchanged';
  const savedFingerprint = await fingerprintForSnapshot(input.ideas, savedIdeas, decisions);
  if (state.lastAnalyzedFingerprint === savedFingerprint) return 'unchanged';
  const claim = { claimId: crypto.randomUUID(), fingerprint: savedFingerprint, startedAt: now.toISOString(), ...(input.manualRunId ? { manualRunId: input.manualRunId } : {}) };
  if (!await input.store.claim(input.workspaceId, state.memoryGeneration, claim)) return 'claimed';

  let response: OpenAI.Responses.Response;
  try {
    response = await input.responses.create(requestFor(savedIdeas, decisions, claim.claimId), { timeout: 10_000, maxRetries: 0 });
  } catch {
    await input.store.finish(input.workspaceId, state.memoryGeneration, claim.claimId, null, savedFingerprint, null);
    return 'failed';
  }
  if (!await input.store.setResponseId(input.workspaceId, state.memoryGeneration, claim.claimId, response.id)) {
    try { await input.responses.cancel(response.id, { timeout: 5_000, maxRetries: 0 }); } catch { /* Reset may have invalidated the result while it was starting. */ }
    return 'stale';
  }
  if (response.metadata?.date_organiser_idea_job !== claim.claimId) {
    await input.store.finish(input.workspaceId, state.memoryGeneration, claim.claimId, response.id, savedFingerprint, null);
    return 'failed';
  }
  if (response.status === 'queued' || response.status === 'in_progress') return 'started';
  const notes = readCompletedPreferences(response);
  const saved = await input.store.finish(input.workspaceId, state.memoryGeneration, claim.claimId, response.id, savedFingerprint, notes);
  if (!saved) return 'stale';
  return notes === null ? 'failed' : 'completed';
}

function isAnalysisWeekday(date: Date): boolean {
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short' }).format(date);
  return weekday === 'Mon' || weekday === 'Thu';
}

/** Poll any day, but only start paid analysis on Monday or Thursday in Europe/London. */
export async function runScheduledIdeaMemoryCycle(input: Parameters<typeof runIdeaMemoryCycle>[0]): Promise<IdeaMemoryResult> {
  const now = input.now ?? new Date();
  const analysisDay = isAnalysisWeekday(now);
  const scheduled = { ...input, manualRunId: undefined, now };
  const first = await runIdeaMemoryCycle({ ...scheduled, pollOnly: input.pollOnly || !analysisDay });
  return first === 'completed' && analysisDay ? runIdeaMemoryCycle(scheduled) : first;
}

/** Read a pending result without ever starting a paid analysis. */
export async function getIdeaMemoryResult(input: Omit<Parameters<typeof runIdeaMemoryCycle>[0], 'pollOnly' | 'manualRunId'>): Promise<IdeaMemoryResult> {
  return runIdeaMemoryCycle({ ...input, pollOnly: true });
}

export function createIdeaMemoryResponses(apiKey: string): IdeaMemoryResponses {
  const client = new OpenAI({ apiKey, maxRetries: 0, timeout: 10_000 });
  return client.responses;
}

/** One workspace per configured installation, loaded through its tenant-scoped admin client. */
export async function runIdeaMemoryForInstallation(admin: SupabaseClient, responses: IdeaMemoryResponses): Promise<{ processed: number; errors: number }> {
  const { data: workspaces, error } = await admin.from('workspaces').select('id');
  if (error) throw error;
  let processed = 0;
  let errors = 0;
  for (const row of workspaces ?? []) {
    const { data: members, error: memberError } = await admin.from('members').select('user_id').eq('workspace_id', row.id).limit(1);
    if (memberError) { errors += 1; continue; }
    const userId = members?.[0]?.user_id;
    if (typeof userId !== 'string') continue;
    try {
      const loaded = await getWorkspace(admin, userId);
      if (!loaded) continue;
      await runScheduledIdeaMemoryCycle({ workspaceId: loaded.workspaceId, ideas: loaded.workspace.ideas, plans: loaded.workspace.plans, store: createIdeaMemoryStore(admin), responses });
      processed += 1;
    } catch { errors += 1; }
  }
  return { processed, errors };
}

/** Native GET polling is cheap but throttled per process and workspace. */
const lastPoll = new Map<string, number>();
export async function pollIdeaMemoryOnGet(input: Omit<Parameters<typeof runIdeaMemoryCycle>[0], 'pollOnly' | 'responses'> & {
  responses: () => IdeaMemoryResponses | Promise<IdeaMemoryResponses>;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  let state: IdeaMemorySnapshot;
  try { state = await input.store.read(input.workspaceId); } catch { return false; }
  if (!state.analysisJob?.responseId) return false;
  const previous = lastPoll.get(input.workspaceId) ?? 0;
  if (now.getTime() - previous < MINUTE) return false;
  lastPoll.set(input.workspaceId, now.getTime());
  if (lastPoll.size > 500) {
    for (const [key, at] of lastPoll) if (now.getTime() - at > 60 * MINUTE) lastPoll.delete(key);
  }
  try {
    const result = await runIdeaMemoryCycle({ ...input, responses: await input.responses(), now, pollOnly: true });
    return result === 'completed';
  } catch { return false; /* A GET must remain available if memory polling fails. */ }
}
