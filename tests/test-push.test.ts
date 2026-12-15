import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendTestPush } from '../sites-hub/native/test-push';

type Query = { table: string; filters: [string, unknown][] };

function adminFixture(options: {
  members?: { user_id: string }[];
  subscriptions?: { endpoint: string; user_id: string; subscription: { keys: { p256dh: string; auth: string } } }[];
  claims?: boolean[];
} = {}) {
  const queries: Query[] = [];
  const claims: { wid: string; uid: string; notice_kind: string }[] = [];
  const results = [options.members ?? [], options.subscriptions ?? []];
  const admin = {
    from(table: string) {
      const query: Query = { table, filters: [] };
      queries.push(query);
      const builder = {
        select() { return builder; },
        eq(field: string, value: unknown) { query.filters.push([field, value]); return builder; },
        in(field: string, value: unknown) { query.filters.push([field, value]); return builder; },
        then(resolve: (value: { data: unknown[]; error: null }) => unknown, reject?: (reason: unknown) => unknown) {
          const index = table === 'members' ? 0 : 1;
          return Promise.resolve({ data: results[index], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    async rpc(name: string, args: { wid: string; uid: string; notice_kind: string }) {
      assert.equal(name, 'claim_notification');
      claims.push(args);
      const next = options.claims?.shift();
      return { data: next ?? true, error: null };
    },
  } as unknown as SupabaseClient;
  return { admin, queries, claims };
}

const push = { publicKey: 'public', privateKey: 'private', subject: 'mailto:test@example.net' };
const id = 'a7bb689d-8627-4f4b-9a8d-1c7f3013b5c2';
const device = (endpoint: string, user_id: string) => ({
  endpoint,
  user_id,
  subscription: { keys: { p256dh: 'public-key', auth: 'auth-secret' } },
});

test('test push is scoped to verified workspace members and reports provider outcomes by role', async () => {
  const { admin, queries, claims } = adminFixture({
    members: [{ user_id: 'owner' }, { user_id: 'partner' }],
    subscriptions: [
      device('https://push.example/device-owner', 'owner'),
      device('https://push.example/device-partner', 'partner'),
    ],
  });
  const statuses = [201, 410];
  const result = await sendTestPush({ admin, workspaceId: 'workspace-1', ownerUserId: 'owner', partnerUserId: 'partner', push, runId: id, sender: async (_sub, payload, config) => {
    assert.deepEqual(JSON.parse(payload), {
      title: 'Date Organiser test',
      body: 'This is a test notification. No action is needed.',
    });
    assert.equal(config, push);
    return new Response(null, { status: statuses.shift() });
  } });

  assert.deepEqual(result, {
    owner: { subscribedDevices: 1, accepted: 1, failed: 0, expired: 0, alreadyClaimed: false, setupFailed: false, claimFailed: false },
    partner: { subscribedDevices: 1, accepted: 0, failed: 0, expired: 1, alreadyClaimed: false, setupFailed: false, claimFailed: false },
  });
  assert.deepEqual(queries[0], { table: 'members', filters: [['workspace_id', 'workspace-1'], ['user_id', ['owner', 'partner']]] });
  assert.deepEqual(queries[1], { table: 'push_subscriptions', filters: [['workspace_id', 'workspace-1'], ['user_id', ['owner', 'partner']]] });
  assert.deepEqual(claims, [
    { wid: 'workspace-1', uid: 'owner', notice_kind: `test:${id}` },
    { wid: 'workspace-1', uid: 'partner', notice_kind: `test:${id}` },
  ]);
});

test('an unverified partner is excluded, and an existing claim prevents provider sends', async () => {
  const { admin, queries, claims } = adminFixture({
    members: [{ user_id: 'owner' }],
    subscriptions: [device('https://push.example/device-owner', 'owner')],
    claims: [false],
  });
  let sends = 0;
  const result = await sendTestPush({ admin, workspaceId: 'workspace-1', ownerUserId: 'owner', partnerUserId: 'unverified', push, runId: id, sender: async () => {
    sends += 1;
    return new Response(null, { status: 201 });
  } });

  assert.equal(sends, 0);
  assert.deepEqual(result.owner, { subscribedDevices: 1, accepted: 0, failed: 0, expired: 0, alreadyClaimed: true, setupFailed: false, claimFailed: false });
  assert.deepEqual(result.partner, { subscribedDevices: 0, accepted: 0, failed: 0, expired: 0, alreadyClaimed: false, setupFailed: false, claimFailed: false });
  assert.deepEqual(queries[1].filters, [['workspace_id', 'workspace-1'], ['user_id', ['owner']]]);
  assert.deepEqual(claims, [{ wid: 'workspace-1', uid: 'owner', notice_kind: `test:${id}` }]);
});

test('missing push settings and invalid test identifiers make no database or provider calls', async () => {
  const { admin, queries } = adminFixture({ members: [{ user_id: 'owner' }] });
  let sends = 0;
  assert.deepEqual(await sendTestPush({ admin, workspaceId: 'workspace-1', ownerUserId: 'owner', push: undefined, runId: id, sender: async () => {
    sends += 1;
    return new Response(null, { status: 201 });
  } }), {
    owner: { subscribedDevices: 0, accepted: 0, failed: 0, expired: 0, alreadyClaimed: false, setupFailed: false, claimFailed: false },
    partner: { subscribedDevices: 0, accepted: 0, failed: 0, expired: 0, alreadyClaimed: false, setupFailed: false, claimFailed: false },
  });
  await sendTestPush({ admin, workspaceId: 'workspace-1', ownerUserId: 'owner', push, runId: 'not-a-uuid', sender: async () => {
    sends += 1;
    return new Response(null, { status: 201 });
  } });
  assert.equal(queries.length, 0);
  assert.equal(sends, 0);
});
