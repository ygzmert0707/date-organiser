import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatMessage, DateCard, DateCardSource, DateDeck } from '@/lib/domain';
import { PLANNING_PREFERENCE_KEYS, type PlanningPreferences } from '@/lib/planning-preferences';
import { sanitizeDateMemoryNotes, stripDateMemoryMetadata } from './date-memory';
import { normalizeIdeaTitle } from '@/lib/idea-title';

const MARKER = 'date-organiser-chat-history-v1';
const MAX_ATTEMPTS = 20;
type Entry = { id: string; kind: string; data: any; created_at: string };
type Thread = { id: string; title: string; createdAt: string; messages: ChatMessage[] };
type IdeaMemoryJob = { claimId: string; responseId?: string; fingerprint: string; startedAt: string; manualRunId?: string };
type State = { marker: typeof MARKER; revision: number; memoryGeneration: number; preferences: string[]; planningPreferences?: PlanningPreferences; threads: Thread[]; legacyIds: string[];
  ideaPreferences?: string[]; lastAnalyzedFingerprint?: string; lastStartedAt?: string; lastManualRunId?: string; usedManualRunIds?: string[]; analysisJob?: IdeaMemoryJob; dateDeck?: StoredDateDeck;
  cardClaims?: Record<string, { id: string; startedAt: number; removingIdea?: boolean }>; acceptedCardIds?: string[]; knownCardIds?: string[] };
type StoredDateDeck = { source: DateCardSource | null; cards: DateCard[]; index: number; furthest?: number; loaded: DateCardSource[]; seenTitles?: string[]; acceptedTitles?: string[]; removedIdeaIds?: string[]; claim?: { id: string; source: DateCardSource; startedAt: number; advanceFrom?: string } };
const emptyDeck = (): StoredDateDeck => ({source: null, cards: [], index: 0, loaded: []});
const cardClaimBlocksNavigation = (state: State, cardId: string): boolean => {
  const claim = state.cardClaims?.[cardId];
  return Boolean(claim && (claim.removingIdea || Date.now() - claim.startedAt < 30_000));
};
function rememberTitles(deck: StoredDateDeck, cards: DateCard[]): string[] {
  const titles = [...(deck.seenTitles ?? []), ...cards.map(card => card.title)];
  const unique = new Map<string, string>();
  for (const title of titles) { const key = normalizeIdeaTitle(title); if (key) { unique.delete(key); unique.set(key, title); } }
  return [...unique.values()].slice(-100);
}
function limitHistory(deck: StoredDateDeck): StoredDateDeck {
  const trim = Math.max(0, deck.index - 3);
  return trim ? { ...deck, seenTitles: rememberTitles(deck, deck.cards.slice(0, trim)), cards: deck.cards.slice(trim), index: deck.index - trim, furthest: Math.max(0, (deck.furthest ?? deck.index) - trim) } : deck;
}
const publicDeck = (stored: StoredDateDeck | undefined): DateDeck => {
  const deck = stored ? limitHistory(stored) : emptyDeck();
  const pending = Boolean(deck.claim && Date.now() - (deck.claim.startedAt ?? 0) < 90_000);
  return { source: deck.source, cards: deck.cards, index: deck.index, pending,
    readyAhead: Math.max(0, deck.cards.length - 1 - (deck.furthest ?? deck.index)),
    waitingForNext: pending && (Boolean(deck.cards.length && deck.index >= deck.cards.length) || Boolean(deck.claim?.advanceFrom && deck.claim.advanceFrom === deck.cards[deck.index]?.id)) };
};

