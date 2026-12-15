import assert from 'node:assert/strict';
import test from 'node:test';
import OpenAI from 'openai';
import type { DateCard, Idea, Plan, ResearchMode, Suggestion, Workspace } from '../lib/domain';
import { extractDateMemoryNotes } from '../lib/server/date-memory';
import { suggestionDay } from '../lib/daily-suggestions';
import { addDays, getOccupiedPlanDates } from '../lib/rules';
import { canFinalizePlanReply } from '../lib/planning';
import { createWorkspaceApi, type WorkspaceApiDependencies } from '../lib/server/workspace-api';
import type { ResearchPlanningInput } from '../lib/server/research-core';

type Row = Record<string, unknown>;
const workspaceId = '00000000-0000-4000-8000-000000000001';
const viewer = 'fixture-viewer';
const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1_000)
  .toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

function fixture(ideas: Idea[], suggestion?: Suggestion, aiOverrides: Partial<WorkspaceApiDependencies['ai']> = {}, beforeIdeaInsert?: () => Promise<void>) {
  let signedInMember = viewer;
  let aiCalls = 0;
  const researchModes: Array<ResearchMode | undefined> = [];
  const researchInputs: Array<{ text: string; planning?: ResearchPlanningInput }> = [];
  let timestamp = 0;
  const date = () => new Date(Date.UTC(2020, 0, 1, 0, 0, timestamp++)).toISOString();
  const entry = (kind: string, data: Idea | Suggestion): Row => ({
    kind, id: data.id, workspace_id: workspaceId, created_at: date(), data,
  });
  const members = [viewer, 'fixture-partner'].map(user_id => ({
    user_id, workspace_id: workspaceId, available_dates: [tomorrow],
  }));
  const entries = [...ideas.map(idea => entry('idea', idea)), ...(suggestion ? [entry('suggestion', suggestion)] : [])];
  function from(table: string) {
    const rows: Row[] = table === 'members' ? members : entries;
    const filters: Array<(row: Row) => boolean> = [];
    const sorting: { key: string; ascending: boolean }[] = [];
    let mutate: ((selected: Row[]) => Row[]) | undefined;
    let rowLimit: number | undefined;
    let rowOffset = 0;
    const pick = (row: Row, key: string) => {
      const [column, field] = key.split(/->>?/);
      const value = field ? (row[column] as Row | undefined)?.[field] : row[column];
      return key.includes('->>') && value != null ? String(value) : value;
    };
    const execute = () => {
      const selected = rows.filter(row => filters.every(filter => filter(row)));
      for (const { key, ascending } of [...sorting].reverse()) {
        selected.sort((left, right) => String(pick(left, key)).localeCompare(String(pick(right, key))) * (ascending ? 1 : -1));
      }
      return { data: mutate?.(selected) ?? selected.slice(rowOffset, rowLimit), error: null };
    };
    const query = {
      select() { return this; },
      eq(key: string, value: unknown) { filters.push(row => pick(row, key) === value); return this; },
      neq(key: string, value: unknown) { filters.push(row => pick(row, key) !== value); return this; },
      is(key: string, value: null) { filters.push(row => pick(row, key) == null && value === null); return this; },
      not(key: string, operator: string, value: null) {
        assert.equal(operator, 'is');
        assert.equal(value, null);
        const [column, field] = key.split('->');
        filters.push(row => (row[column] as Row)?.[field] != null);
        return this;
      },
      limit(count: number) { rowLimit = count; return this; },
      range(from: number, through: number) { rowOffset = from; rowLimit = through + 1; return this; },
      in(key: string, values: unknown[]) { filters.push(row => values.includes(pick(row, key))); return this; },
      order(key: string, { ascending }: { ascending: boolean }) { sorting.push({ key, ascending }); return this; },
      async maybeSingle() { return { data: structuredClone(execute().data[0] ?? null), error: null }; },
      async insert(row: Row) {
        if (row.kind === 'idea' && beforeIdeaInsert) await beforeIdeaInsert();
        if (rows.some(item => item.id === row.id)) return { error: { code: '23505' } };
        if (row.kind === 'suggestion' && rows.some(item => item.kind === 'suggestion' && item.workspace_id === row.workspace_id)) {
          return { error: { code: '23505' } };
        }
        rows.push({ created_at: date(), ...row });
        return { error: null };
      },
      update(values: Row) { mutate = selected => selected.map(row => Object.assign(row, values)); return this; },
      delete() {
        mutate = selected => { for (const row of selected) rows.splice(rows.indexOf(row), 1); return selected; };
        return this;
      },
      then(resolve: (result: ReturnType<typeof execute>) => unknown) { return Promise.resolve(execute()).then(resolve); },
    };
    return query;
  }
  const db = {
    from,
    auth: { getUser: async () => ({ data: { user: { id: signedInMember } }, error: null }) },
    rpc: async (name: string) => ({ data: name !== 'consume_ai_budget', error: null }),
  };
  const api = createWorkspaceApi({
    userClient: async () => db,
    adminClient: () => db,
    ai: {
      hasOpenAiKey: () => true,
      replyToPlanChat: async () => { aiCalls++; return { content: 'A fixture reply.' }; },
      classifyIdea: async () => ({ category: 'Other', durationDays: 1, leadDays: 0, months: [] }),
      ...aiOverrides,
    },
    research: { beginResearch: async (_spaceId: string, _workspace: Workspace, _planId: string, text: string, mode?: ResearchMode, planning?: ResearchPlanningInput) => {
      researchModes.push(mode);
      researchInputs.push({ text, planning });
      return 'started';
    }, cancelResearch: async () => 'cancelled', researchJobs: async () => [] },
  } as unknown as WorkspaceApiDependencies);

  async function act(body: Row, status = 200): Promise<Workspace> {
    const response = await api.POST(new Request('https://example.test/api/workspace', {
      method: 'POST', body: JSON.stringify(body),
    }));
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return payload as Workspace;
  }
  async function get(): Promise<Workspace> {
    const response = await api.GET();
    assert.equal(response.status, 200);
    return response.json();
  }
  return { act, get, entries, members, researchModes, researchInputs, signInAs: (memberId: string) => { signedInMember = memberId; }, get aiCalls() { return aiCalls; } };
}

test('an undated large decision is offered a full range when both calendars have been updated', async () => {
  const space = fixture([]);
  const { plans: [trip], planDateSuggestions } = await space.act({
    action: 'addPlan', title: 'Europe break', scale: 'large', durationDays: 4, date: null,
  });
  assert.deepEqual(planDateSuggestions?.[trip.id], { date: null, reason: 'availability' });
  const start = addDays(tomorrow, 35);
  const dates = Array.from({ length: 4 }, (_, index) => addDays(start, index));
  space.members[0].available_dates = dates;
  assert.equal((await space.get()).planDateSuggestions?.[trip.id]?.date, null);
  space.members[1].available_dates = dates;
  const offered = (await space.get()).planDateSuggestions?.[trip.id]?.date;
  assert.equal(offered, start);
  await space.act({ action: 'setPlanDate', id: trip.id, date: addDays(start, 1), automaticDate: true }, 409);
  const booked = await space.act({ action: 'setPlanDate', id: trip.id, date: offered, automaticDate: true });
  assert.deepEqual([...getOccupiedPlanDates(booked)], dates);
  assert.equal(booked.planDateSuggestions?.[trip.id], undefined);
});

