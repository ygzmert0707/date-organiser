import type { SupabaseClient } from '@supabase/supabase-js';
import { getWorkspace } from '../../lib/server/workspace';
import { sendWebPush } from './web-push';
import { refreshDailySuggestion } from '../../lib/server/suggestion-history';

export type ProactivePushConfig = { publicKey: string; privateKey: string; subject: string };

function allowedEndpoint(value: string): boolean {
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === 'https:'
      && ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']
        .some((host) => endpoint.hostname === host || endpoint.hostname.endsWith('.' + host));
  } catch {
    return false;
  }
}

export async function runProactive(
  admin: SupabaseClient,
  push?: ProactivePushConfig,
): Promise<{ sent: number; errors: number }> {
  let sent = 0;
  let errors = 0;
  const { data: workspaces, error } = await admin.from('workspaces').select('id');
  if (error) throw error;

  for (const workspaceRow of workspaces || []) {
    const { data: members, error: memberError } = await admin
      .from('members')
      .select('user_id')
      .eq('workspace_id', workspaceRow.id);
    if (memberError) {
      errors++;
      continue;
    }
    if (!members?.length) continue;

    let state: Awaited<ReturnType<typeof getWorkspace>>;
    try {
      state = await getWorkspace(admin, members[0].user_id, push?.publicKey ?? null);
    } catch {
      errors++;
      continue;
    }
    if (!state) continue;

    const workspace = state.workspace;
    let daily = workspace;
    try {
      if (await refreshDailySuggestion(admin, workspaceRow.id, workspace) && push) {
        daily = (await getWorkspace(admin, members[0].user_id, push.publicKey))?.workspace ?? workspace;
      }
    } catch {
      errors++;
      continue;
    }
    if (!push) continue;
    const recommendation = daily.suggestion;
    const active = recommendation?.publishedOn === daily.today
      && !daily.plans.some(plan => plan.suggestionIds?.includes(recommendation.id))
      ? recommendation : null;

    const cutoff = new Date(daily.today + 'T12:00:00Z');
    cutoff.setUTCDate(cutoff.getUTCDate() + 14);
    const horizon = cutoff.toISOString().slice(0, 10);
    const { data: subscriptions, error: pushError } = await admin
      .from('push_subscriptions')
      .select('endpoint,user_id,subscription')
      .eq('workspace_id', workspaceRow.id);
    if (pushError) {
      errors++;
      continue;
    }

    for (const member of workspace.members) {
      const memberSubscriptions = (subscriptions || []).filter((item) => item.user_id === member.id);
      if (!memberSubscriptions.length) continue;
      const needsAvailabilityUpdate = !member.knownThrough || member.knownThrough <= horizon;
      const kinds = [
        needsAvailabilityUpdate ? 'availability' : null,
        active ? 'suggestion' : null,
      ].filter((kind): kind is string => Boolean(kind));

      for (const kind of kinds) {
        const { data: claimed, error: claimError } = kind === 'suggestion' && active
          ? await admin.rpc('claim_suggestion_notification', {
            wid: workspaceRow.id,
            uid: member.id,
            suggestion_id: active.id,
          })
          : await admin.rpc('claim_notification', {
            wid: workspaceRow.id,
            uid: member.id,
            notice_kind: kind,
          });
        if (claimError) {
          errors++;
          continue;
        }
        if (!claimed) continue;

        const payload = JSON.stringify(kind === 'availability'
          ? { title: 'Update your calendar', body: 'Update your available days and how far ahead your calendar is known.' }
          : { title: 'A new idea is ready', body: 'There is a new suggestion for you both.' });
        for (const subscriptionRow of memberSubscriptions) {
          if (!allowedEndpoint(subscriptionRow.endpoint)) {
            errors++;
            continue;
          }
          try {
            const response = await sendWebPush(
              { ...subscriptionRow.subscription, endpoint: subscriptionRow.endpoint },
              payload,
              push,
            );
            if (response.status === 404 || response.status === 410) {
              const { error: deleteError } = await admin.from('push_subscriptions')
                .delete()
                .eq('endpoint', subscriptionRow.endpoint);
              if (deleteError) errors++;
            } else if (!response.ok) {
              errors++;
            } else {
              sent++;
            }
          } catch {
            errors++;
          }
        }
      }
    }
  }
  return { sent, errors };
}
