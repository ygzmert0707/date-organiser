import type { SupabaseClient } from '@supabase/supabase-js';
import type { Idea, IdeaSaveResult } from '../domain';
import { normalizeIdeaTitle } from '../idea-title';

type IdeaRow = { id: string; data: Idea };

/** Find an existing title inside one workspace, including ideas with legacy random IDs. */
export async function findExistingIdea(db: SupabaseClient, workspaceId: string, title: string): Promise<Idea | undefined> {
  const normalized = normalizeIdeaTitle(title);
  if (!normalized) return undefined;
  const { data, error } = await db.from('entries').select('id,data')
    .eq('workspace_id', workspaceId).eq('kind', 'idea');
  if (error) throw error;
  const match = ((data ?? []) as IdeaRow[]).find(row =>
    typeof row.data?.title === 'string' && normalizeIdeaTitle(row.data.title) === normalized);
  return match?.data;
}

/** Fill a missing notes field on a preflight match without classifying the idea. */
export async function enrichExistingIdeaNotes(
  db: SupabaseClient, workspaceId: string, title: string, proposedNotes: string,
): Promise<Idea | undefined> {
  const existing = await findExistingIdea(db, workspaceId, title);
  return existing ? (await fillMissingNotes(db, workspaceId, existing, proposedNotes)).idea : undefined;
}

/**
 * Save one normalized title per workspace. Existing user notes/category win;
 * generated notes only fill an empty notes field, guarded by a compare-and-set.
 */
export async function insertIdeaOnce(input: {
  db: SupabaseClient;
  workspaceId: string;
  idea: Idea;
}): Promise<{ idea: Idea; outcome: IdeaSaveResult }> {
  const { db, workspaceId, idea } = input;
  const normalized = normalizeIdeaTitle(idea.title);
  if (!normalized) throw new TypeError('Idea title must contain letters or numbers.');

  // Always load the persisted row: a cached row could have been edited or deleted.
  const existing = await findExistingIdea(db, workspaceId, idea.title);
  if (existing) return fillMissingNotes(db, workspaceId, existing, idea.notes);

  const stableId = await deterministicIdeaId(workspaceId, normalized);
  const candidate = { ...idea, id: stableId };
  const { error } = await db.from('entries').insert({ id: stableId, workspace_id: workspaceId, kind: 'idea', data: candidate });
  if (!error) return { idea: candidate, outcome: 'created' };
  if (error.code !== '23505') throw error;

  // Another request may have inserted this title while classification was running.
  const raced = await findExistingIdea(db, workspaceId, idea.title);
  if (!raced) throw error;
  return fillMissingNotes(db, workspaceId, raced, idea.notes);
}

async function fillMissingNotes(db: SupabaseClient, workspaceId: string, initial: Idea, proposedNotes: string): Promise<{ idea: Idea; outcome: 'updated' | 'existing' }> {
  const notes = proposedNotes.trim();
  if (!notes) return { idea: initial, outcome: 'existing' };

  let current = initial;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (typeof current.notes === 'string' && current.notes.trim()) return { idea: current, outcome: 'existing' };
    const expectedNotes = current.notes;
    const updated = { ...current, notes, updatedAt: new Date().toISOString() };
    let query = db.from('entries').update({ data: updated })
      .eq('workspace_id', workspaceId).eq('id', current.id).eq('kind', 'idea')
      .eq('data->>title', current.title).eq('data->>category', current.category);
    query = typeof expectedNotes === 'string'
      ? query.eq('data->>notes', expectedNotes)
      : query.is('data->>notes', null);
    query = typeof current.updatedAt === 'string'
      ? query.eq('data->>updatedAt', current.updatedAt)
      : query.is('data->>updatedAt', null);
    const { data, error } = await query.select('data');
    if (error) throw error;
    if (data?.length) return { idea: updated, outcome: 'updated' };
    const fresh = await findExistingIdea(db, workspaceId, current.title);
    if (!fresh) break;
    current = fresh;
  }
  return { idea: current, outcome: 'existing' };
}

async function deterministicIdeaId(workspaceId: string, normalizedTitle: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`date-organiser:idea:${workspaceId}:${normalizedTitle}`),
  ));
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
