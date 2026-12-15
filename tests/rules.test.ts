import assert from 'node:assert/strict';
import test from 'node:test';
import type { DateCard, Idea, Workspace } from '../lib/domain';
import { isTonightRequest } from '../lib/ai';
import { getJointAvailability, getTonightSavedSuggestion, selectSeasonalSuggestion, selectSuggestedDate, suggestDateCardDay, wouldExceedWeeklyDateLimit } from '../lib/rules';

const idea: Idea = {
  id: 'idea-1', title: 'Evde film gecesi', notes: 'Rahat bir film ve atıştırmalıklar',
  category: 'Entertainment', leadDays: 0, durationDays: 1, months: [], createdAt: '2026-12-01T00:00:00.000Z',
};

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    mode: 'demo', viewerId: 'member-1', today: '2026-12-06',
    members: [
      { id: 'member-1', name: 'A', knownThrough: null, availableDates: [] },
      { id: 'member-2', name: 'B', knownThrough: null, availableDates: [] },
    ],
    ideas: [idea], plans: [], messages: [], suggestion: null,
    availabilityNeedsUpdate: true, pushPublicKey: null,
    ...overrides,
  };
}

test('jointly selected date is known even when calendar horizons are unset', () => {
  const state = workspace({ members: [
    { id: 'member-1', name: 'A', knownThrough: null, availableDates: ['2026-12-06'] },
    { id: 'member-2', name: 'B', knownThrough: null, availableDates: ['2026-12-06'] },
  ] });

  assert.deepEqual(getJointAvailability(state, '2026-12-06'), { known: true, available: true });
  assert.equal(getTonightSavedSuggestion(state)?.date, '2026-12-06');
});

test('one member confirmed unavailable blocks a joint tonight suggestion', () => {
  const state = workspace({ members: [
    { id: 'member-1', name: 'A', knownThrough: '2026-12-06', availableDates: ['2026-12-06'] },
    { id: 'member-2', name: 'B', knownThrough: '2026-12-06', availableDates: [] },
  ] });

  assert.deepEqual(getJointAvailability(state, '2026-12-06'), { known: true, available: false });
  assert.equal(getTonightSavedSuggestion(state), null);
});

test('card date suggestions require an unoccupied shared window and allow open dates', () => {
  const card: DateCard = { id: 'card-1', title: idea.title, category: idea.category, ideaId: idea.id,
    what: 'Movie night', fit: 'A familiar favourite', start: 'Pick a film' };
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-11', '2026-12-12'];
  const state = workspace({ ideas: [{ ...idea, durationDays: 2 }], members: [
    { id: 'member-1', name: 'A', knownThrough: null, availableDates: days },
    { id: 'member-2', name: 'B', knownThrough: null, availableDates: days },
  ], plans: [{ id: 'plan-1', title: 'Booked', notes: '', date: '2026-12-08', done: false, createdAt: '2026-12-05T00:00:00Z' }] });
  assert.equal(suggestDateCardDay(state, card), '2026-12-11');
  assert.equal(suggestDateCardDay({ ...state, members: state.members.slice(0, 1) }, card), null);
  assert.equal(suggestDateCardDay(workspace(), card), null);
});

test('automatic suggestions spread away from nearby confirmed dates and break ties earlier', () => {
  const days = ['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-13', '2026-12-15', '2026-12-23'];
  const state = workspace({ members: [
    { id: 'member-1', name: 'A', knownThrough: null, availableDates: days },
    { id: 'member-2', name: 'B', knownThrough: null, availableDates: days },
  ], plans: [{ id: 'plan-1', title: 'Booked', notes: '', date: '2026-12-10', done: false, createdAt: '' }] });
  assert.equal(selectSuggestedDate(state), '2026-12-15');
  assert.equal(selectSeasonalSuggestion(state)?.date, '2026-12-15');
  assert.equal(selectSuggestedDate({ ...state, members: state.members.map(member => ({ ...member, availableDates: days.filter(day => day !== '2026-12-15') })) }), '2026-12-07');
  assert.equal(selectSuggestedDate({ ...state, plans: [] }), '2026-12-07');
});

test('automatic suggestions block every day of a linked multi-day plan and require a shared window', () => {
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
  const booked = { ...idea, id: 'booked', durationDays: 3 };
  const state = workspace({ ideas: [idea, booked], members: [
    { id: 'member-1', name: 'A', knownThrough: null, availableDates: days },
    { id: 'member-2', name: 'B', knownThrough: null, availableDates: days.filter(day => day !== '2026-12-12') },
  ], plans: [{ id: 'plan-1', ideaId: booked.id, title: 'Booked', notes: '', date: '2026-12-08', done: false, createdAt: '' }] });
  assert.equal(selectSuggestedDate(state, { ...idea, durationDays: 2 }), null);
  assert.equal(selectSuggestedDate(state, idea), '2026-12-07');
});