function legacyState(entries: Entry[], workspaceId: string): State {
  const legacy = entries.filter(e => e.kind === 'message' && e.data && e.data.planId == null);
  const messages = legacy.map(e => ({ ...stripDateMemoryMetadata(e.data), chatId: workspaceId } as ChatMessage));
  const preferences = sanitizeDateMemoryNotes([...legacy].reverse().flatMap(e => e.data.role === 'user'
    ? sanitizeDateMemoryNotes(e.data.memoryNotes, e.data.content) : []));
  return { marker: MARKER, revision: 0, memoryGeneration: 0, preferences, ideaPreferences: [],
    threads: [{ id: workspaceId, title: titleFor(messages), createdAt: messages[0]?.createdAt || new Date().toISOString(), messages }],
    legacyIds: legacy.map(e => e.id) };
}
function titleFor(messages: ChatMessage[]): string {
  const text = messages.find(m => m.role === 'user')?.content?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 60) : 'New chat';
}
function storedState(entry: Entry): State {
  if (entry.kind !== 'dismissed' || entry.data?.marker !== MARKER) throw new Error('Chat history reserved entry collision');
  const state = entry.data as State;
  if (!Number.isInteger(state.revision) || !Number.isInteger(state.memoryGeneration) || !Array.isArray(state.threads) || !Array.isArray(state.preferences) || !Array.isArray(state.legacyIds)) throw new Error('Invalid stored chat history');
  return state;
}
async function readReserved(db: SupabaseClient, workspaceId: string): Promise<Entry | null> {
  const { data, error } = await db.from('entries').select('id,kind,data,created_at').eq('workspace_id', workspaceId).eq('id', workspaceId).maybeSingle();
  if (error) throw error;
  return data as Entry | null;
}
async function readState(db: SupabaseClient, workspaceId: string): Promise<{state: State; stored: boolean}> {
  const reserved = await readReserved(db, workspaceId);
  if (reserved) return { state: storedState(reserved), stored: true };
  const entries: Entry[] = [];
  const pageSize = 200;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from('entries').select('id,kind,data,created_at')
      .eq('workspace_id', workspaceId).eq('kind', 'message').is('data->>planId', null)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw error;
    entries.push(...(data ?? []) as Entry[]);
    if ((data ?? []).length < pageSize) break;
  }
  // Another request may have initialized and cleaned up while the pages were read.
  const initialized = await readReserved(db, workspaceId);
  if (initialized) return { state: storedState(initialized), stored: true };
  return { state: legacyState(entries, workspaceId), stored: false };
}
/** Read-only projection: viewing a workspace never initializes or deletes rows. */
export async function readChatHistory(db: SupabaseClient, workspaceId: string) {
  const { state } = await readState(db, workspaceId);
  const threads = [...state.threads].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { chatThreads: threads.map(({ id, title, createdAt }) => ({ id, title, createdAt })),
    messages: threads.flatMap(thread => thread.messages.map(message => ({ ...message, chatId: thread.id }))),
    dateMemory: state.preferences, planningPreferences: state.planningPreferences, ideaPreferences: sanitizeDateMemoryNotes(state.ideaPreferences ?? []), memoryRevision: state.memoryGeneration, dateDeck: publicDeck(state.dateDeck) };
}
async function cleanupLegacy(db: SupabaseClient, workspaceId: string, state: State): Promise<void> {
  if (!state.legacyIds.length) return;
  try {
    for (let i = 0; i < state.legacyIds.length; i += 50) {
      const { error } = await db.from('entries').delete().eq('workspace_id', workspaceId).eq('kind', 'message')
        .is('data->>planId', null).in('id', state.legacyIds.slice(i, i + 50));
      if (error) return;
    }
    // Clear the cleanup list only if no other writer has changed the state meanwhile.
    await db.from('entries').update({ data: { ...state, revision: state.revision + 1, legacyIds: [] } })
      .eq('workspace_id', workspaceId).eq('id', workspaceId).eq('kind', 'dismissed')
      .eq('data->>marker', MARKER).eq('data->>revision', String(state.revision)).select('id');
  } catch {
    // The save succeeded. A later mutation can retry cleanup without losing messages.
  }
}

async function mutate(db: SupabaseClient, workspaceId: string, change: (state: State) => 'changed' | 'unchanged' | 'missing'): Promise<'saved' | 'missing'> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { state, stored } = await readState(db, workspaceId);
    const result = change(state);
    if (result === 'missing') return 'missing';
    if (result === 'unchanged' && stored) { await cleanupLegacy(db, workspaceId, state); return 'saved'; }
    const oldRevision = state.revision;
    const next = { ...state, revision: oldRevision + 1 };
    if (stored) {
      const { data, error } = await db.from('entries').update({ data: next }).eq('workspace_id', workspaceId).eq('id', workspaceId).eq('kind', 'dismissed').eq('data->>marker', MARKER).eq('data->>revision', String(oldRevision)).select('id');
      if (error) throw error;
      if (!data?.length) continue;
    } else {
      const { error } = await db.from('entries').insert({ id: workspaceId, workspace_id: workspaceId, kind: 'dismissed', data: next });
      if (error?.code === '23505') continue;
      if (error) throw error;
    }
    await cleanupLegacy(db, workspaceId, next);
    return 'saved';
  }
  throw new Error('Chat history was changed concurrently; please retry');
}

