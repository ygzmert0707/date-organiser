import type { SupabaseClient } from '@supabase/supabase-js';
import { sendWebPush } from './web-push';
import type { ProactivePushConfig } from './proactive';

type Role = 'owner' | 'partner';

export type TestPushRoleResult = {
  subscribedDevices: number;
  accepted: number;
  failed: number;
  expired: number;
  alreadyClaimed: boolean;
  setupFailed: boolean;
  claimFailed: boolean;
};

export type TestPushResult = Record<Role, TestPushRoleResult>;

type SubscriptionRow = {
  endpoint: string;
  user_id: string;
  subscription: { keys: { p256dh: string; auth: string } };
};

type PushSender = typeof sendWebPush;

const emptyRoleResult = (): TestPushRoleResult => ({
  subscribedDevices: 0,
  accepted: 0,
  failed: 0,
  expired: 0,
  alreadyClaimed: false,
  setupFailed: false,
  claimFailed: false,
});

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export type SendTestPushInput = {
  admin: SupabaseClient;
  workspaceId: string;
  ownerUserId: string;
  partnerUserId?: string;
  push?: ProactivePushConfig;
  runId: string;
  /** Injection seam for isolated tests; callers normally use the default sender. */
  sender?: PushSender;
};

/** Sends a one-off push only to the workspace owner and a verified partner. */
export async function sendTestPush({
  admin,
  workspaceId,
  ownerUserId,
  partnerUserId,
  push,
  runId,
  sender = sendWebPush,
}: SendTestPushInput): Promise<TestPushResult> {
  const result: TestPushResult = { owner: emptyRoleResult(), partner: emptyRoleResult() };
  if (!push || !validUuid(runId)) return result;

  const requestedUsers = [ownerUserId, ...(partnerUserId ? [partnerUserId] : [])];
  const { data: members, error: memberError } = await admin
    .from('members')
    .select('user_id')
    .eq('workspace_id', workspaceId)
    .in('user_id', requestedUsers);
  if (memberError) {
    result.owner.setupFailed = true;
    if (partnerUserId) result.partner.setupFailed = true;
    return result;
  }

  const verifiedUsers = new Set((members || []).map((member) => member.user_id as string));
  const roles: { role: Role; userId: string }[] = [];
  if (verifiedUsers.has(ownerUserId)) roles.push({ role: 'owner', userId: ownerUserId });
  if (partnerUserId && partnerUserId !== ownerUserId && verifiedUsers.has(partnerUserId)) {
    roles.push({ role: 'partner', userId: partnerUserId });
  }
  if (!roles.length) return result;

  const userIds = roles.map(({ userId }) => userId);
  const { data: subscriptions, error: subscriptionError } = await admin
    .from('push_subscriptions')
    .select('endpoint,user_id,subscription')
    .eq('workspace_id', workspaceId)
    .in('user_id', userIds);
  if (subscriptionError) {
    for (const { role } of roles) result[role].setupFailed = true;
    return result;
  }

  const byUser = new Map<string, SubscriptionRow[]>();
  for (const row of (subscriptions || []) as SubscriptionRow[]) {
    const rows = byUser.get(row.user_id) || [];
    rows.push(row);
    byUser.set(row.user_id, rows);
  }

  const payload = JSON.stringify({
    title: 'Date Organiser test',
    body: 'This is a test notification. No action is needed.',
  });
  for (const { role, userId } of roles) {
    const devices = byUser.get(userId) || [];
    result[role].subscribedDevices = devices.length;
    if (!devices.length) continue;

    const { data: claimed, error: claimError } = await admin.rpc('claim_notification', {
      wid: workspaceId,
      uid: userId,
      notice_kind: `test:${runId}`,
    });
    if (claimError) {
      result[role].claimFailed = true;
      continue;
    }
    if (!claimed) {
      result[role].alreadyClaimed = true;
      continue;
    }

    for (const row of devices) {
      try {
        const response = await sender(
          { ...row.subscription, endpoint: row.endpoint },
          payload,
          push,
        );
        if (response.status === 404 || response.status === 410) result[role].expired += 1;
        else if (response.ok) result[role].accepted += 1;
        else result[role].failed += 1;
      } catch {
        result[role].failed += 1;
      }
    }
  }
  return result;
}
