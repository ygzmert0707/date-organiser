import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Suggestion } from '../lib/domain';
import { recentDailySuggestions, suggestionDay } from '../lib/daily-suggestions';

test('suggestion days follow London midnight, including British Summer Time', () => {
  assert.equal(suggestionDay(new Date('2026-07-01T22:59:59Z')), '2026-07-01');
  assert.equal(suggestionDay(new Date('2026-07-01T23:00:00Z')), '2026-07-02');
  assert.equal(suggestionDay(new Date('2026-12-07T23:59:59Z')), '2026-12-07');
});

test('history keeps one dated recommendation per day across the last three calendar days', () => {
  const card = (id: string, publishedOn?: string): Suggestion => ({
    id, title: id, detail: '', ideaId: null, date: null, origin: 'inspired', publishedOn,
  });
  const today = card('today', '2026-12-08');
  const yesterday = card('yesterday', '2026-12-07');
  const threeDays = card('three days ago', '2026-12-05');
  assert.deepEqual(recentDailySuggestions([
    card('future', '2026-12-09'), threeDays, card('older', '2026-12-04'), yesterday,
    card('legacy'), today, card('duplicate day', '2026-12-07'),
  ], '2026-12-08'), [today, yesterday, threeDays]);
});
