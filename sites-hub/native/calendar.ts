import type { SupabaseClient } from '@supabase/supabase-js';
import { renderDecisionCalendar, type DateCalendarEvent } from '@/lib/decision-calendar';
import type { Idea, StoredPlan } from '@/lib/domain';
import { base64url, decodeBase64url, utf8 } from './encoding';
import type { NativeDatabase } from './registry';

export const calendarSubscriptionPath = '/api/calendar/subscription';
export const calendarFeedPrefix = '/api/calendar/feed/';

type Scope = { site_user_id: string; supabase_user_id: string; workspace_id: string };
type Subscription = Scope & { nonce: string };

/** The database stores a random lookup key. The public capability also needs an HMAC. */
export function createCalendarSubscriptions(db: NativeDatabase, secret: string) {
  const scope = 'date-organiser:calendar:v1\0';
  const key = crypto.subtle.digest('SHA-256', utf8.encode(scope + secret)).then(bytes =>
    crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));

  async function url(origin: string, member: Scope, create: boolean): Promise<string | null> {
    if (create) {
      const nonce = base64url(crypto.getRandomValues(new Uint8Array(24)));
      await db.prepare(`INSERT INTO calendar_subscriptions (site_user_id, supabase_user_id, workspace_id, nonce)
        VALUES (?, ?, ?, ?) ON CONFLICT(site_user_id) DO UPDATE SET
        supabase_user_id = excluded.supabase_user_id, workspace_id = excluded.workspace_id, nonce = excluded.nonce
        WHERE calendar_subscriptions.supabase_user_id <> excluded.supabase_user_id
           OR calendar_subscriptions.workspace_id <> excluded.workspace_id`)
        .bind(member.site_user_id, member.supabase_user_id, member.workspace_id, nonce).run();
    }
    const item = await db.prepare('SELECT nonce FROM calendar_subscriptions WHERE site_user_id = ? AND supabase_user_id = ? AND workspace_id = ?')
      .bind(member.site_user_id, member.supabase_user_id, member.workspace_id).first<{ nonce: string }>();
    if (!item) return null;
    const signature = await crypto.subtle.sign('HMAC', await key, utf8.encode(scope + item.nonce));
    return `${origin}${calendarFeedPrefix}${item.nonce}.${base64url(new Uint8Array(signature))}.ics`;
  }

  async function lookup(pathname: string): Promise<Subscription | null> {
    const match = /^([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})\.ics$/.exec(pathname.slice(calendarFeedPrefix.length));
    if (!match) return null;
    const [, nonce, encodedSignature] = match;
    let signature: Uint8Array<ArrayBuffer>;
    try { signature = decodeBase64url(encodedSignature); } catch { return null; }
    if (!await crypto.subtle.verify('HMAC', await key, signature, utf8.encode(scope + nonce))) return null;
    return db.prepare('SELECT site_user_id, supabase_user_id, workspace_id, nonce FROM calendar_subscriptions WHERE nonce = ?')
      .bind(nonce).first<Subscription>();
  }

  function revoke(siteUserId: string) {
    return db.prepare('DELETE FROM calendar_subscriptions WHERE site_user_id = ?').bind(siteUserId).run();
  }

  return { url, lookup, revoke };
}

export async function calendarWorkspace(db: SupabaseClient, userId: string, workspaceId?: string): Promise<string | null> {
  const query = db.from('members').select('workspace_id').eq('user_id', userId);
  const { data, error } = await (workspaceId ? query.eq('workspace_id', workspaceId) : query).maybeSingle();
  if (error) throw error;
  return data?.workspace_id ?? null;
}

export async function calendarEvents(db: SupabaseClient, workspaceId: string): Promise<DateCalendarEvent[]> {
  const plans: StoredPlan[] = [];
  const pageSize = 200;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from('entries').select('id,data,created_at').eq('workspace_id', workspaceId).eq('kind', 'plan')
      .not('data->>date', 'is', null).order('id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      const plan = row.data as StoredPlan;
      if (plan && typeof plan.title === 'string' && typeof plan.date === 'string') {
        plans.push({ ...plan, id: row.id, createdAt: plan.createdAt || row.created_at });
      }
    }
    if ((data?.length ?? 0) < pageSize) break;
  }

  const ideaIds = [...new Set(plans.flatMap(plan => plan.ideaId ? [plan.ideaId] : []))];
  const durations = new Map<string, number>();
  const batchSize = 80;
  for (let offset = 0; offset < ideaIds.length; offset += batchSize) {
    const { data, error } = await db.from('entries').select('id,data').eq('workspace_id', workspaceId).eq('kind', 'idea')
      .in('id', ideaIds.slice(offset, offset + batchSize));
    if (error) throw error;
    for (const row of data ?? []) {
      const duration = (row.data as Idea | null)?.durationDays;
      if (typeof duration === 'number') durations.set(row.id, duration);
    }
  }
  return plans.map(({ id, title, date, durationDays, ideaId, createdAt, updatedAt, calendarSequence }) => ({
    id, title, date, durationDays: durationDays ?? (ideaId ? durations.get(ideaId) : undefined), createdAt, updatedAt, sequence: calendarSequence,
  }));
}

export function calendarFeed(events: DateCalendarEvent[], method: string): Response {
  return new Response(method === 'HEAD' ? null : renderDecisionCalendar(events), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="date-organiser.ics"',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow, nosnippet',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