test('a large chat suggestion keeps an explicitly open date and its duration when accepted', async () => {
  const space = fixture([], undefined, {
    replyToPlanChat: async () => ({ content: 'Try a three-night Europe break.', newSuggestion: {
      title: 'Europe break', detail: 'Three nights away.', scale: 'large', durationDays: 4, dateOpen: true,
    } }),
  });
  const chat = await space.act({ action: 'chat', text: 'A large idea, but leave the date open.' });
  const suggestion = chat.messages.find(message => message.suggestion)?.suggestion;
  assert.equal(suggestion?.date, null);
  assert.equal(suggestion?.durationDays, 4);
  const { plans: [trip] } = await space.act({ action: 'acceptSuggestion', suggestion, date: null });
  assert.equal(trip.date, null);
  assert.equal(trip.scale, 'large');
  assert.equal(trip.durationDays, 4);
});

test('passes the selected live research tier through and keeps Standard for old clients', async () => {
  const space = fixture([]);
  const { plans: [plan] } = await space.act({ action: 'addPlan', title: 'Board-game café', date: null });
  const request = { action: 'chat', planId: plan.id, text: 'Find us a suitable café.', research: true };
  await space.act({ ...request, researchMode: 'flex' });
  await space.act(request);
  await space.act({ ...request, researchMode: 'batch' }, 400);
  await space.act({ ...request, research: false, researchMode: 'flex' }, 400);
  assert.deepEqual(space.researchModes, ['flex', 'standard']);
  assert.equal(space.aiCalls, 0);
});

test('manual adds reuse an existing normalized title, enrich empty notes and retain the category', async () => {
  const existing = savedIdea('Saturday Café');
  let classifications = 0;
  const space = fixture([existing], undefined, {
    classifyIdea: async () => { classifications++; return { category: 'Other', durationDays: 1, leadDays: 0, months: [] }; },
  });
  await space.act({ action: 'addIdea', text: 'saturday cafe!', notes: 'Try the afternoon menu.' });
  await space.act({ action: 'addIdea', text: 'SATURDAY CAFE', notes: 'Do not overwrite the first note.' });
  const result = await space.get();
  assert.equal(result.ideas.length, 1);
  assert.equal(result.ideas[0].id, existing.id);
  assert.equal(result.ideas[0].category, existing.category);
  assert.equal(result.ideas[0].notes, 'Try the afternoon menu.');
  assert.equal(classifications, 0);
});

test('Date Cards use the requested source and save ideas or decisions without an extra AI call', async () => {
  const existing = savedIdea('Board-game café');
  const card: DateCard = {
    id: crypto.randomUUID(), title: 'Pantry tasting menu', category: 'Food', ideaId: null,
    what: 'Make three small dishes from your pantry.', fit: 'A shared creative activity at home.', start: 'Choose one ingredient each.',
  };
  const requests: unknown[] = [];
  const space = fixture([existing], undefined, {
    generateDateCards: async (_workspace, source, seenTitles) => {
      requests.push({ source, seenTitles });
      return [card];
    },
    classifyIdea: async () => { throw new Error('Date Cards already have their category'); },
  });
  const { dateCards } = await space.act({ action: 'loadDateCards', source: 'new', seenTitles: [existing.title] });
  assert.deepEqual(dateCards, [card]);
  assert.deepEqual(requests, [{ source: 'new', seenTitles: [existing.title] }]);
  const update = await space.act({ action: 'saveDateCardIdea', card: { ...card, id: crypto.randomUUID(), title: 'Ignored client title', ideaId: existing.id } });
  assert.equal(update.ideaSaveResult, 'updated');
  assert.equal(update.ideas.find(idea => idea.id === existing.id)?.notes, `${card.what}\n\n${card.start}`);
  const duplicate = await space.act({ action: 'saveDateCardIdea', card: { ...card, id: crypto.randomUUID(), title: existing.title, what: 'Keep some new notes.' } });
  assert.equal(duplicate.ideaSaveResult, 'existing');
  assert.equal(duplicate.ideas.find(idea => idea.id === existing.id)?.notes, `${card.what}\n\n${card.start}`);
  await space.act({ action: 'makeDateCardPlan', card, date: tomorrow });
  await space.act({ action: 'saveDateCardIdea', card }, 409);
  await space.act({ action: 'makeDateCardPlan', card, date: tomorrow }, 409);
  await space.act({ action: 'makeDateCardPlan', card: { ...card, ideaId: crypto.randomUUID() }, date: tomorrow }, 409);
  const updated = await space.get();
  assert.deepEqual(updated.ideas.map(idea => idea.title), [existing.title]);
  assert.equal(updated.plans.length, 1);
  assert.equal(updated.plans[0].title, card.title);
  assert.equal(updated.plans[0].date, tomorrow);
  assert.match(updated.plans[0].notes, /Choose one ingredient each/);
  assert.equal(space.aiCalls, 0);
  assert.deepEqual(space.researchModes, []);
});

test('a reserved card rejects overlapping save, plan and navigation requests', async () => {
  const card: DateCard = { id: crypto.randomUUID(), title: 'Overlap', category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' };
  const next = { ...card, id: crypto.randomUUID(), title: 'Next' };
  let started!: () => void;
  let release!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const space = fixture([], undefined, { generateDateCards: async () => [card, next] }, async () => { started(); await gate; });
  await space.act({ action: 'startDateDeck', source: 'new' });
  const saving = space.act({ action: 'saveDateCardIdea', card, sharedDeck: true });
  await began;
  await space.act({ action: 'saveDateCardIdea', card, sharedDeck: true }, 409);
  await space.act({ action: 'makeDateCardPlan', card, date: tomorrow, sharedDeck: true }, 409);
  await space.act({ action: 'advanceDateDeck', expectedCardId: card.id }, 409);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31_000;
    await space.act({ action: 'advanceDateDeck', expectedCardId: card.id });
    await space.act({ action: 'makeDateCardPlan', card, date: tomorrow }, 409);
  } finally {
    Date.now = realNow;
  }
  release();
  await saving;
  const result = await space.get();
  assert.equal(result.ideas.length, 1);
  assert.equal(result.plans.length, 0);
  assert.equal(result.dateDeck?.cards[result.dateDeck.index].id, next.id);
  await space.act({ action: 'makeDateCardPlan', card, date: tomorrow, sharedDeck: true }, 409);
});