/** Atomically claim a batch or navigate, keyed by the card the caller actually saw. */
export async function changeDateDeck(db: SupabaseClient, workspaceId: string, action:
  { type: 'start'; source: DateCardSource } | { type: 'fill' } | { type: 'advance' | 'previous'; expectedCardId: string }, claimId: string): Promise<{ claimed: boolean; conflict?: boolean; source?: DateCardSource; seenTitles?: string[]; count?: 1 | 2 }> {
  let outcome: { claimed: boolean; conflict?: boolean; source?: DateCardSource; seenTitles?: string[]; count?: 1 | 2 } = { claimed: false };
  await mutate(db, workspaceId, state => {
    outcome = { claimed: false };
    const deck = limitHistory(state.dateDeck ?? emptyDeck());
    const current = deck.cards[deck.index];
    const navigationCard = current ?? (action.type === 'previous' && deck.index === deck.cards.length ? deck.cards.at(-1) : undefined);
    if ((action.type === 'advance' || action.type === 'previous') && (navigationCard?.id !== action.expectedCardId || cardClaimBlocksNavigation(state, action.expectedCardId))) { outcome.conflict = true; return 'unchanged'; }
    if (action.type === 'previous') {
      if (deck.index <= 0) return 'unchanged';
      state.dateDeck = { ...deck, index: deck.index - 1,
        claim: deck.claim?.advanceFrom ? { ...deck.claim, advanceFrom: undefined } : deck.claim };
      return 'changed';
    }
    if (action.type === 'advance' && deck.index < deck.cards.length - 1) {
      state.dateDeck = limitHistory({ ...deck, index: deck.index + 1, furthest: Math.max(deck.furthest ?? deck.index, deck.index + 1) }); return 'changed';
    }
    if (deck.claim && Date.now() - (deck.claim.startedAt ?? 0) < 90_000) {
      if (action.type === 'advance') {
        if (deck.claim.advanceFrom === current?.id) { outcome.conflict = true; return 'unchanged'; }
        state.dateDeck = { ...deck, claim: { ...deck.claim, advanceFrom: current?.id } }; return 'changed';
      }
      return 'unchanged';
    }
    if (action.type === 'start' && (deck.loaded ?? []).includes(action.source)) return 'unchanged';
    const capacity = deck.cards.length ? Math.max(0, 5 - (deck.cards.length - 1 - (deck.furthest ?? deck.index))) : 6;
    if (!capacity) return 'unchanged';
    const source = action.type === 'start' ? action.source : deck.source === 'saved' ? 'new' : 'saved';
    state.dateDeck = { ...deck, claim: { id: claimId, source, startedAt: Date.now(), ...(action.type === 'advance' ? { advanceFrom: action.expectedCardId } : {}) } };
    outcome = { claimed: true, source, seenTitles: [...(deck.acceptedTitles ?? []), ...rememberTitles(deck, deck.cards).slice(-40)], count: capacity === 1 ? 1 : 2 };
    return 'changed';
  });
  return outcome;
}

