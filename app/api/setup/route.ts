import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isSameOriginRequest } from '@/lib/server/partner-invite';
import { InstallationSetupError, saveInstallationConfig, withInstallationSetup } from '@/lib/server/installation-config';

export const runtime = 'nodejs';
const inputSchema = z.object({
  setupToken: z.string().min(1).max(512),
  supabaseUrl: z.string().trim().max(300),
  supabasePublishableKey: z.string().trim().min(1).max(500),
  supabaseSecretKey: z.string().trim().min(1).max(500),
  openAiApiKey: z.string().trim().max(500).optional().default(''),
  ownerName: z.string().trim().min(1).max(80),
  ownerEmail: z.string().trim().toLowerCase().email().max(254),
});
type JsonBody = { error: string } | { activationToken: string };
const json = (body: JsonBody, status: number) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' } });
class SetupInputError extends Error {}

function requestOrigin(request: Request) {
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host');
  if (host) return new URL((proto || new URL(request.url).protocol.slice(0, -1)) + '://' + host).origin;
  return new URL(request.url).origin;
}
function isLoopbackHost(hostname: string) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}
function isSecureSetupContext(request: Request) {
  try {
    const browserOrigin = request.headers.get('origin');
    if (!browserOrigin) return false;
    const origin = new URL(browserOrigin);
    if (origin.origin !== requestOrigin(request)) return false;
    return origin.protocol === 'https:' || (process.env.NODE_ENV === 'development' && origin.protocol === 'http:' && isLoopbackHost(origin.hostname));
  } catch { return false; }
}
function isValidSetupSecret(provided: string, expected: string | undefined) {
  const normalized = expected?.trim();
  if (!normalized || normalized.length < 24) return false;
  const providedBytes = Buffer.from(provided, 'utf8');
  const expectedBytes = Buffer.from(normalized, 'utf8');
  if (providedBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(providedBytes, expectedBytes);
}
function parseSupabaseOrigin(value: string, request: Request) {
  let url: URL;
  try { url = new URL(value); } catch { throw new SetupInputError('Enter a valid Supabase project URL.'); }
  const hosted = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.supabase\.co$/i.test(url.hostname) && url.protocol === 'https:';
  const site = new URL(requestOrigin(request));
  const local = process.env.NODE_ENV === 'development' && url.protocol === 'http:' && isLoopbackHost(url.hostname) && isLoopbackHost(site.hostname);
  if ((!hosted || Boolean(url.port)) && !local) throw new SetupInputError('Use the HTTPS project URL ending in .supabase.co.');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new SetupInputError('Use a Supabase project origin without credentials, a path or a query.');
  return url.origin;
}
function validatePublishableKey(key: string) {
  if (/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) return;
  if (key.startsWith('eyJ')) {
    try {
      const payload = JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString('utf8')) as { role?: unknown };
      if (payload.role === 'anon') return;
    } catch { /* Rejected below. */ }
  }
  throw new SetupInputError('Use a Supabase publishable key, not a secret key.');
}
function validateOpenAiKeySyntax(key: string) {
  if (key && !/^sk-(?:(?:proj|svcacct)-)?[A-Za-z0-9_-]{20,}$/.test(key)) throw new SetupInputError('Enter a valid OpenAI project API key.');
}
function safeSupabaseClient(url: string, key: string) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
  });
}
async function validateKeysAndSchema(projectUrl: string, publishableKey: string, secretKey: string) {
  let settingsResponse: Response;
  try {
    settingsResponse = await fetch(projectUrl + '/auth/v1/settings', { headers: { apikey: publishableKey }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } catch { throw new SetupInputError('Could not reach the Supabase project. Check the URL and try again.'); }
  if (settingsResponse.status === 401 || settingsResponse.status === 403) throw new SetupInputError('The Supabase publishable key was rejected.');
  if (!settingsResponse.ok) throw new SetupInputError('Could not verify the Supabase publishable key.');

  const admin = safeSupabaseClient(projectUrl, secretKey);
  const { error: authError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
  if (authError) throw new SetupInputError('The Supabase secret key could not access Auth administration.');
  const { error: membersError } = await admin.from('members').select('user_id').limit(2);
  if (membersError) throw new SetupInputError('The Date Organiser database schema is not installed or the secret key cannot read it.');

  // An unused digest makes this an idempotent, read-only schema/migration check.
  const { error: rpcError } = await admin.rpc('lookup_partner_invite', { p_code_hash: '0'.repeat(64) });
  if (rpcError?.code === 'PGRST202') throw new SetupInputError('The Date Organiser setup migration is missing from this project.');
  if (rpcError) throw new SetupInputError('Could not verify the Date Organiser setup migration.');
  return admin;
}
async function findAuthUser(admin: ReturnType<typeof safeSupabaseClient>, email: string) {
  for (let page = 1; page <= 1000; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw new SetupInputError('Could not look up the existing owner account.');
    const match = data.users.find(user => user.email?.toLowerCase() === email);
    if (match) return match;
    if (!data.nextPage) return null;
  }
  throw new SetupInputError('Could not complete the owner account lookup.');
}
async function provisionOwner(admin: ReturnType<typeof safeSupabaseClient>, email: string, name: string) {
  const { data: members, error: membersError } = await admin.from('members').select('user_id').limit(2);
  if (membersError) throw new SetupInputError('Could not read the existing workspace.');
  if (members.length > 1) throw new SetupInputError('This Supabase project already has another workspace member.');

  let owner = null;
  if (members.length === 1) {
    const { data, error } = await admin.auth.admin.getUserById(members[0].user_id);
    if (error) throw new SetupInputError('Could not check the existing workspace owner.');
    if (data.user?.email?.toLowerCase() !== email) throw new SetupInputError('This Supabase project already has a different workspace owner.');
    owner = data.user;
  } else {
    owner = await findAuthUser(admin, email);
    if (!owner) {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
      if (error || !data.user) {
        const duplicate = error?.code === 'email_exists' || error?.code === 'user_already_exists';
        if (duplicate) owner = await findAuthUser(admin, email);
        if (!owner) throw new SetupInputError('Could not create the owner account. Check the Supabase Auth settings.');
      } else owner = data.user;
    }
  }
  if (!owner) throw new SetupInputError('Could not prepare the owner account.');
  const { data: workspaceId, error: initializeError } = await admin.rpc('initialize_couple', { p_owner_id: owner.id, p_owner_name: name });
  if (initializeError || !workspaceId) {
    if (/already has a workspace/i.test(initializeError?.message || '')) throw new SetupInputError('This Supabase project already has another workspace member.');
    throw new SetupInputError('Could not initialise the owner workspace. Check that the installed schema is current.');
  }
  return owner;
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request) || !isSecureSetupContext(request)) return json({ error: 'Setup requires a secure, same-origin request.' }, 403);
  const setupToken = process.env.DATE_ORGANISER_SETUP_TOKEN?.trim();
  if (!setupToken || setupToken.length < 24) return json({ error: 'Server setup is not enabled. Configure DATE_ORGANISER_SETUP_TOKEN with at least 24 characters.' }, 503);
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: 'Enter all setup details in the required format.' }, 400);
  const body = parsed.data;
  if (!isValidSetupSecret(body.setupToken, setupToken)) return json({ error: 'The setup token is incorrect.' }, 403);

  try {
    const projectUrl = parseSupabaseOrigin(body.supabaseUrl, request);
    validatePublishableKey(body.supabasePublishableKey);
    validateOpenAiKeySyntax(body.openAiApiKey);
    const activationToken = await withInstallationSetup(async () => {
      const admin = await validateKeysAndSchema(projectUrl, body.supabasePublishableKey, body.supabaseSecretKey);
      // Models listing is non-billable. Reject explicit invalid-key responses; a 403 may
      // mean the project restricts model listing, so it is accepted.
      if (body.openAiApiKey) {
        try {
          const response = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: 'Bearer ' + body.openAiApiKey }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
          if (response.status === 401) throw new SetupInputError('The OpenAI API key was rejected.');
        } catch (error) {
          if (error instanceof SetupInputError) throw error;
          // A network outage does not block an otherwise syntactically valid installation.
        }
      }
      const owner = await provisionOwner(admin, body.ownerEmail, body.ownerName);
      const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: body.ownerEmail });
      const activationToken = data?.properties?.hashed_token;
      if (error || data?.user?.id !== owner.id || !activationToken) throw new SetupInputError('The workspace is ready, but its activation code could not be created. Retry setup with the same owner email.');
      await saveInstallationConfig({ supabaseUrl: projectUrl, supabasePublishableKey: body.supabasePublishableKey, supabaseSecretKey: body.supabaseSecretKey, ...(body.openAiApiKey ? { openAiApiKey: body.openAiApiKey } : {}) });
      return activationToken;
    });
    return json({ activationToken }, 200);
  } catch (error) {
    if (error instanceof InstallationSetupError) return json({ error: error.message }, 409);
    if (error instanceof SetupInputError) return json({ error: error.message }, 400);
    return json({ error: 'Setup could not be completed. Please try again.' }, 500);
  }
}
