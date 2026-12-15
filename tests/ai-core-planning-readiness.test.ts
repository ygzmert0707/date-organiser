import assert from 'node:assert/strict';
import test from 'node:test';
import type { Workspace } from '../lib/domain';
import { createAi } from '../lib/ai-core';

function workspace(): Workspace {
  return {
    mode: 'demo', viewerId: 'viewer', today: '2026-12-07', members: [], ideas: [],
    plans: [{ id: 'plan', title: 'Plan a gallery date', notes: '', date: null, done: false, createdAt: '2026-12-07T00:00:00Z' }],
    messages: [], suggestion: null, availabilityNeedsUpdate: false, pushPublicKey: null,
  };
}

test('Plan together requires planningReady, preserves it, and keeps ordinary chat schema unchanged', async (t) => {
  const requests: Array<Record<string, any>> = [];
  const replies = [
    { content: 'Visit the gallery at 2 pm, then get coffee nearby.', decision: null, sources: [], missingQuestions: [], researched: false, planningReady: true },
    { content: 'Nice idea!', decision: null, sources: [], missingQuestions: [], researched: false, memoryNotes: [], newSuggestion: null },
  ];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    requests.push(request);
    const reply = replies.shift()!;
    return Response.json({
      id: `fixture-${requests.length}`, status: 'completed', model: 'fixture-model',
      output_text: JSON.stringify(reply),
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply), annotations: [] }] }],
    });
  });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  const state = workspace();

  const planReply = await ai.replyToPlanChat({ workspace: state, planId: 'plan', messages: [], userText: 'What should we do?' });
  const generalReply = await ai.replyToPlanChat({ workspace: state, planId: null, messages: [], userText: 'How are you?' });

  assert.equal(planReply.planningReady, true);
  assert.match(requests[0].input[0].content, /include the practical details needed to follow it/);
  assert.match(requests[0].input[0].content, /Write warm, plain English/);
  assert.doesNotMatch(requests[0].input[0].content, /Lead with the answer/);
  assert.match(requests[1].input[0].content, /aim for one to three sentences/);
  assert.match(requests[1].input[0].content, /Lead with the answer or first useful action/);
  assert(requests[0].text.format.schema.required.includes('planningReady'));
  assert.equal(Object.hasOwn(requests[1].text.format.schema.properties, 'planningReady'), false);
  assert.equal(Object.hasOwn(generalReply, 'planningReady'), false);
});

test('new idea and tonight prompts lead with an action and keep descriptions short', async (t) => {
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    prompts.push(request.input[0].content);
    const text = JSON.stringify({ title: 'Make pizza together', detail: 'Pick a topping for each other.' });
    return Response.json({
      id: 'fixture-idea', status: 'completed', model: 'fixture-model', output_text: text,
      output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }],
    });
  });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  const state = workspace();

  const idea = await ai.suggestDateIdea(state);
  const tonight = await ai.replyToPlanChat({ workspace: state, planId: null, messages: [], userText: 'What should we do tonight?' });

  assert.equal(idea.detail, 'Pick a topping for each other.');
  assert.equal(tonight.suggestion?.title, 'Make pizza together');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /one short sentence with a concrete first step/);
  assert.match(prompts[0], /short, literal title/);
  assert.match(prompts[0], /Write warm, plain English/);
  assert.match(prompts[1], /Lead with the answer or first useful action/);
});

test('missing planning questions force planningReady false even if the model marks it true', async (t) => {
  const reply = { content: 'We could go out.', decision: null, sources: [], missingQuestions: ['Which evening works?'], researched: false, planningReady: true };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    id: 'fixture-response', status: 'completed', model: 'fixture-model',
    output_text: JSON.stringify(reply),
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply), annotations: [] }] }],
  }));
  const ai = createAi({ getApiKey: () => 'fixture-key' });

  const result = await ai.replyToPlanChat({ workspace: workspace(), planId: 'plan', messages: [], userText: 'Could we plan something?' });

  assert.equal(result.planningReady, false);
});

test('only approved planning details are sent to the model, without unconfirmed notes or review text', async t => {
  const contexts: Array<Record<string, unknown>> = [];
  const output = JSON.stringify({ content: 'Here is a draft.', decision: null, sources: [], missingQuestions: [], researched: false, planningReady: true });
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    contexts.push(JSON.parse(JSON.parse(String(init.body)).input[1].content));
    return Response.json({ id: 'fixture', status: 'completed', output_text: output,
      output: [{ type: 'message', content: [{ type: 'output_text', text: output, annotations: [] }] }] });
  });
  const ai = createAi({ getApiKey: () => 'fixture-key' });
  const state = workspace();
  state.planningPreferences = { location: 'Newcastle city centre', budget: '£20 each' };
  state.dateMemory = ['We like galleries.', 'Our budget is £20 each.'];
  const input = { workspace: state, planId: 'plan', userText: 'Plan a gallery date.', messages: [{
    id: 'review', role: 'assistant' as const, content: 'Saved location Newcastle city centre', planId: 'plan', createdAt: '2026-12-07T00:06:00Z',
    planningPreferenceReview: { values: state.planningPreferences },
  }] };
  await ai.replyToPlanChat(input);
  await ai.replyToPlanChat({ ...input, planningDetails: { location: 'Newcastle city centre' } });
  assert.deepEqual(contexts.map(value => value.planningDetails), [{}, { location: 'Newcastle city centre' }]);
  assert.deepEqual(contexts[0].dateMemory, ['We like galleries.']);
  assert.deepEqual(contexts[0].priorMessages, []);
  assert.doesNotMatch(JSON.stringify(contexts[0]), /Newcastle|£20/);
});