/** Finish only the reservation we own; another navigation can never be overwritten. */
export async function finishDateDeck(db: SupabaseClient, workspaceId: string, claimId: string, cards: DateCard[] | null, actualSource?: DateCardSource): Promise<void> {
  await mutate(db, workspaceId, state => {
    const deck = state.dateDeck;
    if (!deck?.claim || deck.claim.id !== claimId) return 'unchanged';
    const claim = deck.claim;
    if (cards === null) { state.dateDeck = { ...deck, claim: undefined }; return 'changed'; }
    const titles = new Set([...(deck.acceptedTitles ?? []), ...rememberTitles(deck, deck.cards)].map(normalizeIdeaTitle));
    const ids = new Set(deck.cards.map(card => card.id));
    const removedIdeas = new Set(deck.removedIdeaIds ?? []);
    const capacity = deck.cards.length ? Math.max(0, 5 - (deck.cards.length - 1 - (deck.furthest ?? deck.index))) : 6;
    const additions = cards.filter(card => {
      const title = normalizeIdeaTitle(card.title);
      if (!title || titles.has(title) || ids.has(card.id) || (card.ideaId && removedIdeas.has(card.ideaId))) return false;
      titles.add(title); ids.add(card.id); return true;
    }).slice(0, capacity);
    const additionCount = additions.length;
    state.knownCardIds = [...new Set([...(state.knownCardIds ?? []), ...additions.map(card => card.id)])];
    const combined = [...deck.cards, ...additions];
    let index = deck.index;
    if (claim.advanceFrom && deck.cards[deck.index]?.id === claim.advanceFrom && !cardClaimBlocksNavigation(state, claim.advanceFrom) && additionCount) index++;
    state.dateDeck = limitHistory({ ...deck, source: actualSource ?? claim.source, cards: combined, index, furthest: Math.max(deck.furthest ?? deck.index, index), loaded: [...new Set([...(deck.loaded ?? []), claim.source, actualSource ?? claim.source])], claim: undefined });
    return 'changed';
  });
}

/** Reserve before any side effect. Claims do not expire: a failed response can hide a committed write. */
export async function claimDateCard(db: SupabaseClient, workspaceId: string, card: DateCard, claimId: string, sharedDeck: boolean, removingIdea = false): Promise<string | null> {
  let claimed: string | null = null;
  await mutate(db, workspaceId, state => {
    claimed = null;
    const deck = state.dateDeck ?? emptyDeck();
    const previousClaim = state.cardClaims?.[card.id];
    if (removingIdea && previousClaim?.removingIdea && deck.cards[deck.index]?.id === card.id) {
      // The idea deletion is idempotent, so a retry can finish an interrupted removal.
      claimed = previousClaim.id;
      return 'unchanged';
    }
    const known = (state.knownCardIds ?? []).includes(card.id) || deck.cards.some(item => item.id === card.id);
    if (previousClaim || state.acceptedCardIds?.includes(card.id) ||
        (deck.claim?.advanceFrom === card.id && Date.now() - deck.claim.startedAt < 90_000) ||
        ((sharedDeck || known) && deck.cards[deck.index]?.id !== card.id)) return 'unchanged';
    state.cardClaims = { ...state.cardClaims, [card.id]: { id: claimId, startedAt: Date.now(), ...(removingIdea ? { removingIdea } : {}) } };
    claimed = claimId;
    return 'changed';
  });
  return claimed;
}

export async function releaseDateCard(db: SupabaseClient, workspaceId: string, cardId: string, claimId: string): Promise<void> {
  await mutate(db, workspaceId, state => {
    if (state.cardClaims?.[cardId]?.id !== claimId) return 'unchanged';
    const claims = { ...state.cardClaims }; delete claims[cardId]; state.cardClaims = claims;
    return 'changed';
  });
}

/** Record acceptance and remove the card in the same compare-and-swap. */
export async function removeSavedDateCard(db: SupabaseClient, workspaceId: string, savedCard: DateCard, claimId: string, removedIdeaId?: string): Promise<void> {
  await mutate(db, workspaceId, state => {
    if (removedIdeaId && state.acceptedCardIds?.includes(savedCard.id)) return 'unchanged';
    if (state.cardClaims?.[savedCard.id]?.id !== claimId) throw new Error('Date Card reservation was lost');
    const claims = { ...state.cardClaims }; delete claims[savedCard.id]; state.cardClaims = claims;
    state.acceptedCardIds = [...(state.acceptedCardIds ?? []), savedCard.id];
    const deck = state.dateDeck ?? emptyDeck();
    const accepted = deck.cards.find(card => card.id === savedCard.id) ?? savedCard;
    const key = normalizeIdeaTitle(accepted.title);
    const removed = deck.cards.map(card => normalizeIdeaTitle(card.title) === key || Boolean(removedIdeaId && card.ideaId === removedIdeaId));
    const acceptedTitles = deck.acceptedTitles ?? [];
    const alreadyAccepted = acceptedTitles.some(title => normalizeIdeaTitle(title) === key);
    const cards = deck.cards.filter((_, i) => !removed[i]);
    const beforeCurrent = removed.slice(0, deck.index).filter(Boolean).length;
    const index = Math.max(0, Math.min(deck.index - beforeCurrent, removedIdeaId ? cards.length : cards.length - 1));
    const oldFurthest = deck.furthest ?? deck.index;
    const furthest = Math.max(index, oldFurthest - removed.slice(0, oldFurthest + 1).filter(Boolean).length);
    state.dateDeck = limitHistory({ ...deck, cards, index, furthest, loaded: cards.length ? deck.loaded : [],
      seenTitles: rememberTitles(deck, [accepted]), acceptedTitles: alreadyAccepted ? acceptedTitles : [...acceptedTitles, accepted.title],
      ...(removedIdeaId ? { removedIdeaIds: [...new Set([...(deck.removedIdeaIds ?? []), removedIdeaId])].slice(-100) } : {}) });
    return 'changed';
  });
}

