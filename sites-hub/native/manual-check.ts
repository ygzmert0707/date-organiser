import { createIdeaMemoryResponses, createIdeaMemoryStore, runIdeaMemoryCycle } from '../../lib/server/idea-memory';
import { getWorkspace } from '../../lib/server/workspace';
import { exchangeOpenAiToken, type readSigningKey } from './federation';
import type { createRegistry } from './registry';
import { getPushSettings, type NativeEnvironment } from './routes';
import { createNativeSupabase } from './supabase';
import { sendTestPush } from './test-push';

type ManualCheck =
  | { type: 'push' | 'memory'; runId: string }
  | { type: 'poll' };

export function parseManualCheck(cursor: string): ManualCheck | null {
  if (cursor === 'poll-my-memory') return { type: 'poll' };
  const match = /^(test-my-devices|refresh-my-memory):([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(cursor);
  if (!match) return null;
  return { type: match[1].toLowerCase() === 'test-my-devices' ? 'push' : 'memory', runId: match[2].toLowerCase() };
}

type ManualCheckInput = {
  manual: ManualCheck;
  registry: ReturnType<typeof createRegistry>;
  env: NativeEnvironment;
  signingKey: NonNullable<ReturnType<typeof readSigningKey>>;
  email: string;
  siteUserId: string;
};

export async function runManualCheck({ manual, registry, env, signingKey, email, siteUserId }: ManualCheckInput) {
  const owner = await registry.member(email);
  if (!owner?.active || owner.role !== 'owner' || owner.site_user_id !== siteUserId) {
    return { error: 'The operator must be the verified owner of this space.' };
  }
  const installation = await registry.installation(owner.origin);
  if (!installation?.active) return { error: 'The operator’s space is not connected.' };

  const admin = createNativeSupabase(await registry.open(installation)).adminClient();
  const { data: spaces, error: spacesError } = await admin.from('workspaces').select('id').limit(2);
  if (spacesError || spaces?.length !== 1) return { error: 'Could not resolve one shared space for this operator.' };
  const workspaceId = spaces[0].id as string;
  const { data: members, error: membersError } = await admin.from('members').select('user_id').eq('workspace_id', workspaceId).limit(3);
  if (membersError || !members?.length || members.length > 2) return { error: 'Could not verify the members of this space.' };

  const [partner, users] = await Promise.all([
    registry.partner(owner.origin),
    Promise.all(members.map(member => admin.auth.admin.getUserById(member.user_id))),
  ]);
  if (users.some(result => result.error || !result.data.user?.email)) return { error: 'Could not verify the members of this space.' };
  const allowed = users.map(result => result.data.user!);
  const ownerUser = allowed.find(user => user.email?.trim().toLowerCase() === email);
  const partnerUser = partner?.active ? allowed.find(user => user.email?.trim().toLowerCase() === partner.email) : undefined;
  if (!ownerUser || allowed.some(user => user.id !== ownerUser.id && user.id !== partnerUser?.id)) {
    return { error: 'The registered accounts do not match the members of this space.' };
  }

  if (manual.type === 'push') {
    const push = getPushSettings(env);
    if (!push) return { error: 'Push notifications are not configured for this Site.' };
    return sendTestPush({ admin, workspaceId, ownerUserId: ownerUser.id, partnerUserId: partnerUser?.id, push, runId: manual.runId });
  }

  const store = createIdeaMemoryStore(admin);
  const previous = await store.read(workspaceId);
  if (manual.type === 'poll' && !previous.analysisJob) {
    return { status: 'idle', storedThemes: previous.ideaPreferences.length };
  }
  if (!installation.identity_provider_id || !installation.service_account_id || !env.DATE_ORGANISER_NATIVE_ORIGIN) {
    return { error: 'The operator’s space is not connected to OpenAI.' };
  }
  const workspace = await getWorkspace(admin, ownerUser.id);
  if (!workspace || workspace.workspaceId !== workspaceId) return { error: 'Could not load the operator’s shared space.' };
  const token = await exchangeOpenAiToken(env.DATE_ORGANISER_NATIVE_ORIGIN, installation.subject, signingKey, {
    identityProviderId: installation.identity_provider_id,
    serviceAccountId: installation.service_account_id,
  });
  const status = await runIdeaMemoryCycle({
    workspaceId,
    ideas: workspace.workspace.ideas,
    plans: workspace.workspace.plans,
    store,
    responses: createIdeaMemoryResponses(token),
    ...(manual.type === 'memory' ? { manualRunId: manual.runId } : { pollOnly: true }),
  });
  return { status, storedThemes: (await store.read(workspaceId)).ideaPreferences.length };
}
