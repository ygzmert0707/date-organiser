import assert from 'node:assert/strict';
import test from 'node:test';
import { createAi } from '../lib/ai-core';
import type { Workspace, Idea } from '../lib/domain';

const idea = (id: string, title: string, createdAt: string): Idea => ({ id, title, createdAt, notes: '', category: 'Food', leadDays: 0, durationDays: 1, months: [] });
const state = (): Workspace => ({ mode: 'demo', viewerId: 'viewer', today: '2026-12-07', members: [],
  ideas: [idea('old', 'Old idea', '2026-01-01'), idea('recent', 'Recent idea', '2026-12-01'), idea('planned', 'Planned idea', '2026-12-05')],
  plans: [{ id: 'p', title: 'Planned idea', notes: '', date: null, done: false, createdAt: '2026-12-05', ideaId: 'planned' }],
  messages: [], suggestion: null, availabilityNeedsUpdate: false, pushPublicKey: null, ideaPreferences: ['Likes cooking'] });
const answers = { what: 'Make something together.', fit: 'It reflects your interest.', start: 'Choose a recipe.' };

test('saved cards use selected saved identities, settings, and no automatic retry', async t => {
  let request: any;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++; request = JSON.parse(String(init.body));
    const output = JSON.stringify({ cards: [answers] });
    return Response.json({ id: 'r', status: 'completed', model: 'luna-snapshot', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const result = await createAi({ getApiKey: () => 'fixture' }).generateDateCards(state(), 'saved', ['Recent idea']);
  assert.deepEqual(result.map(({ ideaId, title, category }) => ({ ideaId, title, category })), [
    { ideaId: 'old', title: 'Old idea', category: 'Food' },
  ]);
  assert.equal(request.reasoning.effort, 'high');
  assert.equal(request.max_output_tokens, 3000);
  assert.match(request.input[0].content, /Write warm, plain English/);
  assert.doesNotMatch(request.input[0].content, /one short sentence|Lead with the answer/);
  assert.equal(request.service_tier, 'default');
  assert.equal(request.tools, undefined);
  assert.equal(calls, 1);
});

test('new cards use xhigh and reject duplicates without another provider request', async t => {
  let request: any;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++; request = JSON.parse(String(init.body));
    const output = JSON.stringify({ cards: [{ title: 'OLD IDEA!', category: 'Food', ...answers }] });
    return Response.json({ id: 'r', status: 'completed', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  await assert.rejects(createAi({ getApiKey: () => 'fixture' }).generateDateCards(state(), 'new', ['Seen']), /duplicate/);
  assert.equal(request.reasoning.effort, 'xhigh');
  assert.equal(request.max_output_tokens, 5000);
  assert.match(request.input[0].content, /Write warm, plain English/);
  assert.doesNotMatch(request.input[0].content, /one short sentence|Lead with the answer/);
  assert.equal(request.service_tier, 'default');
  assert.equal(request.tools, undefined);
  assert.equal(calls, 1);
  const context = JSON.parse(request.input[1].content);
  assert.deepEqual(context.recentlySeen, ['Seen']);
  assert(context.savedIdeas.some((item: {title:string}) => item.title === 'Old idea'));
});

test('saved generation skips the provider when all ideas have live decisions', async () => {
  const workspace = state();
  workspace.ideas = workspace.ideas.filter(item => item.id === 'planned');
  const result = await createAi({ getApiKey: () => { throw new Error('should not request a key'); } }).generateDateCards(workspace, 'saved', []);
  assert.deepEqual(result, []);
});

test('a refill for one vacant slot asks for only one new card', async t => {
  const requests: Array<{ text: { format: { schema: { properties: { cards: { maxItems: number } } } } }; input: Array<{ content: string }> }> = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    const output = JSON.stringify({ cards: [{ title: 'Truffle tasting', category: 'Food', ...answers }] });
    return Response.json({ id: 'r', status: 'completed', model: 'luna-snapshot', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const cards = await createAi({ getApiKey: () => 'fixture' }).generateDateCards(state(), 'new', [], 1);
  assert.equal(cards.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].text.format.schema.properties.cards.maxItems, 1);
  assert.match(requests[0].input[0].content, /Create one specific, useful date idea/);
});

test('single-card refills rotate the requested scope using the existing deck', async t => {
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    const scale = JSON.parse(request.input[1].content).requestedSizes[0];
    requested.push(scale);
    const output = JSON.stringify({ cards: [{ title: `Activity ${requested.length}`, category: 'Other', scale, durationDays: scale === 'large' ? 2 : 1, ...answers }] });
    return Response.json({ id: 'r', status: 'completed', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const workspace = state();
  const ai = createAi({ getApiKey: () => 'fixture' });
  for (let i = 0; i < 3; i++) {
    const cards = await ai.generateDateCards(workspace, 'new', [], 1);
    workspace.dateDeck = { source: 'new', cards, index: 0, pending: false, waitingForNext: false };
  }
  assert.deepEqual(requested, ['large', 'small', 'medium']);
});

test('Retry recovers from an incomplete batch with one card at high reasoning effort', async t => {
  let request: any;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    request = JSON.parse(String(init.body));
    if (request.reasoning.effort === 'xhigh') {
      return Response.json({ id: 'incomplete', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
    }
    const output = JSON.stringify({ cards: [{ title: 'Retry card', category: 'Food', ...answers }] });
    return Response.json({ id: 'r', status: 'completed', model: 'luna-snapshot', output_text: output, output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const ai = createAi({ getApiKey: () => 'fixture' });
  await assert.rejects(ai.generateDateCards(state(), 'new', ['Seen']), { code: 'AI_INCOMPLETE' });
  assert.equal(fetch.mock.callCount(), 1);
  const cards = await ai.generateDateCards(state(), 'new', ['Seen'], 1, true);
  assert.equal(cards.length, 1);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(request.reasoning.effort, 'high');
  assert.equal(request.max_output_tokens, 4000);
  assert.equal(request.text.format.schema.properties.cards.maxItems, 1);
  assert.match(request.input[0].content, /Create one specific, useful date idea/);
});
