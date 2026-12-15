import type { DateCard, Idea, Plan, Suggestion, Workspace } from './domain';
import type { DateScale } from './date-scale';

export type AvailabilityCheck = {
  known: boolean;
  available: boolean;
};

const isoDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

export function getJointAvailability(workspace: Workspace, date: string): AvailabilityCheck {
  if (!isoDate(date) || workspace.members.length === 0) return { known: false, available: false };

  // Both explicitly selecting a date is enough to establish joint availability,
  // even if neither member has a general calendar horizon set.
  if (workspace.members.every((member) => member.availableDates.includes(date))) {
    return { known: true, available: true };
  }

  // One member's confirmed coverage showing a date as unavailable is enough to
  // rule it out for a joint plan, even if the other member's horizon is unknown.
  if (workspace.members.some((member) => member.knownThrough !== null && member.knownThrough >= date && !member.availableDates.includes(date))) {
    return { known: true, available: false };
  }

  return { known: false, available: false };
}

function normalizedTitle(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function hasDecisionConflict(idea: Idea, plans: Plan[]): boolean {
  const title = normalizedTitle(idea.title);
  return plans.some((plan) => {
    const linked = plan.ideaId === idea.id || normalizedTitle(plan.title) === title;
    return linked && (plan.done || plan.date !== null || plan.ideaId === idea.id);
  });
}

function usableTonight(idea: Idea, workspace: Workspace): boolean {
  const date = workspace.today;
  const month = Number(date.slice(5, 7));
  if (!isoDate(date) || idea.leadDays > 0 || idea.durationDays > 1 || idea.scale === 'large') return false;
  if (idea.months.length > 0 && !idea.months.includes(month)) return false;
  if (hasDecisionConflict(idea, workspace.plans)) return false;
  if (getOccupiedPlanDates(workspace).has(date) || wouldExceedWeeklyDateLimit(workspace, date)) return false;

  const availability = getJointAvailability(workspace, date);
  return !availability.known || availability.available;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function knownJointWindow(workspace: Workspace, start: string, durationDays: number): boolean {
  return Array.from({ length: Math.max(1, durationDays) }, (_, offset) => addDays(start, offset))
    .every((date) => {
      const availability = getJointAvailability(workspace, date);
      return availability.known && availability.available;
    });
}

export function suggestDateCardDay(workspace: Workspace, card: DateCard): string | null {
  const idea = workspace.ideas.find(item => item.id === card.ideaId);
  return selectSuggestedDate(workspace, idea ?? { leadDays: 0, durationDays: card.durationDays ?? 1, months: [], scale: card.scale },
    { allowSingleDayLarge: idea ? idea.durationConfirmed : card.durationDays === 1 });
}

/** Dates occupied by active confirmed plans, including each day of a linked trip. */
export function getOccupiedPlanDates(workspace: Workspace, excludedPlanId?: string): Set<string> {
  const occupied = new Set<string>();
  for (const plan of workspace.plans) {
    if (plan.id === excludedPlanId || plan.done || !plan.date || !isoDate(plan.date)) continue;
    const linkedIdea = workspace.ideas.find(item => item.id === plan.ideaId);
    const duration = Math.max(1, Math.trunc(plan.durationDays ?? linkedIdea?.durationDays ?? 1));
    for (let offset = 0; offset < duration; offset += 1) occupied.add(addDays(plan.date, offset));
  }
  return occupied;
}

function nearestPlanGap(date: string, duration: number, occupied: Set<string>): number {
  const msPerDay = 86_400_000;
  const start = Date.parse(date) / msPerDay;
  const end = start + duration - 1;
  return [...occupied].reduce((nearest, booked) => {
    const day = Date.parse(booked) / msPerDay;
    return Math.min(nearest, Math.max(start - day, day - end, 0));
  }, Infinity);
}

/** True if any seven-day window intersecting this event would contain three events. */
export function wouldExceedWeeklyDateLimit(workspace: Workspace, date: string, durationDays = 1, excludedPlanId?: string): boolean {
  if (!isoDate(date)) return false;
  const msPerDay = 86_400_000;
  const start = Date.parse(date) / msPerDay;
  const end = start + Math.max(1, Math.trunc(durationDays)) - 1;
  const events = workspace.plans.flatMap(plan => {
    if (plan.id === excludedPlanId || !plan.date || !isoDate(plan.date)) return [];
    const linkedIdea = workspace.ideas.find(item => item.id === plan.ideaId);
    const eventStart = Date.parse(plan.date) / msPerDay;
    return [{ start: eventStart, end: eventStart + Math.max(1, Math.trunc(plan.durationDays ?? linkedIdea?.durationDays ?? 1)) - 1 }];
  });
  const nearby = events.filter(event => event.start <= end + 6 && event.end >= start - 6);
  for (let i = 0; i < nearby.length; i += 1) {
    for (let j = i + 1; j < nearby.length; j += 1) {
      // A seven-day window intersects all three intervals exactly when their
      // latest start is at most six days after their earliest end.
      if (Math.max(start, nearby[i].start, nearby[j].start) - Math.min(end, nearby[i].end, nearby[j].end) <= 6) return true;
    }
  }
  return false;
}

export type SuggestedDateOptions = { excludedPlanId?: string; excludedDates?: string[]; allowSingleDayLarge?: boolean };
export type DateRequirements = Pick<Idea, 'leadDays' | 'durationDays' | 'months'> & { scale?: DateScale };
export type SuggestedDateResult = { date: string | null; reason: 'availability' | 'constraints' | 'duration' | null };

function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

/** Choose among confirmed shared windows while limiting automatic suggestions to two events per rolling week. */
export function evaluateSuggestedDate(workspace: Workspace, idea?: DateRequirements, options: SuggestedDateOptions = {}): SuggestedDateResult {
  if (workspace.members.length < 2 || !isoDate(workspace.today)) return { date: null, reason: 'availability' };
  if (idea?.scale === 'large' && idea.durationDays <= 1 && !options.allowSingleDayLarge) return { date: null, reason: 'duration' };
  const firstDay = addDays(workspace.today, idea ? getPreparationDays(idea) : 0);
  const duration = Math.max(1, Math.trunc(idea?.durationDays ?? 1));
  const occupied = getOccupiedPlanDates(workspace, options.excludedPlanId);
  const excluded = new Set(options.excludedDates ?? []);
  const days = [...new Set(workspace.members[0].availableDates)].filter(isoDate).sort();
  const shared = days.filter(day => {
    if (day < firstDay || excluded.has(day) || (idea?.months.length && !idea.months.includes(Number(day.slice(5, 7))))) return false;
    return knownJointWindow(workspace, day, duration);
  });
  const eligible = shared.filter(day => Array.from({ length: duration }, (_, offset) => addDays(day, offset)).every(date => !occupied.has(date)));
  const legal = eligible.filter(date => !wouldExceedWeeklyDateLimit(workspace, date, duration, options.excludedPlanId));
  if (!legal.length) {
    const end = idea?.scale === 'large' ? addMonths(workspace.today, 2) : addDays(workspace.today, idea?.scale === 'medium' ? 42 : 14);
    const searchEnd = addDays(end, duration - 1);
    const covered = workspace.members.every(member => member.knownThrough !== null && member.knownThrough >= searchEnd);
    return { date: null, reason: covered ? 'constraints' : 'availability' };
  }

  if (idea?.scale === 'medium' || idea?.scale === 'large') {
    const start = idea.scale === 'medium' ? addDays(workspace.today, 14) : addMonths(workspace.today, 1);
    const end = idea.scale === 'medium' ? addDays(workspace.today, 42) : addMonths(workspace.today, 2);
    const preferred = legal.filter(date => date >= start && date <= end);
    const candidates = preferred.length ? preferred : legal;
    const spaced = candidates.filter(date => nearestPlanGap(date, duration, occupied) >= 2);
    const travelBuffer = idea.scale === 'large' ? spaced.find(date => {
      const before = addDays(date, -1);
      const after = addDays(date, duration);
      return before >= workspace.today && knownJointWindow(workspace, before, 1) && knownJointWindow(workspace, after, 1);
    }) : undefined;
    return { date: travelBuffer ?? spaced[0] ?? candidates[0], reason: null };
  }
  if (!occupied.size) return { date: legal[0], reason: null };
  const lastCandidate = addDays(idea?.scale === 'small' ? workspace.today : eligible[0], 14);
  // Score the first two weeks only. A gap of two leaves a clear day between outings.
  let best: string | null = null;
  let bestGap = 1;
  for (const date of legal) {
    if (date > lastCandidate) break;
    const gap = Math.min(14, nearestPlanGap(date, duration, occupied));
    if (gap > bestGap) {
      best = date;
      bestGap = gap;
    }
    if (bestGap >= 14) break;
  }
  // When nearby dates are adjacent or too crowded, take the first spaced day later.
  return { date: best ?? legal.find(date => date > lastCandidate && nearestPlanGap(date, duration, occupied) >= 2) ?? legal[0], reason: null };
}

export function selectSuggestedDate(workspace: Workspace, idea?: DateRequirements, options: SuggestedDateOptions = {}): string | null {
  return evaluateSuggestedDate(workspace, idea, options).date;
}

export function isSuggestedWindowAvailable(workspace: Workspace, start: string, durationDays: number, excludedPlanId?: string): boolean {
  if (workspace.members.length < 2 || !isoDate(start) || start < workspace.today || !Number.isInteger(durationDays) || durationDays < 1) return false;
  const occupied = getOccupiedPlanDates(workspace, excludedPlanId);
  return knownJointWindow(workspace, start, durationDays)
    && Array.from({ length: durationDays }, (_, offset) => addDays(start, offset)).every(date => !occupied.has(date))
    && !wouldExceedWeeklyDateLimit(workspace, start, durationDays, excludedPlanId);
}

export function selectSavedIdeaForTonight(workspace: Workspace): Idea | null {
  const eligible = workspace.ideas.filter((idea) => usableTonight(idea, workspace));
  if (eligible.length === 0) return null;

  // Prefer ideas that have not already been promoted, then the oldest saved idea.
  const lastPromotedId = workspace.suggestion?.ideaId;
  return eligible.find((idea) => idea.id !== lastPromotedId) ?? eligible[0];
}

export function selectSeasonalSuggestion(workspace: Workspace): Suggestion | null {
  const available = workspace.ideas.filter((idea) => {
    if (hasDecisionConflict(idea, workspace.plans)) return false;
    return true;
  });
  if (available.length === 0) return null;

  const previousId = workspace.suggestion?.ideaId;
  const candidates = available.map((idea) => {
    let tentativeDate = addDays(workspace.today, getPreparationDays(idea));
    const selectedDate = selectSuggestedDate(workspace, idea, { allowSingleDayLarge: idea.durationConfirmed });
    let hasTentativeDate = false;
    for (let offset = getPreparationDays(idea); offset <= 365; offset += 1) {
      const candidate = addDays(workspace.today, offset);
      const month = Number(candidate.slice(5, 7));
      if (idea.months.length > 0 && !idea.months.includes(month)) continue;
      if (!hasTentativeDate) {
        tentativeDate = candidate;
        hasTentativeDate = true;
        break;
      }
    }
    if (selectedDate) tentativeDate = selectedDate;
    return { idea, selectedDate, tentativeDate };
  }).sort((left, right) => {
    if (Boolean(left.selectedDate) !== Boolean(right.selectedDate)) return left.selectedDate ? -1 : 1;
    const dateOrder = left.tentativeDate.localeCompare(right.tentativeDate);
    if (dateOrder !== 0) return dateOrder;
    if (left.idea.id === previousId) return 1;
    if (right.idea.id === previousId) return -1;
    return 0;
  });
  const { idea: next, selectedDate, tentativeDate } = candidates[0];
  const tentativeMonth = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' })
    .format(new Date(`${tentativeDate}T12:00:00.000Z`));
  return {
    id: globalThis.crypto.randomUUID(),
    title: next.title,
    detail: selectedDate
      ? 'A seasonal saved idea with a date that appears to fit both calendars.'
      : `Tentative timing: ${tentativeMonth}. This is not an exact date; shared availability could not be confirmed.`,
    ideaId: next.id,
    date: selectedDate,
    origin: 'saved',
    scale: next.scale,
    durationDays: next.durationDays,
  };
}

export function getPreparationDays(idea: Pick<Idea, 'leadDays'>): number {
  return Math.max(0, Math.trunc(idea.leadDays));
}

export function shouldAskAvailabilityAgain(workspace: Workspace): boolean {
  return workspace.availabilityNeedsUpdate || workspace.members.some(
    (member) => member.knownThrough === null || member.knownThrough < workspace.today,
  );
}

export function getTonightSavedSuggestion(workspace: Workspace): Suggestion | null {
  const idea = selectSavedIdeaForTonight(workspace);
  if (!idea) return null;

  const availability = getJointAvailability(workspace, workspace.today);
  return {
    id: globalThis.crypto.randomUUID(),
    title: idea.title,
    detail: availability.known
      ? 'A saved idea that fits tonight, and both calendars show you are available.'
      : 'A saved idea that works for tonight. Your shared availability is unknown.',
    ideaId: idea.id,
    date: availability.known && availability.available ? workspace.today : null,
    ...(availability.known && availability.available ? { fixedDate: true } : {}),
    origin: 'saved',
    scale: idea.scale,
    durationDays: idea.durationDays,
  };
}
