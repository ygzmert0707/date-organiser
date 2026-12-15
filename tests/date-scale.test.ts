import assert from 'node:assert/strict';
import test from 'node:test';
import { extractDurationDays, inferDateScale } from '../lib/date-scale';
import { evaluateSuggestedDate, getOccupiedPlanDates, selectSeasonalSuggestion, selectSuggestedDate } from '../lib/rules';
import type { Workspace } from '../lib/domain';

const state = (days: string[]): Workspace => ({
  mode: 'demo', viewerId: 'a', today: '2026-12-06',
  members: ['a', 'b'].map(id => ({ id, name: id, availableDates: days, knownThrough: null })),
  ideas: [], plans: [], messages: [], suggestion: null, availabilityNeedsUpdate: false, pushPublicKey: null,
});
const requirements = { leadDays: 0, durationDays: 1, months: [] };

test('scale windows prefer confirmed dates in the requested period', () => {
  const workspace = state(['2026-12-10', '2026-12-25', '2027-01-07', '2027-01-08']);
  assert.equal(selectSuggestedDate(workspace, { ...requirements, scale: 'small' }), '2026-12-10');
  assert.equal(selectSuggestedDate(workspace, { ...requirements, scale: 'medium' }), '2026-12-25');
  assert.equal(selectSuggestedDate(workspace, { ...requirements, durationDays: 2, scale: 'large' }), '2027-01-07');
  assert.equal(selectSuggestedDate(workspace, { ...requirements, scale: 'large' }), null);
  assert.equal(evaluateSuggestedDate(workspace, { ...requirements, scale: 'large' }).reason, 'duration');
  assert.equal(selectSuggestedDate(workspace, { ...requirements, scale: 'large' }, { allowSingleDayLarge: true }), '2027-01-07');
});

test('large windows require every day jointly available and prefer a free buffer', () => {
  const workspace = state(['2027-01-07', '2027-01-08', '2027-01-15', '2027-01-16']);
  workspace.plans = [{ id: 'p', title: 'Booked', notes: '', date: '2027-01-09', done: false, createdAt: '' }];
  assert.equal(selectSuggestedDate(workspace, { ...requirements, durationDays: 2, scale: 'large' }), '2027-01-15');
  workspace.members[1].availableDates = ['2027-01-07', '2027-01-15'];
  assert.equal(selectSuggestedDate(workspace, { ...requirements, durationDays: 2, scale: 'large' }), null);
});

test('a plan retains its own duration even if the linked idea changes', () => {
  const workspace = state([]);
  workspace.ideas = [{ id: 'i', title: 'Trip', notes: '', category: 'Travel', ...requirements, durationDays: 5, createdAt: '' }];
  workspace.plans = [{ id: 'p', ideaId: 'i', title: 'Trip', notes: '', date: '2026-12-10', durationDays: 2, done: false, createdAt: '' }];
  assert.deepEqual([...getOccupiedPlanDates(workspace)], ['2026-12-10', '2026-12-11']);
});

test('a confirmed single-day large event still uses the large date window', () => {
  const workspace = state(['2026-12-10', '2027-01-14']);
  workspace.ideas = [{ id: 'i', title: 'London arena concert', notes: '', category: 'Entertainment',
    ...requirements, scale: 'large', durationConfirmed: true, createdAt: '' }];
  assert.equal(selectSeasonalSuggestion(workspace)?.date, '2027-01-14');
});

test('duration parsing and explicit scale precedence', () => {
  assert.equal(inferDateScale('a day trip'), 'medium');
  assert.equal(inferDateScale('a large day trip'), 'large');
  assert.equal(inferDateScale('bize orta bir date öner'), 'medium');
  assert.equal(extractDurationDays('two nights in York'), 3);
  assert.equal(extractDurationDays('üç geceliğine Londra'), 4);
  assert.equal(extractDurationDays('3 days away'), 3);
});

test('absence of availability distinguishes incomplete and complete coverage', () => {
  const workspace = state([]);
  assert.equal(evaluateSuggestedDate(workspace, { ...requirements, scale: 'medium' }).reason, 'availability');
  workspace.members.forEach(member => { member.knownThrough = '2027-01-17'; });
  assert.equal(evaluateSuggestedDate(workspace, { ...requirements, scale: 'medium' }).reason, 'constraints');
});
