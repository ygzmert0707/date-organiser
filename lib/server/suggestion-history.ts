import type { SupabaseClient } from '@supabase/supabase-js';
import type { Workspace } from '@/lib/domain';
import { recentDailySuggestions } from '@/lib/daily-suggestions';
import { selectSeasonalSuggestion } from '@/lib/rules';

/** Publish once per London day. Every writer checks the same active row before replacing it. */
export async function refreshDailySuggestion(db: SupabaseClient, workspaceId: string, workspace: Workspace): Promise<boolean> {
  const current = workspace.suggestion;
  if ((current?.publishedOn && current.publishedOn >= workspace.today) || !workspace.ideas.length) return false;

  const { data, error } = await db.from('entries').select('data').eq('workspace_id', workspaceId).eq('kind', 'dismissed');
  if (error) throw error;
  const dismissed = new Set((data ?? []).filter(row => row.data?.historyVersion !== 1).map(row => row.data?.ideaId));
  const ideas = workspace.ideas.filter(idea => !dismissed.has(idea.id));
  const history = recentDailySuggestions([...(current ? [current] : []), ...(workspace.previousSuggestions ?? [])], workspace.today);
  const seen = new Set(history.map(suggestion => suggestion.ideaId));
  let next = selectSeasonalSuggestion({ ...workspace, ideas: ideas.filter(idea => !seen.has(idea.id)) });
  // If every eligible idea was shown recently, prefer the least recently shown one.
  if (!next) {
    for (const previous of [...history].reverse()) {
      next = selectSeasonalSuggestion({ ...workspace, ideas: ideas.filter(idea => idea.id === previous.ideaId) });
      if (next) break;
    }
  }
  if (!next) return false;

  const snapshot = { ...next, publishedOn: workspace.today, historyFallback: history };
  const table = db.from('entries');
  const result = current
    ? await table.update({ id: next.id, data: snapshot, created_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId).eq('kind', 'suggestion').eq('id', current.id)
    : await table.insert({ id: next.id, workspace_id: workspaceId, kind: 'suggestion', data: snapshot });
  if (result.error && result.error.code !== '23505') throw result.error;
  // A concurrent writer may have won. The caller reads the canonical result in either case.
  return true;
}