export async function createNewChat(db: SupabaseClient, workspaceId: string): Promise<void> {
  await mutate(db, workspaceId, state => {
    const newest = state.threads[0];
    if (newest && newest.messages.length === 0) return 'unchanged';
    // Monotonic creation timestamps keep deterministic newest-first ordering even on rapid taps.
    const createdAt = new Date(Math.max(Date.now(), newest ? Date.parse(newest.createdAt) + 1 : 0)).toISOString();
    state.threads = [{ id: crypto.randomUUID(), title: 'New chat', createdAt, messages: [] }, ...state.threads].slice(0, 3);
    return 'changed';
  });
}
export async function resetChatMemory(db: SupabaseClient, workspaceId: string, ideaFingerprint?: string): Promise<void> {
  await mutate(db, workspaceId, state => {
    state.preferences = [];
    state.planningPreferences = {};
    state.ideaPreferences = [];
    // Quarantine work already in flight across reset; it must not be restarted
    // immediately with the same unchanged idea set or write into the new generation.
    state.lastAnalyzedFingerprint = ideaFingerprint ?? state.analysisJob?.fingerprint ?? state.lastAnalyzedFingerprint;
    state.analysisJob = undefined;
    state.memoryGeneration++;
    return 'changed';
  });
}

export async function savePlanningPreferences(db: SupabaseClient, workspaceId: string, updates: PlanningPreferences, memoryRevision: number, legacyDefaults: PlanningPreferences = {}): Promise<PlanningPreferences> {
  let saved: PlanningPreferences = {};
  await mutate(db, workspaceId, state => {
    saved = state.planningPreferences ?? {};
    if (state.memoryGeneration !== memoryRevision) return 'unchanged';
    const previous = state.planningPreferences ?? legacyDefaults;
    saved = { ...previous, ...updates };
    if (state.planningPreferences && PLANNING_PREFERENCE_KEYS.every(key => saved[key] === previous[key])) return 'unchanged';
    state.planningPreferences = saved;
    return 'changed';
  });
  return saved;
}

export async function appendDateMemoryNotes(db: SupabaseClient, workspaceId: string, notes: string[], memoryRevision: number): Promise<'saved'|'stale'> {
  const clean = sanitizeDateMemoryNotes(notes);
  if (!clean.length) return 'saved';
  let outcome: 'saved'|'stale' = 'saved';
  await mutate(db, workspaceId, state => {
    if (state.memoryGeneration !== memoryRevision) { outcome = 'stale'; return 'unchanged'; }
    const merged = sanitizeDateMemoryNotes([...clean, ...state.preferences]);
    if (merged.length === state.preferences.length && merged.every((note, index) => note === state.preferences[index])) return 'unchanged';
    state.preferences = merged;
    return 'changed';
  });
  return outcome;
}

export async function readIdeaMemoryState(db: SupabaseClient, workspaceId: string) {
  const { state } = await readState(db, workspaceId);
  return {
    memoryGeneration: state.memoryGeneration,
    ideaPreferences: sanitizeDateMemoryNotes(state.ideaPreferences ?? []),
    ...(state.lastAnalyzedFingerprint ? { lastAnalyzedFingerprint: state.lastAnalyzedFingerprint } : {}),
    ...(state.lastStartedAt ? { lastStartedAt: state.lastStartedAt } : {}),
    ...(state.lastManualRunId ? { lastManualRunId: state.lastManualRunId } : {}),
    ...(state.usedManualRunIds ? { usedManualRunIds: state.usedManualRunIds } : {}),
    ...(state.analysisJob ? { analysisJob: state.analysisJob } : {}),
  };
}

