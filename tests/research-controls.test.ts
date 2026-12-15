import test from 'node:test';
import assert from 'node:assert/strict';
import { createResearch } from '../lib/server/research-core';

function fixture() {
  const rows = [{ id: 'job-1', workspace_id: 'space-1', status: 'pending', provider_response_id: 'private-response' }];
  const calls: string[] = [];
  let result: { status: 'cancelled' } | { status: 'complete'; reply: never } = { status: 'cancelled' };
  const admin = {
    from(table: string) {
      assert.equal(table, 'research_jobs');
      let filters: Record<string, unknown> = {};
      let deleting = false;
      const builder = {
        select() { if (deleting) { const matched = rows.filter(row => Object.entries(filters).every(([k,v]) => row[k as keyof typeof row] === v)); for (const row of matched) rows.splice(rows.indexOf(row), 1); return Promise.resolve({data: matched, error: null}); } return builder; },
        delete() { deleting = true; return builder; },
        eq(key: string, value: unknown) { filters[key] = value; return builder; },
        maybeSingle() { return Promise.resolve({data: rows.find(row => Object.entries(filters).every(([k,v]) => row[k as keyof typeof row] === v)) ?? null, error: null}); },
      };
      return builder;
    },
  };
  const ai = { cancelPlanResearch: async (id: string) => { calls.push(id); return result; } };
  const research = createResearch({ adminClient: () => admin as never, ai: ai as never });
  return { rows, calls, research, setComplete: () => { result = {status:'complete', reply: {} as never}; } };
}

test('cancellation is scoped to the authenticated workspace and uses only the stored provider id', async () => {
  const {rows, calls, research} = fixture();
  assert.equal(await research.cancelResearch('other-space', 'job-1'), 'not_found');
  assert.deepEqual(calls, []);
  assert.equal(await research.cancelResearch('space-1', 'job-1'), 'cancelled');
  assert.deepEqual(calls, ['private-response']);
  assert.equal(rows.length, 0);
});

test('a completed provider result remains available for normal persistence after a cancel race', async () => {
  const {rows, research, setComplete} = fixture();
  setComplete();
  assert.equal(await research.cancelResearch('space-1', 'job-1'), 'finished');
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].provider_response_id, 'private-response');
});
