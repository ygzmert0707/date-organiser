import { test } from 'node:test';
import assert from 'node:assert/strict';
import type OpenAI from 'openai';
import type { Idea, Plan } from '../lib/domain';
import { getIdeaMemoryResult, ideaMemoryFingerprint, runIdeaMemoryCycle, runScheduledIdeaMemoryCycle, type IdeaMemoryResponses, type IdeaMemorySnapshot, type IdeaMemoryStore } from '../lib/server/idea-memory';

const idea = (id: string, title: string, notes = ''): Idea => ({
  id, title, notes, category: 'Outdoors', leadDays: 0, durationDays: 1, months: [], createdAt: '2026-12-01T00:00:00.000Z',
});
const plan = (id: string, title: string, options: Partial<Plan> = {}): Plan => ({
  id, title, notes: 'private notes ignored by memory', date: '2026-12-20', done: false,
  createdAt: '2026-12-01T00:00:00.000Z', ...options,
});
const response = (id: string, status: string, outputText = '', claimId?: string) => ({
  id, status, output_text: outputText, output: [], ...(claimId ? { metadata: { date_organiser_idea_job: claimId } } : {}),
}) as unknown as OpenAI.Responses.Response;

class Store implements IdeaMemoryStore {
  state: IdeaMemorySnapshot = { memoryGeneration: 0, ideaPreferences: [] };
  async read() { return structuredClone(this.state); }
  async claim(_workspace: string, generation: number, claim: { claimId: string; fingerprint: string; startedAt: string; manualRunId?: string }) {
    if (generation !== this.state.memoryGeneration || this.state.analysisJob || this.state.lastAnalyzedFingerprint === claim.fingerprint) return false;
    if (claim.manualRunId && (claim.manualRunId === this.state.lastManualRunId || this.state.usedManualRunIds?.includes(claim.manualRunId))) return false;
    if (!claim.manualRunId && this.state.lastStartedAt) {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', dateStyle: 'short' });
      if (day.format(new Date(this.state.lastStartedAt)) === day.format(new Date(claim.startedAt))) return false;
    }
    if (claim.manualRunId) {
      this.state.lastManualRunId = claim.manualRunId;
      this.state.usedManualRunIds = [...(this.state.usedManualRunIds ?? []), claim.manualRunId];
    }
    this.state.lastStartedAt = claim.startedAt;
    this.state.analysisJob = claim;
    return true;
  }
  async setResponseId(_workspace: string, generation: number, claimId: string, responseId: string) {
    if (generation !== this.state.memoryGeneration || this.state.analysisJob?.claimId !== claimId) return false;
    this.state.analysisJob.responseId = responseId;
    return true;
  }
  async finish(_workspace: string, generation: number, claimId: string, responseId: string | null, fingerprint: string, notes: string[] | null) {
    const job = this.state.analysisJob;
    if (generation !== this.state.memoryGeneration || job?.claimId !== claimId || (job.responseId ?? null) !== responseId) return false;
    this.state.analysisJob = undefined;
    if (notes !== null) {
      this.state.ideaPreferences = notes;
      this.state.lastAnalyzedFingerprint = fingerprint;
    }
    return true;
  }
}

test('starts a Terra high Flex background job and does not wait for completion', async () => {
  const store = new Store();
  let request: OpenAI.Responses.ResponseCreateParamsNonStreaming | undefined;
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => { request = body; return response('resp-1', 'queued', '', body.metadata?.date_organiser_idea_job); },
    retrieve: async () => response('resp-1', 'queued', '', String(request?.metadata?.date_organiser_idea_job)),
    cancel: async () => response('resp-1', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  const result = await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [idea('idea-id', 'A coastal walk')], store, responses,
    now: new Date('2026-12-07T12:00:00.000Z') });
  assert.equal(result, 'started');
  assert.equal(request?.model, 'gpt-6.1-terra');
  assert.equal(request?.reasoning?.effort, 'high');
  assert.equal(request?.service_tier, 'flex');
  assert.equal(request?.background, true);
  assert.deepEqual(store.state.analysisJob?.responseId, 'resp-1');
  assert.equal(JSON.stringify(request?.input).includes('idea-id'), false);
});

