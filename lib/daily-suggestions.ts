import type { Suggestion } from './domain';
import { addDays } from './rules';

export const DAILY_SUGGESTION_HISTORY_DAYS = 3;

const londonDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });

export function suggestionDay(date = new Date()): string {
  return londonDate.format(date);
}

export function recentDailySuggestions(suggestions: Suggestion[], today: string): Suggestion[] {
  const earliest = addDays(today, -DAILY_SUGGESTION_HISTORY_DAYS);
  const byDay = new Map<string, Suggestion>();
  for (const suggestion of suggestions) {
    const day = suggestion?.publishedOn;
    if (day && day >= earliest && day <= today && !byDay.has(day)) byDay.set(day, suggestion);
  }
  return [...byDay.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([, suggestion]) => suggestion);
}
