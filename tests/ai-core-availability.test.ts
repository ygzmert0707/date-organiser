import assert from 'node:assert/strict';
import test from 'node:test';
import type { Workspace } from '../lib/domain';
import { buildChatAvailabilityContext, createAi } from '../lib/ai-core';

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    mode: 'demo', viewerId: 'viewer', today: '2026-12-07',
    members: [
      { id: 'private-a', name: 'Private name A', knownThrough: '2026-12-20', availableDates: ['2026-12-08', '2026-12-18', '2027-02-10', '2026-12-06'] },
      { id: 'private-b', name: 'Private name B', knownThrough: '2026-12-16', availableDates: ['2026-12-08', '2026-12-18', '2027-02-10', '2026-12-06'] },
    ],
    ideas: [], plans: [], messages: [], suggestion: null,
    availabilityNeedsUpdate: false, pushPublicKey: null,
    ...overrides,
  };
}

function crowdedCalendar() {
  const availableDates = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-28', '2026-12-29', '2027-01-05'];
  const plans = ['2026-12-12', '2026-12-16'].map((date, i) => ({ id: `plan-${i}`, title: 'Booked date', notes: '', date, done: false, createdAt: '' }));
  const state = workspace({ plans });
  return { ...state, members: state.members.map(member => ({ ...member, availableDates })) };
}

test('picking a new day avoids booked and crowded days without asking the model', async () => {
  const ai = createAi({ getApiKey: () => { throw new Error('Date choice should be deterministic'); } });
  const state = crowdedCalendar();
  const messages = [{ id: 'earlier', role: 'assistant' as const, planId: null, content: 'Try Monday, 28 December 2026.', createdAt: '' }];
  const first = await ai.replyToPlanChat({ workspace: state, userText: 'Can you pick a new day', planId: null, messages: [] });
  assert.match(first.content, /28 December 2026/);
  const repick = await ai.replyToPlanChat({ workspace: state, userText: 'Can you pick a new day', planId: null, messages });
  assert.match(repick.content, /29 December 2026/);
});