test('manual runs bypass the daily guard once per UUID and failed IDs are not retried', async () => {
  const store = new Store();
  store.state.lastStartedAt = '2026-12-07T08:00:00.000Z';
  let creates = 0;
  const responses = {
    create: async () => { creates += 1; throw new Error('provider unavailable'); },
    retrieve: async () => response('unused', 'queued'),
    cancel: async () => response('unused', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  const input = { workspaceId: 'space', ideas: [idea('1', 'Visit a garden')], store, responses,
    now: new Date('2026-12-07T12:00:00.000Z'), manualRunId: '1255c706-8793-44d2-9637-8154ed145659' };
  assert.equal(await runIdeaMemoryCycle(input), 'failed');
  assert.equal(store.state.lastManualRunId, input.manualRunId);
  assert.equal(await runIdeaMemoryCycle(input), 'unchanged');
  assert.equal(creates, 1);
  assert.equal(await runIdeaMemoryCycle({ ...input, manualRunId: 'bdf16442-44b7-4929-949f-29f40ac537d5' }), 'failed');
  assert.equal(creates, 2);
  assert.equal(await runIdeaMemoryCycle(input), 'unchanged');
  assert.equal(creates, 2);
});

test('manual run still skips a completed unchanged snapshot and cannot overlap a job', async () => {
  const store = new Store();
  const savedIdeas = [idea('1', 'Visit a garden')];
  store.state.lastAnalyzedFingerprint = await ideaMemoryFingerprint(savedIdeas);
  let creates = 0;
  const responses = {
    create: async () => { creates += 1; return response('unused', 'queued'); },
    retrieve: async () => response('unused', 'queued'),
    cancel: async () => response('unused', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: savedIdeas, store, responses,
    manualRunId: '1255c706-8793-44d2-9637-8154ed145659' }), 'unchanged');
  store.state.lastAnalyzedFingerprint = undefined;
  store.state.analysisJob = { claimId: 'claim-existing', fingerprint: 'other', startedAt: new Date().toISOString() };
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: savedIdeas, store, responses,
    manualRunId: 'bdf16442-44b7-4929-949f-29f40ac537d5' }), 'pending');
  assert.equal(creates, 0);
});

test('GET result polling never creates an analysis', async () => {
  const store = new Store();
  let creates = 0;
  const responses = {
    create: async () => { creates += 1; return response('unused', 'queued'); },
    retrieve: async () => response('unused', 'queued'),
    cancel: async () => response('unused', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await getIdeaMemoryResult({ workspaceId: 'space', ideas: [idea('1', 'Visit a garden')], store, responses }), 'unchanged');
  assert.equal(creates, 0);
});

test('analyses saved decisions without ideas and sends only title and completion state', async () => {
  const store = new Store();
  let request: OpenAI.Responses.ResponseCreateParamsNonStreaming | undefined;
  const decision = plan('decision-secret-id', 'Cook dinner together', { ideaId: 'linked-idea', date: '2026-12-25' });
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => { request = body; return response('resp-decision', 'queued', '', body.metadata?.date_organiser_idea_job); },
    retrieve: async () => response('resp-decision', 'queued'),
    cancel: async () => response('resp-decision', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [], plans: [decision], store, responses,
    now: new Date('2026-12-07T12:00:00.000Z') }), 'started');
  const userInput = (request?.input as Array<{ role: string; content: string }>).find(item => item.role === 'user')?.content;
  const payload = JSON.parse(userInput ?? '{}');
  assert.deepEqual(payload, { savedIdeas: [], decisions: [{ title: 'Cook dinner together', done: false }] });
});

test('fingerprints decision title and completion changes but ignores date and notes', async () => {
  const ideas: Idea[] = [];
  const saved = plan('one', 'Visit a gallery');
  const base = await ideaMemoryFingerprint(ideas, [saved]);
  assert.equal(await ideaMemoryFingerprint(ideas, [{ ...saved, date: '2027-02-14', notes: 'changed notes' }]), base);
  assert.notEqual(await ideaMemoryFingerprint(ideas, [{ ...saved, done: true }]), base);
  assert.notEqual(await ideaMemoryFingerprint(ideas, [{ ...saved, title: 'Visit a museum' }]), base);
});

test('does not send a saved idea again when its linked plan is included', async () => {
  const store = new Store();
  let request: OpenAI.Responses.ResponseCreateParamsNonStreaming | undefined;
  const linked = idea('idea-linked', 'Picnic in the park');
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => { request = body; return response('resp-linked', 'queued', '', body.metadata?.date_organiser_idea_job); },
    retrieve: async () => response('resp-linked', 'queued'),
    cancel: async () => response('resp-linked', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [linked], plans: [plan('p1', 'Picnic in the park', { ideaId: linked.id })], store, responses,
    now: new Date('2026-12-07T12:00:00.000Z') });
  const userInput = (request?.input as Array<{ role: string; content: string }>).find(item => item.role === 'user')?.content;
  const payload = JSON.parse(userInput ?? '{}');
  assert.deepEqual(payload.savedIdeas, []);
  assert.deepEqual(payload.decisions, [{ title: 'Picnic in the park', done: false }]);
});