test('navigation wins over a stale save, while going back allows saving', async () => {
  const card: DateCard = { id: crypto.randomUUID(), title: 'First', category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' };
  const next = { ...card, id: crypto.randomUUID(), title: 'Next' };
  const space = fixture([], undefined, { generateDateCards: async () => [card, next] });
  await space.act({ action: 'startDateDeck', source: 'new' });
  await space.act({ action: 'advanceDateDeck', expectedCardId: card.id });
  await space.act({ action: 'saveDateCardIdea', card, sharedDeck: true }, 409);
  await space.act({ action: 'previousDateCard', expectedCardId: next.id });
  const saved = await space.act({ action: 'saveDateCardIdea', card, sharedDeck: true });
  assert.equal(saved.ideas.length, 1);
  assert.equal(saved.dateDeck?.cards[saved.dateDeck.index].id, next.id);
});

test('keeping a saved card permits going back; confirmed deletion removes the idea and preserves its booked trip', async () => {
  const idea = { ...savedIdea('Coastal weekend'), durationDays: 3 };
  const card: DateCard = { id: crypto.randomUUID(), title: idea.title, ideaId: idea.id, category: 'Travel', what: 'Visit the coast.', fit: 'A trip together.', start: 'Choose transport.' };
  const next = { ...card, id: crypto.randomUUID(), title: 'Go bowling', category: 'Entertainment' as const, ideaId: null };
  const space = fixture([idea], undefined, { generateDateCards: async () => [card, next] });
  await space.act({ action: 'startDateDeck', source: 'saved' });
  const kept = await space.act({ action: 'advanceDateDeck', expectedCardId: card.id });
  assert.equal(kept.ideas[0]?.id, idea.id);
  await space.act({ action: 'removeDateCardIdea', expectedCardId: card.id }, 409);
  await space.act({ action: 'removeDateCardIdea', expectedCardId: next.id }, 409);
  await space.act({ action: 'previousDateCard', expectedCardId: next.id });
  const booked = await space.act({ action: 'addPlan', title: idea.title, date: tomorrow });
  const bookedRow = space.entries.find(row => row.id === booked.plans[0].id)!;
  bookedRow.data = { ...booked.plans[0], ideaId: idea.id };
  const deleted = await space.act({ action: 'removeDateCardIdea', expectedCardId: card.id });
  assert.deepEqual(deleted.ideas, []);
  assert.deepEqual(deleted.dateDeck?.cards.map(item => item.id), [next.id]);
  assert.equal(deleted.plans[0].id, booked.plans[0].id);
  assert.deepEqual([...getOccupiedPlanDates(deleted)], [tomorrow, addDays(tomorrow, 1), addDays(tomorrow, 2)]);
  await space.act({ action: 'removeDateCardIdea', expectedCardId: card.id }, 409);
});

test('deleting the last ready card waits for a refill without reviving the deleted idea', async () => {
  const idea = savedIdea('Pottery painting');
  const card: DateCard = { id: crypto.randomUUID(), title: idea.title, ideaId: idea.id, category: 'Culture', what: 'Paint a mug.', fit: 'A quiet activity.', start: 'Find a studio.' };
  const previous = { ...card, id: crypto.randomUUID(), title: 'Go bowling', ideaId: null };
  const next = { ...previous, id: crypto.randomUUID(), title: 'Find a gallery' };
  let started!: () => void;
  let release!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const space = fixture([idea], undefined, { generateDateCards: async () => {
    if (++calls === 1) return [previous, card];
    started(); await gate;
    return [{ ...card, id: crypto.randomUUID(), title: 'Paint a mug' }, next];
  } });
  await space.act({ action: 'startDateDeck', source: 'saved' });
  await space.act({ action: 'advanceDateDeck', expectedCardId: previous.id });
  const refill = space.act({ action: 'fillDateDeck' });
  await began;
  const deleted = await space.act({ action: 'removeDateCardIdea', expectedCardId: card.id });
  assert.equal(deleted.dateDeck?.waitingForNext, true);
  release();
  const result = await refill;
  assert.deepEqual(result.dateDeck?.cards.map(item => item.id), [previous.id, next.id]);
  assert.equal(result.dateDeck?.cards[result.dateDeck.index].id, next.id);
});

test('a changed automatic Date Card day must be reviewed before saving a decision', async () => {
  const card: DateCard = { id: crypto.randomUUID(), title: 'Browse a gallery', ideaId: null, category: 'Culture', what: 'See art.', fit: 'A quiet activity.', start: 'Pick a gallery.' };
  const space = fixture([], undefined, { generateDateCards: async () => [card] });
  await space.act({ action: 'startDateDeck', source: 'new' });
  await space.act({ action: 'addPlan', title: 'Already booked', date: tomorrow });
  const proposed = { action: 'makeDateCardPlan', card, date: tomorrow, sharedDeck: true };
  const rejected = await space.act({ ...proposed, automaticDate: true }, 409);
  assert.match((rejected as unknown as { error: string }).error, /suggested day changed/i);
  const explicit = await space.act({ ...proposed, automaticDate: false });
  assert.equal(explicit.plans.find(plan => plan.title === card.title)?.date, tomorrow);
});

test('an edited Date Card range is saved as the dates the couple chose', async () => {
  const card: DateCard = { id: crypto.randomUUID(), title: 'European holiday', ideaId: null, category: 'Travel',
    scale: 'large', durationDays: 3, what: 'Visit Lisbon.', fit: 'Time to explore together.', start: 'Choose transport.' };
  const space = fixture([], undefined, { generateDateCards: async () => [card] });
  const days = Array.from({ length: 3 }, (_, offset) => addDays(tomorrow, offset));
  space.members.forEach(member => { member.available_dates = days; });
  await space.act({ action: 'startDateDeck', source: 'new' });
  const action = { action: 'makeDateCardPlan', card, date: tomorrow, durationDays: 4, scale: 'large', sharedDeck: true };
  await space.act({ ...action, automaticDate: true }, 409);
  const saved = await space.act({ ...action, automaticDate: false });
  assert.equal(saved.plans[0].durationDays, 4);
  assert.deepEqual([...getOccupiedPlanDates(saved)], [...days, addDays(tomorrow, 3)]);
});

test('Decision edits keep a single-day plan locked to one day', async () => {
  const space = fixture([]);
  const { plans: [plan] } = await space.act({ action: 'addPlan', title: 'Make pizza', date: tomorrow, scale: 'small' });
  const edited = await space.act({ action: 'editPlan', id: plan.id, date: tomorrow, title: plan.title, notes: '', scale: 'small', durationDays: 3 });
  assert.equal(edited.plans[0].durationDays, 1);
});

test('Date Cards share one claimed batch and stale navigation does not skip cards', async () => {
  const cards: DateCard[] = ['One', 'Two', 'Three'].map(title => ({
    id: crypto.randomUUID(), title, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.',
  }));
  let calls = 0;
  let release!: () => void;
  let started!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const space = fixture([], undefined, { generateDateCards: async () => { calls++; started(); await gate; return cards; } });
  const first = space.act({ action: 'startDateDeck', source: 'new' });
  await began;
  const simultaneous = await space.act({ action: 'startDateDeck', source: 'new' });
  assert.equal(simultaneous.dateDeck?.pending, true);
  assert.equal(calls, 1);
  release();
  const loaded = await first;
  assert.equal(loaded.dateDeck?.cards[0].id, cards[0].id);
  await space.act({ action: 'startDateDeck', source: 'new' });
  assert.equal(calls, 1);
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[0].id });
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[0].id }, 409);
  assert.equal((await space.get()).dateDeck?.index, 1);
  space.signInAs('fixture-partner');
  assert.equal((await space.get()).dateDeck?.cards[1].id, cards[1].id);
  const previous = await space.act({ action: 'previousDateCard', expectedCardId: cards[1].id });
  assert.equal(previous.dateDeck?.index, 0);
  const forward = await space.act({ action: 'advanceDateDeck', expectedCardId: cards[0].id });
  assert.equal(forward.dateDeck?.cards[forward.dateDeck.index].id, cards[1].id);
  assert.equal(calls, 1);
});