test('ordinary model sees booked days and the policy-approved recommendation separately from free marks', async (t) => {
  const state = crowdedCalendar();
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    const payload = JSON.parse(request.input.at(-1).content);
    assert.deepEqual(payload.scheduledDates, ['2026-12-12', '2026-12-16']);
    assert.ok(payload.futureAvailability.jointlyAvailableDates.includes('2026-12-12'));
    assert.equal(payload.recommendedDate, '2026-12-28');
    assert.match(request.input[0].content, /avoids a third date within any rolling seven-day period/);
    const output = JSON.stringify({ content: 'Try ice skating on 28 December.', decision: null, sources: [], missingQuestions: [], researched: false, memoryNotes: [], newSuggestion: null });
    return Response.json({ id: 'fixture-date', status: 'completed', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const ai = createAi({ getApiKey: () => 'fixture' });
  const result = await ai.replyToPlanChat({ workspace: state, userText: 'Help us plan an ice-skating date.', messages: [], planId: null });
  assert.match(result.content, /28 December/);
});

test('chat context includes real shared future dates beyond the common horizon and omits today/past dates', () => {
  const result = buildChatAvailabilityContext(workspace());

  assert.deepEqual(result, {
    mutuallyKnownThrough: '2026-12-16',
    jointlyAvailableDates: ['2026-12-08', '2026-12-18', '2027-02-10'],
    jointlyAvailableDatesComplete: true,
    requestedDates: [],
  });
  assert.equal(JSON.stringify(result).includes('private-'), false);
  assert.equal(JSON.stringify(result).includes('Private name'), false);
});

test('future shared date mentioned in the request is retained when the compact list is capped', () => {
  const dates = Array.from({ length: 45 }, (_, index) => {
    const day = new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10);
    return day;
  });
  const state = workspace({
    members: [
      { id: 'private-a', name: 'A', knownThrough: null, availableDates: dates },
      { id: 'private-b', name: 'B', knownThrough: null, availableDates: dates },
    ],
  });
  const result = buildChatAvailabilityContext(state, `Could we do ${dates[44]}?`);

  assert.equal(result.jointlyAvailableDates.length, 40);
  assert.equal(result.jointlyAvailableDates[0], dates[0]);
  assert(result.jointlyAvailableDates.includes(dates[44]));
  assert.equal(result.jointlyAvailableDates.includes(dates[39]), false);
  assert.equal(result.jointlyAvailableDatesComplete, false);
  assert.equal(result.mutuallyKnownThrough, null);
});

test('invalid or stale calendar horizons are not presented as reliable future coverage', () => {
  const result = buildChatAvailabilityContext(workspace({
    members: [
      { id: 'private-a', name: 'A', knownThrough: '2026-12-06', availableDates: ['2026-12-08'] },
      { id: 'private-b', name: 'B', knownThrough: '2026-02-30', availableDates: ['2026-12-08'] },
    ],
  }));

  assert.equal(result.mutuallyKnownThrough, null);
  assert.deepEqual(result.jointlyAvailableDates, ['2026-12-08']);
});

test('chat distinguishes a known conflict from an unknown date in the request or saved plan', () => {
  const result = buildChatAvailabilityContext(workspace(), 'Would 2026-12-22 work?', '2026-12-19');

  assert.deepEqual(result.requestedDates, [
    { date: '2026-12-19', known: true, available: false },
    { date: '2026-12-22', known: false, available: false },
  ]);
});

test('a single member’s free days are not labeled as shared', () => {
  const state = workspace();
  state.members = state.members.slice(0, 1);
  const result = buildChatAvailabilityContext(state, 'Can we do 2026-12-08?');

  assert.deepEqual(result.jointlyAvailableDates, []);
  assert.equal(result.mutuallyKnownThrough, null);
  assert.deepEqual(result.requestedDates, [{ date: '2026-12-08', known: false, available: false }]);
});

test('general chat and plan research both receive the shared calendar summary', async (t) => {
  const inputs: Array<Record<string, unknown>> = [];
  const researchTiers: string[] = [];
  const researchPrompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = init.body ? JSON.parse(String(init.body)) : null;
    if (request) inputs.push(JSON.parse(request.input.at(-1).content));
    if (request?.background) {
      researchTiers.push(request.service_tier);
      researchPrompts.push(request.input[0].content);
    }
    const ordinary = Boolean(request && !request.background);
    const reply = { content: 'Both calendars show 8 December.', decision: null, sources: [], missingQuestions: [], researched: false,
      ...(ordinary ? { memoryNotes: [], newSuggestion: null } : {}) };
    return Response.json({
      id: 'fixture-response', status: 'completed',
      model: ordinary ? 'provider-luna-snapshot' : 'provider-terra-snapshot',
      output_text: JSON.stringify(reply),
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply), annotations: [] }] }],
    });
  });
  const state = workspace({ plans: [{ id: 'plan', title: 'Visit a gallery', notes: '', date: '2026-12-18', done: false, createdAt: '2026-12-07T00:00:00Z' }] });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  const request = { workspace: state, messages: [{ id: 'prior', role: 'user' as const, content: 'A previous message', planId: null, authorId: 'test-private-author', model: 'test-private-model', createdAt: '2026-12-07T00:00:00Z' }], userText: 'When are we both free?' };

  const ordinary = await ai.replyToPlanChat({ ...request, planId: null });
  await ai.startPlanResearch({ ...request, planId: 'plan' });
  const research = await ai.pollPlanResearch('fixture-response');

  assert.equal(researchPrompts.length, 1);
  assert.match(researchPrompts[0], /Keep source links, prices, timing, and meaningful uncertainty/);
  assert.match(researchPrompts[0], /Write warm, plain English/);
  assert.doesNotMatch(researchPrompts[0], /Lead with the answer/);
  assert.deepEqual(inputs.map(input => input.futureAvailability), [
    buildChatAvailabilityContext(state),
    buildChatAvailabilityContext(state, '', '2026-12-18'),
  ]);
  assert.deepEqual(inputs[0].priorMessages, [{ role: 'user', content: 'A previous message' }]);
  assert.equal(ordinary.model, 'provider-luna-snapshot');
  assert.deepEqual(researchTiers, ['default']);
  assert.equal(research.status === 'complete' && research.reply.model, 'provider-terra-snapshot');
});

