import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDecisionCalendar, type DateCalendarEvent } from '../lib/decision-calendar';

const baseEvent = (overrides: Partial<DateCalendarEvent> = {}): DateCalendarEvent => ({
  id: 'plan-1',
  title: 'Dinner',
  date: '2026-12-12',
  createdAt: '2026-10-01T12:30:00Z',
  ...overrides,
});

test('renders exact all-day date values and exclusive ends, including multi-day spans', () => {
  const calendar = renderDecisionCalendar([
    baseEvent({ id: '12', date: '2026-12-12' }),
    baseEvent({ id: '16', date: '2026-12-16' }),
    baseEvent({ id: '29', date: '2026-12-29' }),
    baseEvent({ id: 'multi', date: '2026-12-29', durationDays: 3 }),
  ]);

  assert.match(calendar, /DTSTART;VALUE=DATE:20261212\r\nDTEND;VALUE=DATE:20261213/);
  assert.match(calendar, /\r\nPRODID:-\/\/Date Organiser\/\/Decided Dates\/\/EN\r\n/);
  assert.match(calendar, /DTSTART;VALUE=DATE:20261216\r\nDTEND;VALUE=DATE:20261217/);
  assert.match(calendar, /DTSTART;VALUE=DATE:20261229\r\nDTEND;VALUE=DATE:20261230/);
  assert.match(calendar, /UID:6d756c7469@date-organiser\.local[\s\S]*?DTSTART;VALUE=DATE:20261229\r\nDTEND;VALUE=DATE:20270101/);
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!calendar.includes('\n') || !calendar.replace(/\r\n/g, '').includes('\n'));
});

test('keeps the plan UID stable after rescheduling and uses updatedAt as LAST-MODIFIED', () => {
  const before = renderDecisionCalendar([baseEvent()]);
  const after = renderDecisionCalendar([baseEvent({
    date: '2026-12-16',
    updatedAt: '2026-11-03T14:15:16+00:00',
    sequence: 1,
  })]);
  const uid = before.match(/UID:([^\r\n]+)/)?.[1];

  assert.ok(uid);
  assert.ok(after.includes(`UID:${uid}`));
  assert.match(after, /DTSTART;VALUE=DATE:20261216/);
  assert.match(after, /LAST-MODIFIED:20261103T141516Z/);
  assert.match(after, /DTSTAMP:20261103T141516Z\r\nSEQUENCE:1/);
});

test('skips open and invalid dates while retaining dated completed or historical decisions', () => {
  const calendar = renderDecisionCalendar([
    baseEvent({ id: 'open', date: null, title: 'Open' }),
    baseEvent({ id: 'bad-format', date: '12/12/2026', title: 'Bad format' }),
    baseEvent({ id: 'bad-day', date: '2026-02-29', title: 'Bad day' }),
    baseEvent({ id: 'past', date: '2020-12-12', title: 'Completed history' }),
  ]);

  assert.doesNotMatch(calendar, /SUMMARY:(?:Open|Bad format|Bad day)/);
  assert.ok(calendar.includes('SUMMARY:Completed history'));
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20201212'));
});

test('escapes iCalendar TEXT and prevents newlines from injecting content lines', () => {
  const calendar = renderDecisionCalendar([baseEvent({
    title: 'Plan, with; marks\\tail\r\nBEGIN:VEVENT\nATTENDEE:intruder@example.com',
  })]);
  const unfolded = calendar.replace(/\r\n /g, '');

  assert.ok(unfolded.includes('SUMMARY:Plan\\, with\\; marks\\\\tail\\nBEGIN:VEVENT\\nATTENDEE:intruder@example.com'));
  assert.equal(unfolded.split('\r\n').filter(line => line === 'BEGIN:VEVENT').length, 1);
  assert.ok(!unfolded.includes('\r\nATTENDEE:'));
});

test('folds UTF-8 lines at 75 octets without splitting Unicode code points', () => {
  const title = `${'é🙂'.repeat(45)}, end`;
  const calendar = renderDecisionCalendar([baseEvent({ title })]);
  const physicalLines = calendar.slice(0, -2).split('\r\n');

  assert.ok(physicalLines.every(line => new TextEncoder().encode(line).length <= 75));
  assert.ok(physicalLines.some(line => line.startsWith(' ')));
  assert.ok(calendar.includes('SUMMARY:'));
  assert.ok(!calendar.includes('\uFFFD'));
});