test('a failed Date Card batch releases its claim for an explicit retry', async () => {
  let calls = 0;
  const card: DateCard = { id: crypto.randomUUID(), title: 'Retry', category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' };
  const space = fixture([], undefined, { generateDateCards: async () => {
    if (++calls === 1) throw new Error('temporary failure');
    return [card];
  } });
  await space.act({ action: 'startDateDeck', source: 'new' }, 503);
  assert.equal((await space.get()).dateDeck?.pending, false);
  assert.equal((await space.act({ action: 'startDateDeck', source: 'new' })).dateDeck?.cards[0].id, card.id);
  assert.equal(calls, 2);
});

test('an explicit retry of a failed fill is marked and limited to one generated card', async () => {
  const idea = savedIdea('Board-game café');
  const card: DateCard = { id: crypto.randomUUID(), title: idea.title, category: 'Food', ideaId: idea.id, what: 'Play together.', fit: 'It suits the saved idea.', start: 'Choose a game.' };
  const retryCard: DateCard = { id: crypto.randomUUID(), title: 'A home tasting night', category: 'Food', ideaId: null, what: 'Make small dishes.', fit: 'It is easy to arrange.', start: 'Choose ingredients.' };
  const calls: Array<{ source: string; count: number | undefined; retry: boolean | undefined }> = [];
  const space = fixture([idea], undefined, { generateDateCards: async (_workspace, source, _seen, count, retry) => {
    calls.push({ source, count, retry });
    if (source === 'saved') return [card];
    if (!retry) throw new Error('temporary failure');
    return [retryCard];
  } });
  await space.act({ action: 'startDateDeck', source: 'saved' });
  await space.act({ action: 'fillDateDeck' }, 503);
  const result = await space.act({ action: 'fillDateDeck', retry: true });
  assert.deepEqual(calls.map(({ source, count, retry }) => ({ source, count, retry })), [
    { source: 'saved', count: 2, retry: false },
    { source: 'new', count: 2, retry: false },
    { source: 'new', count: 1, retry: true },
  ]);
  assert.ok(result.dateDeck?.cards.some(item => item.id === retryCard.id));
});

test('background fill shares a claim, preserves order and advances a drained queue', async () => {
  const cards: DateCard[] = Array.from({length: 4}, (_, i) => ({ id: crypto.randomUUID(), title: `Queue ${i}`, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' }));
  let calls = 0;
  let release!: () => void;
  let started!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const space = fixture([], undefined, { generateDateCards: async () => {
    if (++calls === 1) return cards.slice(0, 2);
    started(); await gate; return cards.slice(2);
  } });
  await space.act({ action: 'startDateDeck', source: 'new' });
  const fill = space.act({ action: 'fillDateDeck' });
  await began;
  assert.equal((await space.act({ action: 'fillDateDeck' })).dateDeck?.pending, true);
  let state = await space.act({ action: 'advanceDateDeck', expectedCardId: cards[0].id });
  assert.equal(state.dateDeck?.cards[state.dateDeck.index].id, cards[1].id);
  state = await space.act({ action: 'advanceDateDeck', expectedCardId: cards[1].id });
  assert.equal(state.dateDeck?.waitingForNext, true);
  space.signInAs('fixture-partner');
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[1].id }, 409);
  assert.equal((await space.get()).dateDeck?.waitingForNext, true);
  assert.equal(calls, 2);
  release();
  state = await fill;
  assert.deepEqual(state.dateDeck?.cards.map(card => card.id), cards.map(card => card.id));
  assert.equal(state.dateDeck?.cards[state.dateDeck.index].id, cards[2].id);
  assert.equal(state.dateDeck?.waitingForNext, false);
});

test('fill respects the furthest viewed card and accepted titles, including one remaining slot', async () => {
  const card = (title: string): DateCard => ({ id: crypto.randomUUID(), title, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' });
  const initial = Array.from({length: 6}, (_, i) => card(`Buffer ${i}`));
  initial[0].title = 'C++ Date';
  const counts: (number | undefined)[] = [];
  const seen: string[][] = [];
  let calls = 0;
  const space = fixture([], undefined, { generateDateCards: async (_workspace, _source, titles, count) => {
    counts.push(count); seen.push(titles); calls++;
    if (calls === 1) return initial;
    return [card(initial[0].title.toLowerCase()), card(`Extra ${calls}`), card(`Overflow ${calls}`)];
  } });
  await space.act({ action: 'startDateDeck', source: 'new' });
  await space.act({ action: 'fillDateDeck' });
  assert.equal(calls, 1);
  await space.act({ action: 'advanceDateDeck', expectedCardId: initial[0].id });
  let state = await space.act({ action: 'fillDateDeck' });
  assert.equal(counts[1], 1);
  assert.equal(state.dateDeck?.cards.length, 7);
  assert.equal(state.dateDeck?.readyAhead, 5);
  state = await space.act({ action: 'previousDateCard', expectedCardId: initial[1].id });
  assert.equal(state.dateDeck?.readyAhead, 5);
  await space.act({ action: 'fillDateDeck' });
  assert.equal(calls, 2);
  await space.act({ action: 'saveDateCardIdea', card: initial[0] });
  await space.act({ action: 'advanceDateDeck', expectedCardId: initial[1].id });
  state = await space.act({ action: 'fillDateDeck' });
  assert.ok(seen[2].some(title => title.toLowerCase() === initial[0].title.toLowerCase()));
  assert.equal(state.dateDeck?.cards.filter(item => item.title.toLowerCase() === initial[0].title.toLowerCase()).length, 0);
});

test('a failed fill clears shared waiting and a late fill does not override navigation', async () => {
  const cards: DateCard[] = ['First', 'Second', 'Third'].map(title => ({ id: crypto.randomUUID(), title, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' }));
  let calls = 0;
  let release!: () => void;
  let started!: () => void;
  let began = new Promise<void>(resolve => { started = resolve; });
  let gate = new Promise<void>(resolve => { release = resolve; });
  const space = fixture([], undefined, { generateDateCards: async () => {
    calls++;
    if (calls === 1) return cards.slice(0, 2);
    started(); await gate;
    if (calls === 2) throw new Error('temporary failure');
    return [cards[2]];
  } });
  await space.act({ action: 'startDateDeck', source: 'new' });
  let fill = space.act({ action: 'fillDateDeck' }, 503);
  await began;
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[0].id });
  assert.equal((await space.act({ action: 'advanceDateDeck', expectedCardId: cards[1].id })).dateDeck?.waitingForNext, true);
  release(); await fill;
  assert.equal((await space.get()).dateDeck?.waitingForNext, false);
  began = new Promise<void>(resolve => { started = resolve; });
  gate = new Promise<void>(resolve => { release = resolve; });
  fill = space.act({ action: 'fillDateDeck' });
  await began;
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[1].id });
  await space.act({ action: 'previousDateCard', expectedCardId: cards[1].id });
  release();
  const state = await fill;
  assert.equal(state.dateDeck?.cards[state.dateDeck.index].id, cards[0].id);
  assert.deepEqual(state.dateDeck?.cards.map(card => card.id), cards.map(card => card.id));
});

test('one X falls back from exhausted saved ideas to a new card', async () => {
  const card = (title: string): DateCard => ({ id: crypto.randomUUID(), title, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' });
  const first = card('First');
  const next = card('Next');
  const calls: string[] = [];
  const space = fixture([], undefined, { generateDateCards: async (_workspace, source) => {
    calls.push(source);
    return source === 'saved' ? [] : calls.length === 1 ? [first] : [next];
  } });
  await space.act({ action: 'startDateDeck', source: 'new' });
  const result = await space.act({ action: 'advanceDateDeck', expectedCardId: first.id });
  assert.equal(result.dateDeck?.cards[result.dateDeck.index].id, next.id);
  assert.deepEqual(calls, ['new', 'saved', 'new']);
});

test('saved cards leave shared history, retries do not remove the next card, and failed saves retain the card', async () => {
  const cards: DateCard[] = ['First', 'Second', 'Third'].map(title => ({ id: crypto.randomUUID(), title, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' }));
  const nextCard = { ...cards[0], id: crypto.randomUUID(), title: 'Fourth' };
  let batches = 0;
  const space = fixture([], undefined, { generateDateCards: async () => ++batches === 1 ? cards : [nextCard] });
  await space.act({ action: 'startDateDeck', source: 'new' });
  await space.act({ action: 'makeDateCardPlan', card: cards[0], date: '2000-01-01' }, 400);
  assert.equal((await space.get()).dateDeck?.cards[0].id, cards[0].id);
  let result = await space.act({ action: 'saveDateCardIdea', card: cards[0] });
  assert.equal(result.ideaSaveResult, 'created');
  assert.equal(result.dateDeck?.cards[result.dateDeck.index].id, cards[1].id);
  await space.act({ action: 'saveDateCardIdea', card: cards[0] }, 409);
  assert.equal((await space.get()).dateDeck?.cards[0].id, cards[1].id);
  space.signInAs('fixture-partner');
  result = await space.act({ action: 'makeDateCardPlan', card: cards[1], date: tomorrow });
  assert.deepEqual(result.dateDeck?.cards.map(card => card.id), [cards[2].id]);
  await space.act({ action: 'makeDateCardPlan', card: cards[1], date: tomorrow }, 409);
  assert.equal((await space.get()).dateDeck?.cards[0].id, cards[2].id);
  result = await space.act({ action: 'saveDateCardIdea', card: cards[2] });
  assert.deepEqual(result.dateDeck?.cards, []);
  result = await space.act({ action: 'startDateDeck', source: 'new' });
  assert.deepEqual(result.dateDeck?.cards.map(card => card.id), [nextCard.id]);
});

test('history retains only three previous cards and remembers removed titles for generation', async () => {
  const cards: DateCard[] = Array.from({length: 6}, (_, i) => ({ id: crypto.randomUUID(), title: `Card ${i}`, category: 'Food', ideaId: null, what: 'Make it.', fit: 'Enjoy it.', start: 'Start together.' }));
  const seen: string[][] = [];
  const space = fixture([], undefined, { generateDateCards: async (_workspace, _source, titles) => { seen.push(titles); return seen.length === 1 ? cards : []; } });
  await space.act({ action: 'startDateDeck', source: 'new' });
  for (let i = 0; i < 5; i++) await space.act({ action: 'advanceDateDeck', expectedCardId: cards[i].id });
  let state = await space.get();
  assert.deepEqual(state.dateDeck?.cards.map(card => card.title), cards.slice(2).map(card => card.title));
  for (let i = 5; i > 2; i--) state = await space.act({ action: 'previousDateCard', expectedCardId: cards[i].id });
  state = await space.act({ action: 'previousDateCard', expectedCardId: cards[2].id });
  assert.equal(state.dateDeck?.cards[state.dateDeck.index].id, cards[2].id);
  await space.act({ action: 'saveDateCardIdea', card: cards[2] });
  for (let i = 3; i < 5; i++) await space.act({ action: 'advanceDateDeck', expectedCardId: cards[i].id });
  await space.act({ action: 'advanceDateDeck', expectedCardId: cards[5].id });
  assert.ok(seen[1].includes(cards[0].title));
  assert.ok(seen[1].includes(cards[2].title));
});

function savedIdea(title: string): Idea {
  return { id: crypto.randomUUID(), title, notes: '', category: 'Food', leadDays: 0, durationDays: 1, months: [], createdAt: '2020-01-01T00:00:00Z' };
}

test('plan memory saves only an unambiguous food-needs answer or explicit durable couple preference', () => {
  assert.deepEqual(extractDateMemoryNotes('no', 'Do either of you have any food allergies or dietary restrictions?'), [
    'No food allergies reported',
  ]);
  assert.deepEqual(extractDateMemoryNotes('yok', 'Any dietary restrictions?'), [
    'No dietary restrictions reported',
  ]);
  assert.deepEqual(extractDateMemoryNotes('no', 'What city or area and budget should I plan around? Any dietary or access needs?'), []);
  assert.deepEqual(extractDateMemoryNotes('no', 'Do either of you have any allergies?'), []);
  assert.deepEqual(extractDateMemoryNotes('Newcastle city centre, £15-20, no extra needs', 'What city or area and budget should I plan around? Any dietary or access needs?'), []);
  assert.deepEqual(extractDateMemoryNotes('We both prefer quiet cafés.'), ['We both prefer quiet cafés.']);
  assert.deepEqual(extractDateMemoryNotes('We both need peanut-free restaurants.'), ['We both need peanut-free restaurants.']);
  assert.deepEqual(extractDateMemoryNotes('We have a shellfish allergy.'), ['We have a shellfish allergy.']);
  assert.deepEqual(extractDateMemoryNotes("I'm allergic to peanuts."), []);
});

test('general AI chat accepts older and current clients after the legacy quota is exhausted', async () => {
  const space = fixture([]);
  const first = await space.act({ action: 'chat', text: 'Could we go on a date?', planId: null });
  const second = await space.act({ action: 'chat', text: 'Somewhere nearby, please.' });
  assert.equal(first.messages[0].planId, null);
  assert.equal(second.messages.length, 4);
  assert.equal(space.aiCalls, 2);
});

test('a clear Plan together answer is in shared memory while live research is starting', async () => {
  const space = fixture([], undefined, {
    replyToPlanChat: async () => ({ content: 'Do either of you have any food allergies?' }),
  });
  const { plans: [plan] } = await space.act({ action: 'addPlan', title: 'Board-game café', date: null });
  await space.act({ action: 'chat', planId: plan.id, text: 'Help us plan this.' });
  await space.act({ action: 'chat', planId: plan.id, text: 'None.', research: true });
  space.signInAs('fixture-partner');
  assert.deepEqual((await space.get()).dateMemory, ['No food allergies reported']);
});

test('a new plan asks to use shared defaults and applies budget corrections without keeping the old value', async () => {
  const aiDetails: unknown[] = [];
  const space = fixture([], undefined, {
    replyToPlanChat: async input => { aiDetails.push(input.planningDetails); return { content: 'A fixture plan.' }; },
  });
  const first = await space.act({ action: 'addPlan', title: 'Ice skating', date: null });
  await space.act({ action: 'chat', planId: first.plans[0].id,
    text: 'Our current location is Newcastle city centre, our budget is usually £15–20 but can be flexible, and no access needs' });
  const seeded = (await space.get()).planningPreferences!;
  assert.match(seeded.location ?? '', /Newcastle city centre/i);
  assert.match(seeded.budget ?? '', /15.*20.*flexible/i);
  assert.match(seeded.access ?? '', /no access/i);

  space.signInAs('fixture-partner');
  const { plans } = await space.act({ action: 'addPlan', title: 'Find a restaurant', date: null });
  const planId = plans.find(plan => plan.title === 'Find a restaurant')!.id;
  const request = { action: 'chat', planId };
  const review = await space.act({ ...request, text: 'Help us plan dinner.' });
  assert.deepEqual(review.messages.at(-1)?.planningPreferenceReview?.values, seeded);
  assert.equal(canFinalizePlanReply(review.messages.at(-1)!), false);
  assert.equal(aiDetails.length, 1);

  const corrected = await space.act({ ...request, text: 'Budget is now £30 each.' });
  assert.match(corrected.planningPreferences?.budget ?? '', /£30 each/);
  assert.deepEqual(corrected.messages.at(-1)?.planningPreferenceReview?.values, corrected.planningPreferences);
  assert.equal(aiDetails.length, 1);
  await space.act({ ...request, text: 'Yes, use these preferences.', preferenceReviewId: review.messages.at(-1)?.id }, 409);
  assert.equal(aiDetails.length, 1);
  await space.act({ ...request, text: 'Yes, use these preferences.', preferenceReviewId: corrected.messages.at(-1)?.id });
  assert.deepEqual(aiDetails.at(-1), corrected.planningPreferences);
  assert.equal(aiDetails.length, 2);

  await space.act({ action: 'resetMemory' });
  assert.deepEqual((await space.get()).planningPreferences, {});
});

test('legacy explicit user details are saved and live research waits for approval before using them', async () => {
  const space = fixture([]);
  const { plans: [plan] } = await space.act({ action: 'addPlan', title: 'Movie night', date: null });
  const legacy = { id: crypto.randomUUID(), role: 'user', planId: 'earlier-plan', authorId: viewer, createdAt: '2026-12-07T10:00:00Z',
    content: 'Our current location is Newcastle city centre, our budget is usually £15–20 but can be flexible, and no access needs' };
  space.entries.push({ id: legacy.id, workspace_id: workspaceId, kind: 'message', data: legacy, created_at: legacy.createdAt });
  const profile = (await space.get()).planningPreferences;
  assert.match(profile?.location ?? '', /Newcastle city centre/i);
  const request = { action: 'chat', planId: plan.id, text: 'Find a cinema.', research: true, researchMode: 'flex' };
  const review = await space.act(request);
  assert.deepEqual(review.messages.at(-1)?.planningPreferenceReview?.values, profile);
  assert.equal(space.researchInputs.length, 0);
  await space.act({ action: 'chat', planId: plan.id, text: 'Yes, use these preferences.' });
  assert.deepEqual(space.researchModes, ['flex']);
  assert.deepEqual(space.researchInputs[0].planning?.details, profile);
  assert.equal(space.researchInputs[0].text, request.text);
});

test('declining a preference review does not send stored details in the same conversation', async () => {
  const aiDetails: unknown[] = [];
  const space = fixture([], undefined, {
    replyToPlanChat: async input => { aiDetails.push(input.planningDetails); return { content: 'A fixture reply.' }; },
  });
  await space.act({ action: 'chat', text: 'Our usual budget is £20 each.' });
  const { plans: [plan] } = await space.act({ action: 'addPlan', title: 'Lunch date', date: null });
  const request = { action: 'chat', planId: plan.id };
  const review = await space.act({ ...request, text: 'Help us plan lunch.' });
  assert.ok(review.messages.at(-1)?.planningPreferenceReview);
  await space.act({ ...request, text: 'Use different details.' });
  await space.act({ ...request, text: 'For this date our budget is £50 each.' });
  const result = await space.get();
  assert.match(result.planningPreferences?.budget ?? '', /£20 each/);
  assert.match((aiDetails.at(-1) as { budget: string }).budget, /£50 each/);
});

test('finish planning saves the chosen ready reply on its own decision and keeps the chat editable', async () => {
  const proposal = '**Meet at the gallery.**\n\n- Arrive when it opens.\n- Take a walk after.',
    revised = '**Meet at the gallery at 2 pm.**\n\n- Pick two rooms.\n- Stop for coffee afterwards.';
  const source = { title: 'Gallery', url: 'https://example.test/gallery' };
  const space = fixture([], undefined, {
    replyToPlanChat: async ({ userText }) => userText === 'Where should we start?'
      ? { content: 'Which city are you in?', missingQuestions: ['Which city are you in?'], planningReady: false }
      : { content: userText === 'Make it later' ? revised : proposal, model: 'fixture-luna', sources: [source], planningReady: true },
  });
  const { plans: [gallery] } = await space.act({ action: 'addPlan', title: 'Gallery date', notes: 'Bring a camera', date: tomorrow });
  const { plans } = await space.act({ action: 'addPlan', title: 'Other date', date: null });
  const other = plans.find(plan => plan.id !== gallery.id)!;
  const afterQuestion = await space.act({ action: 'chat', planId: gallery.id, text: 'Where should we start?' });
  const question = afterQuestion.messages.find(message => message.role === 'assistant')!;
  await space.act({ action: 'finishPlanning', planId: gallery.id, messageId: question.id }, 400);
  const first = await space.act({ action: 'chat', planId: gallery.id, text: 'Draft the gallery plan' });
  const recommended = first.messages.find(message => message.content === proposal)!;
  await space.act({ action: 'finishPlanning', planId: other.id, messageId: recommended.id }, 404);
  await space.act({ action: 'finishPlanning', planId: gallery.id, messageId: recommended.id });
  const followUp = await space.act({ action: 'chat', planId: gallery.id, text: 'Make it later' });
  assert.deepEqual(followUp.plans.find(plan => plan.id === gallery.id)?.finalizedPlan, {
    messageId: recommended.id, content: proposal, model: 'fixture-luna', sources: [source],
  });
  const updatedReply = followUp.messages.find(message => message.content === revised)!;
  const saved = await space.act({ action: 'finishPlanning', planId: gallery.id, messageId: updatedReply.id });
  const updatedPlan = saved.plans.find(plan => plan.id === gallery.id)!;
  assert.equal(updatedPlan.finalizedPlan?.content, revised);
  assert.equal(updatedPlan.notes, 'Bring a camera');
  assert.equal(updatedPlan.date, tomorrow);
  assert.equal(updatedPlan.done, false);
  assert.equal(saved.messages.filter(message => message.planId === gallery.id).length, 6);
  assert.deepEqual(space.researchModes, []);
});

test('existing plan chat transcripts can finalize a substantive proposal but not an unanswered question', () => {
  const reply = { id: 'older-reply', role: 'assistant' as const, planId: 'fixture-plan', createdAt: '2026-12-07T00:00:00Z',
    content: 'Meet at the board-game café for a relaxed afternoon together.\n\n**A suggested plan**\n\n- 4–5 pm: Pick a quick game and share a drink at the café.\n- 5–5.30 pm: Take a short walk and catch the Metro home.' };
  assert.equal(canFinalizePlanReply(reply), true);
  assert.equal(canFinalizePlanReply({ ...reply, planningReady: false }), false);
  assert.equal(canFinalizePlanReply({ ...reply, missingQuestions: ['Which city?'] }), false);
  assert.equal(canFinalizePlanReply({ ...reply, planId: null }), false);
});

test('both members’ chat messages retain the authenticated author and replies retain the actual model', async () => {
  const model = 'gpt-6-luna-2026-12-01';
  const space = fixture([], undefined, { replyToPlanChat: async () => ({ content: 'Try the gallery.', model }) });
  await space.act({ action: 'chat', text: 'One message from the owner.', authorId: 'fixture-partner' });
  space.signInAs('fixture-partner');
  const second = await space.act({ action: 'chat', text: 'One message from the partner.', authorId: viewer });

  assert.deepEqual(second.messages.filter(message => message.role === 'user').map(message => message.authorId), [viewer, 'fixture-partner']);
  assert.deepEqual(second.messages.filter(message => message.role === 'assistant').map(message => message.model), [model, model]);
  const plan = (await space.act({ action: 'addPlan', title: 'Gallery visit', date: null })).plans[0];
  const reply = await space.act({ action: 'chat', planId: plan.id, text: 'What time should we go?' });
  const planMessages = reply.messages.filter(message => message.planId === plan.id);
  assert.equal(planMessages.find(message => message.role === 'user')?.authorId, 'fixture-partner');
  assert.equal(planMessages.find(message => message.role === 'assistant')?.model, model);
});

test('general AI chat reports the linked OpenAI project spending limit', async () => {
  const space = fixture([], undefined, {
    replyToPlanChat: async () => {
      throw OpenAI.APIError.generate(429, { error: { code: 'project_spend_limit_exceeded' } }, undefined, new Headers());
    },
  });
  const response = await space.act({ action: 'chat', text: 'Could we go on a date?' }, 429);
  assert.match((response as unknown as { error: string }).error, /OpenAI.*spending limit/);
  assert.equal(space.entries.length, 0);
});

test('a couple can add, edit and delete ideas without changing accepted plans', async () => {
  const space = fixture([]);
  const initial = await space.act({ action: 'addIdea', text: 'Visit the museum' });
  assert.equal(initial.ideas.length, 1);
  const idea = initial.ideas[0];
  await space.act({ action: 'addPlan', title: 'Museum this weekend', date: tomorrow });
  const edited = await space.act({ action: 'editIdea', id: idea.id, title: 'Visit the gallery', notes: 'Take a camera', category: 'Culture' });
  const { updatedAt, ...editedIdea } = edited.ideas[0];
  assert.ok(updatedAt && Number.isFinite(Date.parse(updatedAt)));
  assert.deepEqual(editedIdea, { ...idea, title: 'Visit the gallery', notes: 'Take a camera', category: 'Culture' });
  const deleted = await space.act({ action: 'deleteIdea', id: idea.id });
  assert.equal(deleted.ideas.length, 0);
  assert.equal(deleted.suggestion?.ideaId, idea.id);
  assert.equal(deleted.suggestion?.date, null);
  assert.equal(deleted.plans[0].title, 'Museum this weekend');
});

test('confirming a chat decision books the date on the existing plan and tolerates repeated confirmation', async () => {
  const space = fixture([]);
  const initial = await space.act({ action: 'addPlan', title: 'Pottery Workshop', notes: 'Bring an apron.', date: null });
  const original = initial.plans[0];
  const input = { action: 'saveChatDecision', title: ' pottery workshop ', date: tomorrow };

  const confirmed = await space.act(input);
  const repeated = await space.act(input);

  assert.equal(confirmed.plans.length, 1);
  assert.equal(confirmed.plans[0].id, original.id);
  assert.equal(confirmed.plans[0].createdAt, original.createdAt);
  assert.equal(confirmed.plans[0].notes, original.notes);
  assert.equal(confirmed.plans[0].date, tomorrow);
  assert.deepEqual(repeated.plans, confirmed.plans);
  const withoutNewDate = await space.act({ ...input, date: null });
  assert.equal(withoutNewDate.plans[0].date, tomorrow);
});

test('concurrent chat confirmations and accepting its suggestion reuse the same plan', async () => {
  const title = 'Visit the print studio';
  const space = fixture([], undefined, {
    replyToPlanChat: async () => ({ content: 'Try the print studio.', newSuggestion: { title, detail: 'Make a print together.' } }),
  });
  const chat = await space.act({ action: 'chat', text: 'Give us one idea.' });
  const suggestion = chat.messages.find(message => message.suggestion)?.suggestion;
  assert(suggestion);
  assert.equal(chat.plans.length, 0, 'a chat reply is a draft until the couple confirms it');

  await Promise.all([
    space.act({ action: 'saveChatDecision', title, date: tomorrow }),
    space.act({ action: 'acceptSuggestion', suggestion, date: tomorrow }),
  ]);
  const saved = await space.get();
  assert.equal(saved.plans.length, 1);
  assert.equal(saved.plans[0].date, tomorrow);
  assert.equal((await space.act({ action: 'acceptSuggestion', suggestion, date: tomorrow })).plans[0].id, saved.plans[0].id);
});

test('Decision edits and deletion act only on the selected plan in the couple’s workspace', async () => {
  const space = fixture([]);
  const own = (await space.act({ action: 'addPlan', title: 'Camping weekend', date: null })).plans[0];
  const other = { ...own, id: crypto.randomUUID(), title: 'Another workspace’s plan' };
  space.entries.push({ id: other.id, workspace_id: 'another-space', kind: 'plan', created_at: other.createdAt, data: other });

  const payload = { action: 'editPlan', title: 'Camping and stargazing', notes: 'Bring binoculars.', date: tomorrow };
  await space.act({ ...payload, id: other.id }, 404);
  const edited = await space.act({ ...payload, id: own.id });
  assert.deepEqual(edited.plans, [{ ...own, title: payload.title, notes: payload.notes, date: tomorrow }]);
  await space.act({ action: 'deletePlan', id: other.id }, 404);
  assert.deepEqual((await space.act({ action: 'deletePlan', id: own.id })).plans, []);
  assert(space.entries.some(row => row.id === other.id));
});

test('Generate returns an idea preview and only accepting adds the idea and its notes', async () => {
  const title = 'Try a paper lantern workshop';
  const detail = 'Choose a paper colour and make a lantern each.';
  const model = 'gpt-6-luna-2026-12-01';
  const space = fixture([], undefined, {
    suggestDateIdea: async () => ({ id: crypto.randomUUID(), title, detail, ideaId: null, date: null, origin: 'inspired', model }),
    classifyIdea: async input => {
      assert.equal(input.notes, detail);
      return { category: 'Culture', leadDays: 0, durationDays: 1, months: [] };
    },
  });
  const preview = await space.act({ action: 'generateIdea' });
  assert.deepEqual(preview.generatedIdea, { title, notes: detail, model });
  assert.equal(preview.ideas.length, 0);
  assert.equal(preview.suggestion, null);
  assert.equal((await space.get()).generatedIdea, undefined);

  const added = await space.act({ action: 'addIdea', text: title, notes: detail });
  assert.equal(added.ideas[0].title, title);
  assert.equal(added.ideas[0].notes, detail);
  assert.equal(added.ideas[0].category, 'Culture');
});

test('a new London day publishes one shared recommendation and retains only three dated days', async () => {
  const today = suggestionDay();
  const ideas = ['Dinner', 'Coffee', 'Picnic', 'Bowling', 'Gallery'].map(savedIdea);
  const older = ideas.slice(0, 4).map((idea, index): Suggestion => ({
    id: crypto.randomUUID(), title: idea.title, detail: 'A date idea.', ideaId: idea.id, date: tomorrow, origin: 'saved',
    publishedOn: addDays(today, -index - 1),
  }));
  const initial = { ...older[0], historyFallback: older.slice(1) };
  const space = fixture(ideas, initial);
  const [first, sameDay] = await Promise.all([space.get(), space.get()]);
  assert.equal(first.suggestion?.id, sameDay.suggestion?.id);
  assert.equal(first.suggestion?.publishedOn, today);
  assert.ok(first.suggestion?.ideaId && !older.slice(0, 3).some(item => item.ideaId === first.suggestion?.ideaId));
  assert.deepEqual(first.previousSuggestions?.map(item => item.id), older.slice(0, 3).map(item => item.id));
  await space.act({ action: 'nextSuggestion', id: first.suggestion?.id }, 409);
  await space.act({ action: 'suggestDate', id: first.suggestion?.id }, 409);
  await space.act({ action: 'dismissSuggestion', id: first.suggestion?.id }, 409);
  await space.act({ action: 'acceptSuggestion', suggestion: older[3] }, 409);
  assert.equal((await space.get()).suggestion?.id, first.suggestion?.id);
});

test('accepting the daily recommendation preserves its slot and can be retried safely', async () => {
  const ideas = ['Coffee', 'Bowling'].map(savedIdea);
  const space = fixture(ideas);
  const { suggestion } = await space.get();
  assert.ok(suggestion);
  const action = { action: 'acceptSuggestion', suggestion: { ...suggestion, title: 'Ignored client copy' }, date: null };
  await Promise.all([space.act(action), space.act(action)]);
  const result = await space.get();
  assert.equal(result.suggestion?.id, suggestion.id);
  assert.equal(result.plans.length, 1);
  assert.equal(result.plans[0].title, suggestion.title);
  assert.equal(result.plans[0].date, null);
  assert.deepEqual(result.plans[0].suggestionIds, [suggestion.id]);
});

test('memory uses only evidenced preferences from general chat and carries them to later turns', async () => {
  const remembered = 'We usually prefer quiet cafés.';
  const contexts: Array<string[] | undefined> = [];
  const space = fixture([], undefined, {
    replyToPlanChat: async input => {
      contexts.push(input.workspace.dateMemory);
      if (contexts.length === 1) {
        return { content: 'I’ll keep that in mind.', memoryNotes: [remembered, 'We love nightclubs.', 'Email is example@example.test.'] };
      }
      return { content: 'Try a zine swap at home.', newSuggestion: { title: 'Make and swap miniature zines', detail: 'Trade tiny magazines you draw for each other.' } };
    },
  });
  const anotherCouplesPreference = 'We prefer loud bars.';
  space.entries.push({
    id: crypto.randomUUID(), workspace_id: 'another-space', kind: 'message', created_at: '2020-01-02T00:00:00Z',
    data: { role: 'user', planId: null, content: anotherCouplesPreference, memoryNotes: [anotherCouplesPreference] },
  });
  await space.act({ action: 'chat', text: `${remembered} Email is example@example.test.` });
  const response = await space.act({ action: 'chat', text: 'Bilmiyorum, sen seç.' });
  assert.deepEqual(contexts[0] ?? [], []);
  assert.deepEqual(contexts[1], [remembered]);
  assert(!response.messages.some(message => 'memoryNotes' in message || 'newSuggestion' in message));
  const card = response.messages.at(-1)?.suggestion;
  assert.equal(card?.origin, 'inspired');
  assert.equal(card?.ideaId, null);
  assert.equal(card?.title, 'Make and swap miniature zines');
});

test('new general chats keep two previous conversations and leave plan chats and shared preferences in place', async () => {
  const prompts: string[][] = [];
  const space = fixture([], undefined, {
    replyToPlanChat: async input => {
      prompts.push(input.messages.map(message => message.content));
      return { content: 'Here is an idea.' };
    },
  });
  const preference = 'We usually pick quiet cafés.';
  const legacyId = crypto.randomUUID();
  const planId = crypto.randomUUID();
  const createdAt = '2026-11-01T12:00:00Z';
  for (const data of [
    { id: legacyId, role: 'user', planId: null, content: preference, memoryNotes: [preference], createdAt },
    { id: crypto.randomUUID(), role: 'assistant', planId, content: 'Saved itinerary', createdAt },
  ]) space.entries.push({ id: data.id, workspace_id: workspaceId, kind: 'message', created_at: createdAt, data });

  const initial = await space.get();
  const prior = initial.chatThreads![0].id;
  assert.equal(initial.messages.find(message => message.id === legacyId)?.chatId, prior);
  assert.equal(space.entries.length, 2, 'reading leaves existing rows untouched');
  const first = await space.act({ action: 'newChat' });
  const firstId = first.chatThreads![0].id;
  assert.deepEqual((await space.act({ action: 'newChat' })).chatThreads, first.chatThreads);
  await space.act({ action: 'chat', chatId: firstId, text: 'First thread' });
  assert.deepEqual(prompts.at(-1), []);
  await space.act({ action: 'chat', chatId: prior, text: 'Continue the old thread' });
  assert.deepEqual(prompts.at(-1), [preference]);
  const second = await space.act({ action: 'newChat' });
  await space.act({ action: 'chat', chatId: second.chatThreads![0].id, text: 'Second thread' });
  const third = await space.act({ action: 'newChat' });

  assert.equal(third.chatThreads?.length, 3);
  assert(!third.chatThreads?.some(thread => thread.id === prior));
  assert(!third.messages.some(message => message.chatId === prior));
  assert(!JSON.stringify(space.entries).includes('Continue the old thread'), 'the discarded transcript is removed from storage');
  assert(third.messages.some(message => message.planId === planId && message.content === 'Saved itinerary'));
  assert.deepEqual(third.dateMemory, [preference]);
  const beforeRejectedRequest = prompts.length;
  await space.act({ action: 'chat', chatId: prior, text: 'Do not send this' }, 409);
  assert.equal(prompts.length, beforeRejectedRequest);
});

test('resetting shared memory preserves transcripts and stops a late reply from restoring old preferences', { timeout: 5000 }, async () => {
  const firstPreference = 'We prefer quiet evenings.';
  const latePreference = 'We like pottery.';
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const space = fixture([], undefined, {
    replyToPlanChat: async input => {
      if (input.userText === latePreference) {
        started.resolve();
        await finish.promise;
      }
      return { content: 'Saved as a preference.', memoryNotes: [input.userText] };
    },
  });
  const noted = await space.act({ action: 'chat', text: firstPreference });
  assert.deepEqual(noted.dateMemory, [firstPreference]);
  const delayed = space.act({ action: 'chat', text: latePreference });
  await started.promise;
  try {
    const reset = await space.act({ action: 'resetMemory' });
    assert.deepEqual(reset.dateMemory, []);
    assert(reset.messages.some(message => message.content === firstPreference));
  } finally {
    finish.resolve();
  }
  const completed = await delayed;
  assert.deepEqual(completed.dateMemory, []);
  assert(completed.messages.some(message => message.content === latePreference));
});

test('the first daily recommendation uses an eligible saved idea without starting an AI request', async () => {
  const saved = savedIdea('Quiet cafés');
  const space = fixture([saved], undefined, {
    suggestDateIdea: async () => { throw new Error('Daily suggestions should never start an AI request'); },
  });
  const [first, second] = await Promise.all([space.get(), space.get()]);
  assert.equal(first.suggestion?.ideaId, saved.id);
  assert.equal(first.suggestion?.id, second.suggestion?.id);
  assert.equal(space.entries.filter(row => row.kind === 'suggestion').length, 1);
  assert.equal(space.aiCalls, 0);
});
