import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { heartbeat } from '../lib/server/partner-presence';

function database() {
  const members = [{ user_id: 'one', workspace_id: 'space' }, { user_id: 'two', workspace_id: 'space' }];
  const entries = new Map<string, { id: string; workspace_id: string; kind: string; data: unknown }>();
  const db = {
    from(table: string) {
      const filters: Array<(row: any) => boolean> = [];
      let values: string[] | undefined;
      const query: any = {
        select() { return query; },
        eq(key: string, value: string) { filters.push(row => row[key] === value); return query; },
        in(_key: string, ids: string[]) { values = ids; return query; },
        async maybeSingle() { return { data: members.find(row => filters.every(filter => filter(row))) ?? null, error: null }; },
        async upsert(row: any) { entries.set(row.id, row); return { error: null }; },
        then(resolve: (result: unknown) => void) {
          const rows = table === 'members' ? members : [...entries.values()].filter(row => !values || values.includes(row.id));
          resolve({ data: rows.filter(row => filters.every(filter => filter(row))), error: null });
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { db, entries };
}

test('presence is scoped to authenticated members and expires', async () => {
  const { db, entries } = database();
  const now = Date.parse('2026-12-07T12:00:00Z');
  assert.equal(await heartbeat(db, 'missing', now), null);
  assert.equal(entries.size, 0);
  assert.equal(await heartbeat(db, 'one', now), false);
  assert.equal(await heartbeat(db, 'two', now + 1000), true);
  assert.equal(await heartbeat(db, 'one', now), true);
  assert.equal(await heartbeat(db, 'two', now + 20_000, false), true);
  assert.equal(await heartbeat(db, 'one', now + 22_001), false);
  assert.equal(entries.size, 2);
});