async function mutateIdeaState(db: SupabaseClient, workspaceId: string, change: (state: State) => 'changed'|'unchanged'): Promise<boolean> {
  let applied = false;
  await mutate(db, workspaceId, state => {
    const result = change(state);
    applied = result === 'changed';
    return result;
  });
  return applied;
}

export async function claimIdeaMemoryJob(db: SupabaseClient, workspaceId: string, expectedGeneration: number,
  claim: { claimId: string; fingerprint: string; startedAt: string; manualRunId?: string }): Promise<boolean> {
  let claimed = false;
  return mutateIdeaState(db, workspaceId, state => {
    claimed = false;
    if (state.memoryGeneration !== expectedGeneration) return 'unchanged';
    if (state.analysisJob) {
      const started = Date.parse(state.analysisJob.startedAt);
      if (!state.analysisJob.responseId && Number.isFinite(started) && Date.now() - started > 15 * 60_000) {
        // The provider may have accepted a request before the response ID write
        // failed. Clear only the stale reservation; lastStartedAt enforces the
        // full cooldown before a new generation can begin.
        state.analysisJob = undefined;
        return 'changed';
      }
      return 'unchanged';
    }
    if (state.lastAnalyzedFingerprint === claim.fingerprint) return 'unchanged';
    if (claim.manualRunId && (state.lastManualRunId === claim.manualRunId || state.usedManualRunIds?.includes(claim.manualRunId))) return 'unchanged';
    if (!claim.manualRunId && state.lastStartedAt) {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', dateStyle: 'short' });
      if (day.format(new Date(state.lastStartedAt)) === day.format(new Date(claim.startedAt))) return 'unchanged';
    }
    if (claim.manualRunId) {
      state.lastManualRunId = claim.manualRunId;
      state.usedManualRunIds = [...(state.usedManualRunIds ?? []), claim.manualRunId];
    }
    state.lastStartedAt = claim.startedAt;
    state.analysisJob = { ...claim };
    claimed = true;
    return 'changed';
  }).then(() => claimed);
}

export async function setIdeaMemoryResponseId(db: SupabaseClient, workspaceId: string, expectedGeneration: number,
  claimId: string, responseId: string): Promise<boolean> {
  return mutateIdeaState(db, workspaceId, state => {
    if (state.memoryGeneration !== expectedGeneration || state.analysisJob?.claimId !== claimId || state.analysisJob.responseId) return 'unchanged';
    state.analysisJob.responseId = responseId;
    return 'changed';
  });
}

export async function finishIdeaMemoryJob(db: SupabaseClient, workspaceId: string, expectedGeneration: number,
  claimId: string, responseId: string | null, fingerprint: string, notes: string[] | null): Promise<boolean> {
  return mutateIdeaState(db, workspaceId, state => {
    const job = state.analysisJob;
    if (state.memoryGeneration !== expectedGeneration || !job || job.claimId !== claimId || (job.responseId ?? null) !== responseId) return 'unchanged';
    if (notes !== null) {
      state.ideaPreferences = sanitizeDateMemoryNotes(notes);
      state.lastAnalyzedFingerprint = fingerprint;
    }
    state.analysisJob = undefined;
    return 'changed';
  });
}
export async function appendChatTurn(db: SupabaseClient, workspaceId: string, chatId: string, incoming: ChatMessage, outgoing: ChatMessage, notes: string[], memoryRevision: number): Promise<'saved'|'missing'> {
  return mutate(db, workspaceId, state => {
    const thread = state.threads.find(item => item.id === chatId);
    if (!thread) return 'missing';
    // A retried request must not duplicate a turn.
    if (thread.messages.some(message => message.id === incoming.id)) return 'unchanged';
    thread.messages.push({ ...incoming, chatId }, { ...outgoing, chatId });
    thread.title = titleFor(thread.messages);
    if (state.memoryGeneration === memoryRevision) state.preferences = sanitizeDateMemoryNotes([...sanitizeDateMemoryNotes(notes, incoming.content), ...state.preferences]);
    return 'changed';
  });
}