test('research uses Standard or Flex and only expands explicit multi-day travel requests', async (t) => {
  const requests: Array<Record<string, any>> = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    requests.push(request);
    return Response.json({
      id: `fixture-${requests.length}`, status: 'queued',
      model: 'provider-terra-snapshot', reasoning: { effort: request.reasoning.effort },
      service_tier: 'flex', output: [],
    });
  });
  const state = workspace({ plans: [{ id: 'plan', title: 'Dinner in town', notes: '', date: null, done: false, createdAt: '2026-12-07T00:00:00Z' }] });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  const input = { workspace: state, planId: 'plan', messages: [], userText: 'Find a restaurant for Friday.' };

  const standard = await ai.startPlanResearch(input);
  const flex = await ai.startPlanResearch({ ...input, researchMode: 'flex' });
  const deep = await ai.startPlanResearch({
    ...input,
    researchMode: 'flex',
    userText: 'Please plan a 3-night holiday trip to Paris with an itinerary.',
  });
  const turkishDeep = await ai.startPlanResearch({
    ...input,
    userText: 'Lütfen 3 gün sürecek bir tatil gezisi planla.',
  });
  const savedPlanTrip = await ai.startPlanResearch({
    ...input,
    workspace: workspace({ plans: [{ id: 'plan', title: '3-night trip to Kyoto', notes: '', date: null, done: false, createdAt: '2026-12-07T00:00:00Z' }] }),
    userText: 'Plan our trip, please.',
    messages: [{ id: 'historic', role: 'user', content: 'We loved the 4-night holiday last year.', planId: 'plan', createdAt: '2026-12-06T00:00:00Z' }],
  });
  const historyOnly = await ai.startPlanResearch({
    ...input,
    messages: [{ id: 'historic-trip', role: 'user', content: 'Plan a 5-night trip to Rome.', planId: 'plan', createdAt: '2026-12-06T00:00:00Z' }],
  });

  assert.deepEqual(requests.map(({ model, service_tier, reasoning, max_output_tokens, tools, max_tool_calls, background }) => ({
    model, service_tier, reasoning, max_output_tokens, search_context_size: tools[0].search_context_size, max_tool_calls, background,
  })), [
    { model: 'gpt-6.1-terra', service_tier: 'default', reasoning: { effort: 'medium' }, max_output_tokens: 3_200, search_context_size: 'low', max_tool_calls: 2, background: true },
    { model: 'gpt-6.1-terra', service_tier: 'flex', reasoning: { effort: 'medium' }, max_output_tokens: 3_200, search_context_size: 'low', max_tool_calls: 2, background: true },
    { model: 'gpt-6.1-terra', service_tier: 'flex', reasoning: { effort: 'high' }, max_output_tokens: 6_000, search_context_size: 'medium', max_tool_calls: 4, background: true },
    { model: 'gpt-6.1-terra', service_tier: 'default', reasoning: { effort: 'high' }, max_output_tokens: 6_000, search_context_size: 'medium', max_tool_calls: 4, background: true },
    { model: 'gpt-6.1-terra', service_tier: 'default', reasoning: { effort: 'high' }, max_output_tokens: 6_000, search_context_size: 'medium', max_tool_calls: 4, background: true },
    { model: 'gpt-6.1-terra', service_tier: 'default', reasoning: { effort: 'medium' }, max_output_tokens: 3_200, search_context_size: 'low', max_tool_calls: 2, background: true },
  ]);
  assert.equal(standard.requestedServiceTier, 'default');
  assert.equal(standard.serviceTier, 'flex');
  assert.equal(standard.requestedModel, 'gpt-6.1-terra');
  assert.equal(standard.model, 'provider-terra-snapshot');
  assert.equal(standard.requestedReasoningEffort, 'medium');
  assert.equal(standard.reasoningEffort, 'medium');
  assert.equal(flex.requestedServiceTier, 'flex');
  assert.equal(deep.requestedReasoningEffort, 'high');
  assert.equal(turkishDeep.requestedReasoningEffort, 'high');
  assert.equal(savedPlanTrip.requestedReasoningEffort, 'high');
  assert.equal(historyOnly.requestedReasoningEffort, 'medium');
});

