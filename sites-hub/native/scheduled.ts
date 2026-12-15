import { readJson } from '../worker/routes';
import { getPushSettings, type NativeEnvironment } from './routes';
import { createRegistry } from './registry';
import { createNativeSupabase } from './supabase';
import { runProactive } from './proactive';
import { exchangeOpenAiToken, readSigningKey } from './federation';
import { createIdeaMemoryResponses, runIdeaMemoryForInstallation } from '../../lib/server/idea-memory';
import { parseManualCheck, runManualCheck } from './manual-check';

const name = 'refresh_date_suggestions';
const inputSchema = {
  type: 'object',
  properties: { cursor: { type: 'string', description: 'The nextCursor from the previous result. Omit it to start the scheduled task. For the Site operator’s own space only, use test-my-devices:<UUID>, refresh-my-memory:<UUID> or poll-my-memory.' } },
  additionalProperties: false,
};

export async function runSchedulerTool(request: Request, env: NativeEnvironment): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const call = await readJson(request);
  const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: call?.id ?? null, result }, {
    headers: { 'Cache-Control': 'no-store' },
  });
  if (call?.method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
  if (call?.method === 'tools/list') {
    return reply({ tools: [{ name, description: 'Refresh saved suggestions and calendar reminders for Date Organiser spaces.', inputSchema }] });
  }
  if (call?.method !== 'tools/call') {
    return Response.json({ jsonrpc: '2.0', id: call?.id ?? null, error: { code: -32601, message: 'Method not found' } });
  }
  const toolResult = (value: object, isError = false) => reply({ content: [{ type: 'text', text: JSON.stringify(value) }], isError });
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  const uid = request.headers.get('oai-authenticated-user-id');
  if (!uid || !email || email !== env.DATE_ORGANISER_OPERATOR_EMAIL?.trim().toLowerCase()
    || !env.DB || !env.DATE_ORGANISER_SESSION_KEY || new URL(request.url).origin !== env.DATE_ORGANISER_NATIVE_ORIGIN) {
    return toolResult({ error: 'Only the Site operator can run this task.' }, true);
  }
  const params = call.params as { name?: string; arguments?: { cursor?: string } } | undefined;
  const cursor = params?.arguments?.cursor ?? '';
  if (params?.name !== name || typeof cursor !== 'string' || cursor.length > 255) return toolResult({ error: 'Invalid tool call.' }, true);
  const manual = parseManualCheck(cursor);
  if (!manual && cursor && !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cursor)) {
    return toolResult({ error: 'Invalid refresh cursor or manual check.' }, true);
  }
  const signingKey = readSigningKey(env.DATE_ORGANISER_WIF_JWK);
  if (!signingKey) {
    return toolResult({ error: 'The Site’s OpenAI identity is awaiting configuration.' }, true);
  }

  const registry = createRegistry(env.DB, env.DATE_ORGANISER_SESSION_KEY);
  try {
    if (manual) {
      const result = await runManualCheck({ manual, registry, env, signingKey, email, siteUserId: uid });
      return toolResult(result, 'error' in result);
    }
    const page = await registry.connectedAfter(cursor, 3);
    const installations = page.results.slice(0, 2);
    let sent = 0;
    let errors = 0;
    for (const installation of installations) {
      try {
        const { adminClient } = createNativeSupabase(await registry.open(installation));
        const admin = adminClient();
        const result = await runProactive(admin, getPushSettings(env));
        sent += result.sent;
        errors += result.errors;
        if (installation.identity_provider_id && installation.service_account_id) {
          try {
            const token = await exchangeOpenAiToken(env.DATE_ORGANISER_NATIVE_ORIGIN!, installation.subject, signingKey, {
              identityProviderId: installation.identity_provider_id,
              serviceAccountId: installation.service_account_id,
            });
            const memory = await runIdeaMemoryForInstallation(admin, createIdeaMemoryResponses(token));
            errors += memory.errors;
          } catch { errors += 1; }
        }
      } catch {
        errors += 1;
      }
    }
    return toolResult({
      processed: installations.length, sent, errors,
      nextCursor: page.results.length > installations.length ? installations.at(-1)?.origin : null,
    }, errors > 0);
  } catch {
    return toolResult({ error: 'The refresh task could not read the space registry.' }, true);
  }
}
