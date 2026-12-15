import { z } from 'zod';
import { createAi } from '@/lib/ai-core';
import { createResearch } from '@/lib/server/research-core';
import { createIdeaMemoryResponses, createIdeaMemoryStore, pollIdeaMemoryOnGet } from '@/lib/server/idea-memory';
import { createWorkspaceApi } from '@/lib/server/workspace-api';
import { isValidPassword, PASSWORD_REQUIREMENTS } from '@/lib/password-policy';
import { clearSession, readSession, upstreamCookieHeader, writeSession } from '../worker/session';
import { readJson, sameOriginMutation } from '../worker/routes';
import { unwrapPartnerInviteCode, wrapPartnerInviteCode } from '../worker/invitations';
import { aiAudience, exchangeOpenAiToken, federationMetadata, readSigningKey } from './federation';
import { createRegistry, type NativeDatabase, type SiteIdentity } from './registry';
import { createNativeSupabase } from './supabase';
import { base64url } from './encoding';
import { calendarEvents, calendarFeed, calendarFeedPrefix, calendarSubscriptionPath, calendarWorkspace, createCalendarSubscriptions } from './calendar';

export type NativeEnvironment = {
  DB?: NativeDatabase;
  DATE_ORGANISER_SESSION_KEY?: string;
  DATE_ORGANISER_NATIVE_ORIGIN?: string;
  DATE_ORGANISER_WIF_JWK?: string;
  OPENAI_MODEL?: string;
  OPENAI_RESEARCH_MODEL?: string;
  DATE_ORGANISER_OPERATOR_EMAIL?: string;
  DATE_ORGANISER_VAPID_PUBLIC_KEY?: string;
  DATE_ORGANISER_VAPID_PRIVATE_KEY?: string;
  DATE_ORGANISER_VAPID_SUBJECT?: string;
};

export function getPushSettings(env: NativeEnvironment) {
  const { DATE_ORGANISER_VAPID_PUBLIC_KEY: publicKey, DATE_ORGANISER_VAPID_PRIVATE_KEY: privateKey, DATE_ORGANISER_VAPID_SUBJECT: subject } = env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : undefined;
}

const emailSchema = z.string().trim().max(254).email().transform(email => email.toLowerCase());
const passwordSchema = z.string().min(1).max(128);
const credentials = z.object({ email: emailSchema, password: passwordSchema });
const setupForm = z.object({
  name: z.string().trim().min(1).max(80),
  password: passwordSchema,
  supabaseUrl: z.string().trim().max(255).transform(url => url.replace(/\/$/, ''))
    .refine(url => /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)),
  supabasePublishableKey: z.string().trim().min(20).max(2_048),
  supabaseSecretKey: z.string().trim().min(20).max(2_048),
});
const mappingForm = z.object({
  identityProviderId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,160}$/),
  serviceAccountId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,160}$/),
});

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
const reject = (error: string, status: number) => reply({ error }, status);

function setupPreflightFailure(error: unknown): { message: string; status: number } {
  const value = error && typeof error === 'object' ? error as { status?: unknown; code?: unknown } : {};
  const status = typeof value.status === 'number' ? value.status : undefined;
  const code = typeof value.code === 'string' ? value.code.toUpperCase() : '';
  if (status === 401) return {
    message: 'Supabase rejected the secret key. Check that it belongs to this exact project URL.',
    status: 401,
  };
  if (code === 'PGRST205' || code === '42P01' || status === 404) return {
    message: 'The Date Organiser tables are missing or unavailable through the Data API. For a new project, run the setup SQL; for an existing project, check Data API visibility and schema exposure.',
    status: 400,
  };
  if (code === '42501' || status === 403) return {
    message: 'Supabase denied access to the workspace table. Check Data API exposure and service_role SELECT grants.',
    status: 403,
  };
  if (status === 0 || (status !== undefined && status >= 500)) return {
    message: 'Could not reach the Supabase project or its API did not complete the setup check. Check its URL and retry.',
    status: 503,
  };
  return {
    message: 'Supabase returned an unexpected setup response. Check the project URL and key fields; no setup changes were made.',
    status: 502,
  };
}

function swappedModernSupabaseKeys(publishableKey: string, secretKey: string): boolean {
  return publishableKey.startsWith('sb_secret_') || secretKey.startsWith('sb_publishable_');
}

function verifiedVisitor(request: Request): SiteIdentity | null {
  const id = request.headers.get('oai-authenticated-user-id');
  const email = emailSchema.safeParse(request.headers.get('oai-authenticated-user-email'));
  return id && id.length <= 256 && email.success ? { id, email: email.data } : null;
}