test('research reports provider queue metadata and sends cancellation to OpenAI', async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push(`${init.method} ${path}`);
    return Response.json({
      id: 'fixture-response', status: path.endsWith('/cancel') ? 'cancelled' : 'queued',
      model: 'gpt-6.1-terra', reasoning: { effort: 'medium' }, service_tier: 'flex', output: [],
    });
  });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  assert.deepEqual(await ai.pollPlanResearch('fixture-response'), {
    status: 'pending', providerStatus: 'queued', model: 'gpt-6.1-terra', reasoningEffort: 'medium', serviceTier: 'flex',
  });
  assert.deepEqual(await ai.cancelPlanResearch('fixture-response'), { status: 'cancelled' });
  assert.deepEqual(requests, [
    'GET /v1/responses/fixture-response', 'POST /v1/responses/fixture-response/cancel',
  ]);
});

test('large date requests need a duration before suggesting a start', async () => {
  const state = workspace();
  const messages = [{ id: 'scope', role: 'user' as const, planId: null, content: 'I want a large date.', createdAt: '' }];
  const ai = createAi({ getApiKey: () => { throw new Error('Date choice should be deterministic'); } });
  const result = await ai.replyToPlanChat({ workspace: state, userText: 'Pick a date', planId: null, messages });
  assert.match(result.content, /how many days/i);
});

test('a multi-day request does not treat an isolated shared day as a free range', async () => {
  const state = workspace();
  const messages = [{ id: 'scope', role: 'user' as const, planId: null, content: 'A large date for three days', createdAt: '' }];
  const ai = createAi({ getApiKey: () => { throw new Error('Date choice should be deterministic'); } });
  const result = await ai.replyToPlanChat({ workspace: state, userText: 'Pick a date', planId: null, messages });
  assert.doesNotMatch(result.content, /How about/);
  assert.match(result.content, /availability|window/i);
});

test('compact English, Turkish and ISO date ranges expose each day and its actual status', async () => {
  const { extractChatDateRange } = await import('../lib/ai-core');
  const expected = ['2027-01-17', '2027-01-18', '2027-01-19', '2027-01-20'];
  for (const text of ['17–20 January', '17-20 Ocak', '2027-01-17 to 2027-01-20']) {
    assert.deepEqual(extractChatDateRange(text, '2026-12-07'), expected);
    const context = buildChatAvailabilityContext(workspace(), text);
    assert.deepEqual(context.requestedRange?.map(day => day.date), expected);
    assert(context.requestedRange?.every(day => day.known === false));
  }
  assert.deepEqual(extractChatDateRange('31-32 January', '2026-12-07'), []);
});

test('a deterministic large-date recommendation gives both ends of the available range', async () => {
  const dates = ['2027-01-17', '2027-01-18', '2027-01-19', '2027-01-20'];
  const state = workspace();
  state.members = state.members.map(member => ({ ...member, availableDates: dates }));
  const ai = createAi({ getApiKey: () => { throw new Error('Date choice should be deterministic'); } });
  const result = await ai.replyToPlanChat({ workspace: state, userText: 'Pick a date', planId: null, messages: [
    { id: 'scope', role: 'user', planId: null, content: 'A large date for three nights', createdAt: '' },
  ] });
  assert.match(result.content, /17 January 2027 to .*20 January 2027/);
});