test('scheduled cycle polls on any day but starts new analysis only Monday or Thursday London time', async () => {
  const store = new Store();
  let creates = 0;
  let retrieves = 0;
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => {
      creates += 1;
      return response('resp-scheduled', 'queued', '', body.metadata?.date_organiser_idea_job);
    },
    retrieve: async () => {
      retrieves += 1;
      return response('resp-scheduled', 'completed', JSON.stringify({ preferences: ['They enjoy galleries.'] }), store.state.analysisJob?.claimId);
    },
    cancel: async () => response('resp-scheduled', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  const ideas = [idea('1', 'Visit a gallery')];
  assert.equal(await runScheduledIdeaMemoryCycle({ workspaceId: 'space', ideas, store, responses, now: new Date('2026-12-08T12:00:00.000Z') }), 'unchanged');
  assert.equal(creates, 0);
  assert.equal(await runScheduledIdeaMemoryCycle({ workspaceId: 'space', ideas, store, responses, now: new Date('2026-12-07T12:00:00.000Z') }), 'started');
  assert.equal(creates, 1);
  assert.equal(await runScheduledIdeaMemoryCycle({ workspaceId: 'space', ideas, store, responses, now: new Date('2026-12-08T12:00:00.000Z') }), 'completed');
  assert.equal(retrieves, 1);
  assert.equal(creates, 1);
});

test('polls and saves a completed analysis, then skips the same unchanged ideas', async () => {
  const store = new Store();
  const first = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => response('resp-2', 'queued', '', body.metadata?.date_organiser_idea_job),
    retrieve: async () => response('resp-2', 'queued', '', store.state.analysisJob?.claimId),
    cancel: async () => response('resp-2', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  const savedIdeas = [idea('1', 'Picnics in parks')];
  await runIdeaMemoryCycle({ workspaceId: 'space', ideas: savedIdeas, store, responses: first, now: new Date('2026-12-07T12:00:00.000Z') });
  const completed = {
    create: async () => response('unused', 'queued'),
    retrieve: async () => response('resp-2', 'completed', JSON.stringify({ preferences: ['They enjoy outdoor picnics.'] }), store.state.analysisJob?.claimId),
    cancel: async () => response('resp-2', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: savedIdeas, store, responses: completed }), 'completed');
  assert.deepEqual(store.state.ideaPreferences, ['They enjoy outdoor picnics.']);
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: savedIdeas, store, responses: completed }), 'unchanged');
});

test('does not send contact or credential-bearing idea text to OpenAI', async () => {
  const store = new Store();
  let calls = 0;
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => { calls += 1; return response('resp-3', 'queued', '', body.metadata?.date_organiser_idea_job); },
    retrieve: async () => response('resp-3', 'queued'),
    cancel: async () => response('resp-3', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [idea('1', 'Dinner', 'Call me at +44 7700 900123')], store, responses }), 'unchanged');
  assert.equal(calls, 0);
});

test('rejects a stored response ID whose provider metadata belongs to another job', async () => {
  const store = new Store();
  store.state.lastStartedAt = '2026-12-07T12:00:00.000Z';
  store.state.analysisJob = { claimId: 'claim-expected', responseId: 'resp-forged', fingerprint: 'f', startedAt: '2026-12-07T12:00:00.000Z' };
  const responses = {
    create: async () => response('unused', 'queued'),
    retrieve: async () => response('resp-forged', 'completed', JSON.stringify({ preferences: ['Untrusted result'] }), 'claim-from-another-job'),
    cancel: async () => response('resp-forged', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [], store, responses }), 'failed');
  assert.deepEqual(store.state.ideaPreferences, []);
  assert.equal(store.state.analysisJob, undefined);
});

test('only one concurrent run can claim and create for a workspace', async () => {
  const store = new Store();
  let creates = 0;
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => {
      creates += 1;
      return response('resp-concurrent', 'queued', '', body.metadata?.date_organiser_idea_job);
    },
    retrieve: async () => response('resp-concurrent', 'queued', '', store.state.analysisJob?.claimId),
    cancel: async () => response('resp-concurrent', 'cancelled'),
  } as unknown as IdeaMemoryResponses;
  const input = { workspaceId: 'space', ideas: [idea('1', 'A museum visit')], store, responses, now: new Date('2026-12-07T12:00:00.000Z') };
  const results = await Promise.all([runIdeaMemoryCycle(input), runIdeaMemoryCycle(input)]);
  assert.equal(creates, 1);
  assert.equal(results.filter(result => result === 'started').length, 1);
});

test('drops a create result when reset changes the memory generation in flight', async () => {
  const store = new Store();
  const manualRunId = '1255c706-8793-44d2-9637-8154ed145659';
  let cancelled = 0;
  const responses = {
    create: async (body: OpenAI.Responses.ResponseCreateParamsNonStreaming) => {
      store.state.memoryGeneration += 1;
      store.state.analysisJob = undefined;
      return response('resp-reset', 'queued', '', body.metadata?.date_organiser_idea_job);
    },
    retrieve: async () => response('resp-reset', 'queued'),
    cancel: async () => { cancelled += 1; return response('resp-reset', 'cancelled'); },
  } as unknown as IdeaMemoryResponses;
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [idea('1', 'A museum visit')], store, responses, manualRunId }), 'stale');
  assert.equal(cancelled, 1);
  assert.deepEqual(store.state.ideaPreferences, []);
  assert.equal(store.state.lastManualRunId, manualRunId);
  assert.equal(await runIdeaMemoryCycle({ workspaceId: 'space', ideas: [idea('1', 'A museum visit')], store, responses, manualRunId }), 'unchanged');
});