test('spacing uses the full suggested trip, including the final day', () => {
  const days = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'];
  const state = workspace({
    members: ['a', 'b'].map(id => ({ id, name: id, knownThrough: null, availableDates: days })),
    plans: ['2026-12-07', '2026-12-20'].map(date => ({ id: date, title: 'Booked', notes: '', date, done: false, createdAt: '' })),
  });
  assert.equal(selectSuggestedDate(state, { leadDays: 0, durationDays: 3, months: [] }), '2026-12-12');
});

test('unknown availability does not produce a fabricated exact date', () => {
  const suggestion = getTonightSavedSuggestion(workspace());

  assert.equal(suggestion?.date, null);
  assert.match(suggestion?.detail ?? '', /availability is unknown/i);
});

test('seasonal suggestion uses a tentative upcoming month when no exact joint window is known', () => {
  const springIdea = { ...idea, months: [3], leadDays: 3 };
  const suggestion = selectSeasonalSuggestion(workspace({ ideas: [springIdea] }));

  assert.equal(suggestion?.date, null);
  assert.match(suggestion?.detail ?? '', /march/i);
  assert.match(suggestion?.detail ?? '', /not an exact date/i);
});

test('completed or already dated plans are not re-promoted as saved ideas', () => {
  const suggestion = selectSeasonalSuggestion(workspace({ plans: [{
    id: 'plan-1', title: idea.title, notes: '', date: null, done: true, createdAt: '2026-12-01T00:00:00.000Z',
  }] }));

  assert.equal(suggestion, null);
});

test('tonight intent is recognized in English and Turkish', () => {
  assert.equal(isTonightRequest('What should we do tonight?'), true);
  assert.equal(isTonightRequest('Hey, what can we do tonight together!'), true);
  assert.equal(isTonightRequest('Any quick ideas for tonight?'), true);
  assert.equal(isTonightRequest('Bu akşam ne yapalım?'), true);
  assert.equal(isTonightRequest('Bu aksam ne yapabiliriz?'), true);
  assert.equal(isTonightRequest('Bu akşam birlikte ne yapalım?'), true);
  assert.equal(isTonightRequest('What should we do next weekend?'), false);
  assert.equal(isTonightRequest('Plan for next weekend'), false);
  assert.equal(isTonightRequest('What should we do tonight on a £30 budget?'), false);
  assert.equal(isTonightRequest('Can we stay indoors tonight?'), false);
  assert.equal(isTonightRequest('Don’t suggest going out tonight.'), false);
  assert.equal(isTonightRequest('We decided on tonight.'), false);
  assert.equal(isTonightRequest('Let’s do the restaurant tonight.'), false);
});


test('two confirmed dates block a third in the same rolling week and search later shared dates', () => {
  const days = ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-05'];
  const state = workspace({
    members: ['a', 'b'].map(id => ({ id, name: id, knownThrough: null, availableDates: days })),
    plans: ['2026-12-12', '2026-12-16'].map(date => ({ id: date, title: 'Booked', notes: '', date, done: false, createdAt: '' })),
  });
  assert.equal(selectSuggestedDate(state), '2026-12-28');
  assert.equal(selectSuggestedDate({ ...state, members: state.members.map(member => ({ ...member, availableDates: days.slice(0, 5) })) }), null);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-17'), true);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-19'), false);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-13', 1, '2026-12-12'), false);
  assert.equal(selectSuggestedDate(state, undefined, { excludedDates: ['2026-12-28'] }), '2026-12-29');
});

test('automatic suggestions look beyond adjacent dates around the 28th and 29th', () => {
  const days = ['2026-12-28', '2027-01-20'];
  const state = workspace({
    members: ['a', 'b'].map(id => ({ id, name: id, knownThrough: null, availableDates: days })),
    plans: [{ id: 'booked', title: 'Booked', notes: '', date: '2026-12-29', done: false, createdAt: '' }],
  });

  assert.equal(selectSuggestedDate(state), '2027-01-20');
});

test('automatic suggestions retain the best adjacent date when no spaced date is confirmed', () => {
  const days = ['2026-12-28', '2026-12-30'];
  const state = workspace({
    members: ['a', 'b'].map(id => ({ id, name: id, knownThrough: null, availableDates: days })),
    plans: [{ id: 'booked', title: 'Booked', notes: '', date: '2026-12-29', done: false, createdAt: '' }],
  });

  assert.equal(selectSuggestedDate(state), '2026-12-28');
});

test('rolling-week limits count a multi-day trip once and consider its whole duration', () => {
  const trip = { ...idea, id: 'trip', durationDays: 3 };
  const state = workspace({ ideas: [trip], plans: [
    { id: 'trip-plan', ideaId: trip.id, title: 'Trip', notes: '', date: '2026-12-10', done: false, createdAt: '' },
    { id: 'dinner', title: 'Dinner', notes: '', date: '2026-12-16', done: false, createdAt: '' },
  ] });
  assert.equal(wouldExceedWeeklyDateLimit({ ...state, plans: state.plans.slice(0, 1) }, '2026-12-13'), false);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-17'), true);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-19'), false);
  assert.equal(wouldExceedWeeklyDateLimit(state, '2026-12-18', 2), true);
});

