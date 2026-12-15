import type { SupabaseClient } from '@supabase/supabase-js';

const EXPIRY_MS = 21_000;
const CONCURRENT_WRITE_TOLERANCE_MS = 5_000;

async function presenceId(workspaceId: string, userId: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`partner-presence-v1:${workspaceId}:${userId}`)));
  // Produce a stable UUID from the hash, separate for each workspace member.
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function heartbeat(db: SupabaseClient, userId: string, now = Date.now(), active = true): Promise<boolean | null> {
  const { data: membership, error: membershipError } = await db.from('members').select('workspace_id').eq('user_id', userId).maybeSingle();
  if (membershipError) throw membershipError;
  if (!membership) return null;
  const workspaceId = membership.workspace_id as string;
  const { data: members, error: membersError } = await db.from('members').select('user_id').eq('workspace_id', workspaceId);
  if (membersError) throw membersError;
  const partners = (members || []).filter(member => member.user_id !== userId);
  if (active) {
    const ownId = await presenceId(workspaceId, userId);
    const { error: writeError } = await db.from('entries').upsert({ id: ownId, workspace_id: workspaceId, kind: 'dismissed', data: { presenceVersion: 1, activeAt: new Date(now).toISOString() } });
    if (writeError) throw writeError;
  }
  if (!partners.length) return false;
  const ids = await Promise.all(partners.map(member => presenceId(workspaceId, member.user_id)));
  const { data: rows, error: readError } = await db.from('entries').select('data').eq('workspace_id', workspaceId).eq('kind', 'dismissed').in('id', ids);
  if (readError) throw readError;
  return (rows || []).some(row => {
    if (row.data?.presenceVersion !== 1 || typeof row.data.activeAt !== 'string') return false;
    const age = now - Date.parse(row.data.activeAt);
    // A partner can write after this request started but before we read their row.
    return age >= -CONCURRENT_WRITE_TOLERANCE_MS && age <= EXPIRY_MS;
  });
}