export async function routeNative(request: Request, env: NativeEnvironment): Promise<Response | null> {
  const { origin, pathname } = new URL(request.url);
  const issuer = env.DATE_ORGANISER_NATIVE_ORIGIN;
  const signingKey = readSigningKey(env.DATE_ORGANISER_WIF_JWK);
  if (request.method === 'GET' && signingKey && issuer === origin) {
    const metadata = federationMetadata(pathname, issuer, signingKey);
    if (metadata) return metadata;
  }
  if (!pathname.startsWith('/api/')) return null;
  const feedRequest = pathname.startsWith(calendarFeedPrefix);
  const key = env.DATE_ORGANISER_SESSION_KEY;
  if (!env.DB || !key || key.length < 32 || issuer !== origin) {
    return reply({ error: 'Date Organiser is waiting for its Sites storage configuration.', setupRequired: true }, 503);
  }
  if (request.method !== 'GET' && !(feedRequest && request.method === 'HEAD') && !sameOriginMutation(request)) return reject('This request could not be verified.', 403);

  const registry = createRegistry(env.DB, key);
  async function signInResult(response: Response, supabase: ReturnType<typeof createNativeSupabase>, email: string, supabaseOrigin: string) {
    if (!response.ok) return response;
    if (!upstreamCookieHeader(supabase.cookies)) return reject('The account session could not be started. Try signing in again.', 502);
    return writeSession(reply({ ok: true }), { email, origin: supabaseOrigin, cookies: supabase.cookies }, key!);
  }

  try {
    if (feedRequest) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return reject('Method not allowed.', 405);
      const unavailable = () => reject('Calendar subscription not found.', 404);
      const link = await createCalendarSubscriptions(env.DB, key).lookup(pathname);
      if (!link) return unavailable();
      const subscriber = await registry.bySiteUser(link.site_user_id);
      const installation = subscriber?.active ? await registry.installation(subscriber.origin) : null;
      if (!installation?.active) return unavailable();
      const db = createNativeSupabase(await registry.open(installation)).adminClient();
      if (!await calendarWorkspace(db, link.supabase_user_id, link.workspace_id)) return unavailable();
      return calendarFeed(request.method === 'HEAD' ? [] : await calendarEvents(db, link.workspace_id), request.method);
    }

    if (pathname === '/api/native/setup' && request.method === 'GET') {
      const visitor = verifiedVisitor(request);
      if (!visitor) return reply({ verified: false });
      const member = await registry.bySiteUser(visitor.id);
      const owner = member?.email === visitor.email && member.role === 'owner' && member.active;
      const installation = owner ? await registry.installation(member.origin) : null;
      return reply({
        verified: true, email: visitor.email, configured: Boolean(installation?.active),
        ...(installation?.active ? {
          aiConnected: Boolean(signingKey && installation.identity_provider_id && installation.service_account_id),
          federation: signingKey ? { issuer, audience: aiAudience, subject: installation.subject } : null,
        } : {}),
      });
    }

    if (pathname === '/api/native/setup' && request.method === 'POST') {
      const owner = verifiedVisitor(request);
      if (!owner) return reject('Verify your email with ChatGPT before connecting your Supabase project.', 401);
      const form = setupForm.safeParse(await readJson(request));
      if (!form.success) return reject('Enter your name, password and Supabase project details.', 400);
      const { name, password, ...config } = form.data;
      if (!isValidPassword(password)) return reject(PASSWORD_REQUIREMENTS, 400);
      const installed = await registry.installation(config.supabaseUrl);
      const registered = await registry.bySiteUser(owner.id);
      if (installed?.active || registered?.active || (registered && registered.origin !== config.supabaseUrl)) {
        return reject('That email or Supabase project is already registered.', 409);
      }
      if (swappedModernSupabaseKeys(config.supabasePublishableKey, config.supabaseSecretKey)) {
        return reject('The Supabase keys appear to be in the wrong fields. Use the publishable key for the publishable field and the secret key for the secret field.', 400);
      }
      const supabase = createNativeSupabase(config);
      // Proof of project control comes before claiming an address in the shared directory.
      let preflightError: unknown = null;
      try {
        const result = await supabase.adminClient().from('workspaces').select('id').limit(1);
        if (result.error) preflightError = { status: result.status, code: result.error.code };
      } catch {
        preflightError = { status: 0 };
      }
      if (preflightError) {
        const failure = setupPreflightFailure(preflightError);
        return reject(failure.message, failure.status);
      }
      const result = await supabase.initializeOwner(owner.email, name, password);
      if (!result.ok) return result;
      if (!await registry.reserveOwner(config, owner)) return reject('That email or Supabase project is already registered.', 409);
      await registry.activateOwner(config, owner);
      return signInResult(result, supabase, owner.email, config.supabaseUrl);
    }

    if (pathname === '/api/auth' && request.method === 'POST') {
      const parsed = credentials.safeParse(await readJson(request, 8_192));
      if (!parsed.success) return reject('Invalid sign-in details.', 400);
      const { email, password } = parsed.data;
      const member = await registry.member(email);
      const installation = member?.active ? await registry.installation(member.origin) : null;
      if (!installation?.active) return reject('Could not verify your sign-in details.', 401);
      const supabase = createNativeSupabase(await registry.open(installation));
      return signInResult(await supabase.signIn(email, password), supabase, email, installation.origin);
    }

    if (pathname === '/api/auth/set-password' && request.method === 'POST') {
      const visitor = verifiedVisitor(request);
      if (!visitor) return reject('Verify your email with ChatGPT before redeeming the partner invitation.', 401);
      const form = z.object({ tokenHash: z.string().min(1).max(2048), password: passwordSchema }).safeParse(await readJson(request, 8_192));
      if (!form.success) return reject('Enter your invitation code and password.', 400);
      const invite = await unwrapPartnerInviteCode(form.data.tokenHash, key);
      if (!invite || invite.partnerEmail !== visitor.email) return reject('This invitation is invalid, expired or belongs to another email.', 400);
      if (!isValidPassword(form.data.password)) return reject(PASSWORD_REQUIREMENTS, 400);
      const installation = await registry.installation(invite.origin);
      if (!installation?.active) return reject('This invitation no longer belongs to an active space.', 400);
      const existing = await registry.member(visitor.email);
      if (existing?.active) return reject('This invitation was already used. Sign in with your email and password.', 400);
      if (!await registry.reservePartner(invite.origin, visitor)) return reject('This account or partner seat is already connected.', 409);
      const supabase = createNativeSupabase(await registry.open(installation));
      let response = await supabase.redeemPartnerInvite(invite.rawCode, form.data.password, visitor.email);
      // A previous claim can succeed even if central activation failed. This also
      // links an existing member after the owner issues a Sites invitation.
      if (!response.ok) {
        const existingMember = await supabase.signInExistingMember(visitor.email, form.data.password);
        if (!existingMember.ok) return response;
        response = existingMember;
      }
      await registry.activatePartner(invite.origin, visitor);
      return signInResult(response, supabase, visitor.email, invite.origin);
    }

    if (!['/api/workspace', '/api/auth/partner-invite', '/api/auth', '/api/native/ai', calendarSubscriptionPath].includes(pathname)) {
      return reject('Not found.', 404);
    }
    const session = await readSession(request, key);
    const member = session ? await registry.member(session.email) : null;
    const installation = session && member?.active && member.origin === session.origin ? await registry.installation(session.origin) : null;
    if (!session || !member?.active || !installation?.active) {
      return pathname === '/api/auth' && request.method === 'DELETE'
        ? clearSession(reply({ ok: true })) : reject('Sign in to access your workspace.', 401);
    }
    const workspaceRequest = pathname === '/api/workspace' && (request.method === 'GET' || request.method === 'POST');
    const inviteRequest = pathname === '/api/auth/partner-invite' && request.method === 'POST';
    const mapping = signingKey && installation.identity_provider_id && installation.service_account_id
      ? { identityProviderId: installation.identity_provider_id, serviceAccountId: installation.service_account_id } : null;
    if ((workspaceRequest || inviteRequest) && !mapping) {
      return reply({
        error: 'The owner must connect OpenAI before you can use this space.',
        code: 'openai_connection_required',
        canConnectOpenAi: member.role === 'owner',
      }, 428);
    }
    const supabase = createNativeSupabase(await registry.open(installation), session.cookies);

    if (pathname === calendarSubscriptionPath) {
      if (!['GET', 'POST', 'DELETE'].includes(request.method)) return reject('Method not allowed.', 405);
      const db = await supabase.userClient();
      const { data: { user }, error } = await db.auth.getUser();
      if (error || !user || user.email?.toLowerCase() !== session.email) return clearSession(reject('Sign in to manage your calendar subscription.', 401));
      const subscriptions = createCalendarSubscriptions(env.DB, key);
      let url: string | null = null;
      if (request.method === 'DELETE') {
        await subscriptions.revoke(member.site_user_id);
      } else {
        const workspaceId = await calendarWorkspace(db, user.id);
        if (!workspaceId) return reject('Your shared space was not found.', 404);
        url = await subscriptions.url(origin, { site_user_id: member.site_user_id, supabase_user_id: user.id, workspace_id: workspaceId }, request.method === 'POST');
      }
      const response = reply({ url });
      return upstreamCookieHeader(supabase.cookies) === upstreamCookieHeader(session.cookies)
        ? response : writeSession(response, { ...session, cookies: supabase.cookies }, key);
    }

    if (pathname === '/api/auth' && request.method === 'DELETE') {
      await supabase.signOut();
      return clearSession(reply({ ok: true }));
    }
    if (inviteRequest) {
      if (member.role !== 'owner') return reject('Only the owner can invite a partner.', 403);
      const form = z.object({ name: z.string().trim().min(1).max(80), email: emailSchema }).safeParse(await readJson(request));
      if (!form.success || form.data.email === session.email) return reject('Enter your partner’s name and email address.', 400);
      const registered = await registry.member(form.data.email);
      if (registered && (registered.origin !== installation.origin || registered.role !== 'partner' || registered.active)) {
        return reject('That email already belongs to a space.', 409);
      }
      let invitation: { code: string; expiresAt: string };
      if (await supabase.findExistingPartner(form.data.email)) {
        invitation = {
          code: 'pair_' + base64url(crypto.getRandomValues(new Uint8Array(24))),
          expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        };
      } else {
        const response = await supabase.issuePartnerInvite(form.data.name, form.data.email);
        if (!response.ok) return response;
        invitation = await response.json() as { code: string; expiresAt: string };
      }
      const { code, expiresAt } = invitation;
      const wrapped = await wrapPartnerInviteCode(installation.origin, form.data.email, code, expiresAt, key);
      return writeSession(reply({ code: wrapped, expiresAt }), { ...session, cookies: supabase.cookies }, key);
    }

    if (pathname === '/api/native/ai' && request.method === 'POST') {
      const visitor = verifiedVisitor(request);
      if (member.role !== 'owner' || visitor?.id !== member.site_user_id || visitor.email !== session.email) {
        return reject('Sign in as the verified owner to connect OpenAI.', 403);
      }
      const { data: { user }, error } = await (await supabase.userClient()).auth.getUser();
      if (error || user?.email?.toLowerCase() !== session.email) return reject('Sign in again to continue.', 401);
      if (!signingKey) return reject('The Site’s OpenAI identity is awaiting configuration.', 503);
      const parsed = mappingForm.safeParse(await readJson(request));
      if (!parsed.success) return reject('Enter your OpenAI identity provider and service account IDs.', 400);
      let token: string;
      try {
        token = await exchangeOpenAiToken(issuer, installation.subject, signingKey, parsed.data);
      } catch {
        return reject('OpenAI could not validate this mapping. Check the issuer, audience, subject and service account.', 422);
      }
      if (!token) return reject('OpenAI did not issue a service account token.', 422);
      await registry.setAiMapping(installation.origin, parsed.data);
      return reply({ ok: true });
    }

    if (workspaceRequest && mapping && signingKey) {
      let providerToken: Promise<string> | undefined;
      const getApiKey = () => providerToken ??= exchangeOpenAiToken(issuer, installation.subject, signingKey, mapping);
      const ai = createAi({
        hasApiKey: () => true,
        getApiKey,
        fastModel: env.OPENAI_MODEL,
        researchModel: env.OPENAI_RESEARCH_MODEL,
      });
      const research = createResearch({ adminClient: supabase.adminClient, ai });
      const workspace = createWorkspaceApi({
        userClient: supabase.userClient, adminClient: supabase.adminClient, ai, research,
        pollIdeaMemory: (db, workspaceId, ideas) => pollIdeaMemoryOnGet({ workspaceId, ideas,
          store: createIdeaMemoryStore(db), responses: async () => createIdeaMemoryResponses(await getApiKey()) }),
        pushPublicKey: getPushSettings(env)?.publicKey,
      });
      let response: Response;
      if (request.method === 'GET') response = await workspace.GET();
      else {
        const body = await readJson(request, 256 * 1024);
        if (!body) return reject('Invalid request.', 400);
        response = await workspace.POST(new Request(request.url, { method: 'POST', body: JSON.stringify(body) }));
      }
      response.headers.set('Cache-Control', 'no-store');
      if (response.status === 401) return clearSession(response);
      if (response.ok && member.role === 'owner' && !(await registry.partner(installation.origin))?.active) {
        const data = await response.json() as Record<string, unknown>;
        response = reply({ ...data, canInvitePartner: true });
      }
      return upstreamCookieHeader(supabase.cookies) === upstreamCookieHeader(session.cookies)
        ? response : writeSession(response, { ...session, cookies: supabase.cookies }, key);
    }
    return reject('Method not allowed.', 405);
  } catch {
    return reject('The shared space could not complete this request. Please try again.', 503);
  }
}
