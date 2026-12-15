import {
  clearSession,
  mergeUpstreamCookies,
  readSession,
  upstreamCookieHeader,
  writeSession,
  type HubSession,
} from './session';
import { unwrapPartnerInviteCode, wrapPartnerInviteCode } from './invitations';

export type HubEnvironment = {
  DATE_ORGANISER_SPACES?: string;
  DATE_ORGANISER_SESSION_KEY?: string;
};

type Space = { id?: string; origin: string; emails: [string, string] };
type JsonRecord = Record<string, unknown>;

const MAX_BODY_BYTES = 256 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function json(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(NO_STORE);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  return new Response(JSON.stringify(body), { status, headers });
}

function parseSpaces(raw: string | undefined): Space[] | null {
  if (!raw || raw.length > 32_768) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const ids = new Set<string>();
  const emails = new Set<string>();
  const origins = new Set<string>();
  const spaces: Space[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const candidate = item as Record<string, unknown>;
    if (candidate.id !== undefined && (typeof candidate.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(candidate.id))) return null;
    if (typeof candidate.origin !== 'string' || !Array.isArray(candidate.emails) || candidate.emails.length !== 2) return null;
    let url: URL;
    try { url = new URL(candidate.origin); } catch { return null; }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port
      || url.pathname !== '/' || url.search || url.hash || url.origin !== candidate.origin
      || url.hostname === 'localhost' || url.hostname.endsWith('.localhost')
      || !url.hostname.includes('.') || /\.(?:local|internal|test|example|invalid)$/i.test(url.hostname)
      || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) || url.hostname.includes(':')) return null;
    const normalizedEmails: string[] = [];
    for (const email of candidate.emails) {
      if (typeof email !== 'string' || email.length > 254) return null;
      const normalized = email.trim().toLowerCase();
      if (!EMAIL_RE.test(normalized) || normalizedEmails.includes(normalized) || emails.has(normalized)) return null;
      normalizedEmails.push(normalized);
      emails.add(normalized);
    }
    if ((typeof candidate.id === 'string' && ids.has(candidate.id)) || origins.has(url.origin)) return null;
    if (typeof candidate.id === 'string') ids.add(candidate.id);
    origins.add(url.origin);
    spaces.push({ ...(typeof candidate.id === 'string' ? { id: candidate.id } : {}), origin: url.origin, emails: normalizedEmails as [string, string] });
  }
  return spaces;
}

function validSession(session: HubSession | null, spaces: Space[]): { session: HubSession; space: Space } | null {
  if (!session || typeof session.origin !== 'string' || typeof session.email !== 'string') return null;
  const origin = session.origin;
  const normalizedEmail = session.email.trim().toLowerCase();
  const cookies = session.cookies;
  const space = spaces.find(item => item.origin === origin);
  if (!space || !space.emails.includes(normalizedEmail)) return null;
  return { session: { origin: space.origin, email: normalizedEmail, cookies }, space };
}

export function sameOriginMutation(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return site === 'same-origin';
  if (site && site !== 'same-origin') return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

export async function readJson(request: Request, maxBytes = 16 * 1024): Promise<JsonRecord | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch { return null; }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : null;
  } catch { return null; }
}

function apiError(response: Response): Promise<{ body: unknown; status: number }> {
  const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
  if (status >= 500) return Promise.resolve({ body: { error: 'The shared space is temporarily unavailable. Please try again.' }, status });
  return response.json().then((body: unknown) => {
    if (body && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as JsonRecord).error === 'string') {
      return { body: { error: (body as JsonRecord).error }, status };
    }
    return { body: { error: 'The request could not be completed.' }, status };
  }).catch(() => ({ body: { error: 'The request could not be completed.' }, status }));
}

async function upstream(
  fetcher: typeof fetch,
  space: Space,
  path: '/api/auth' | '/api/auth/set-password' | '/api/auth/partner-invite' | '/api/workspace',
  method: 'POST' | 'DELETE' | 'GET',
  body?: JsonRecord,
  cookies: Record<string, string> = {},
): Promise<Response> {
  const headers = new Headers({ Accept: 'application/json' });
  const cookie = upstreamCookieHeader(cookies);
  if (cookie) headers.set('Cookie', cookie);
  headers.set('Origin', space.origin);
  headers.set('Referer', `${space.origin}/`);
  let serialized: string | undefined;
  if (body) {
    serialized = JSON.stringify(body);
    headers.set('Content-Type', 'application/json');
  }
  try {
    return await fetcher(new URL(path, space.origin), {
      method,
      headers,
      ...(serialized === undefined ? {} : { body: serialized }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(path === '/api/workspace' ? 90_000 : 30_000),
    });
  } catch {
    return json({ error: 'The shared space is temporarily unavailable. Please try again.' }, 502);
  }
}

async function finishUpstream(
  upstreamResponse: Response,
  current: HubSession | null,
  key: string,
): Promise<Response> {
  const mediaType = upstreamResponse.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json' && mediaType !== 'application/problem+json') {
    return json({ error: 'The shared space returned an invalid response.' }, 502);
  }
  if (!upstreamResponse.ok) {
    const failure = await apiError(upstreamResponse);
    return json(failure.body, failure.status);
  }
  let body: unknown;
  try { body = await upstreamResponse.json(); } catch { return json({ error: 'The shared space returned an invalid response.' }, 502); }
  const cookies = mergeUpstreamCookies(current?.cookies ?? {}, upstreamResponse);
  let result = json(body);
  if (current && upstreamCookieHeader(cookies) !== upstreamCookieHeader(current.cookies)) {
    result = await writeSession(result, { ...current, cookies }, key);
  }
  return result;
}

async function authPost(request: Request, spaces: Space[], fetcher: typeof fetch, key: string): Promise<Response> {
  if (!sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
  const body = await readJson(request, 8 * 1024);
  if (!body || typeof body.email !== 'string' || body.email.length > 254
    || typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 256) {
    return json({ error: 'Invalid sign-in details.' }, 400);
  }
  const email = body.email.trim().toLowerCase();
  const space = spaces.find(item => item.emails.includes(email));
  if (!space) return json({ error: 'Could not verify your sign-in details.' }, 401);
  const response = await upstream(fetcher, space, '/api/auth', 'POST', { email, password: body.password });
  if (!response.ok) {
    const failure = await apiError(response);
    return json(failure.body, failure.status);
  }
  const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') return json({ error: 'The shared space returned an invalid response.' }, 502);
  const cookies = mergeUpstreamCookies({}, response);
  if (!upstreamCookieHeader(cookies)) return json({ error: 'The shared space could not start a session.' }, 502);
  const session: HubSession = { origin: space.origin, email, cookies };
  return writeSession(json({ ok: true }), session, key);
}

async function setPassword(request: Request, spaces: Space[], fetcher: typeof fetch, key: string): Promise<Response> {
  if (!sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
  const body = await readJson(request, 8 * 1024);
  if (!body || typeof body.tokenHash !== 'string' || body.tokenHash.length < 1 || body.tokenHash.length > 2048
    || typeof body.password !== 'string' || body.password.length > 256) {
    return json({ error: 'Enter your setup code and password.' }, 400);
  }
  let space: Space | undefined;
  let token: string;
  if (body.tokenHash.startsWith('do1_')) {
    const invitation = await unwrapPartnerInviteCode(body.tokenHash, key);
    if (!invitation) return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    space = spaces.find(item => item.origin === invitation.origin);
    if (!space || space.emails[1] !== invitation.partnerEmail) {
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }
    token = invitation.rawCode;
  } else {
    const separator = body.tokenHash.indexOf('.');
    if (separator < 1 || body.tokenHash.indexOf('.', separator + 1) !== -1) {
      return json({ error: 'Enter a valid shared-space setup code.' }, 400);
    }
    const legacyId = body.tokenHash.slice(0, separator);
    token = body.tokenHash.slice(separator + 1);
    space = spaces.find(item => item.id === legacyId);
  }
  if (!space || !/^pair_[A-Za-z0-9_-]{32}$/.test(token)) return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
  const response = await upstream(fetcher, space, '/api/auth/set-password', 'POST', { tokenHash: token, password: body.password });
  if (!response.ok) {
    const failure = await apiError(response);
    return json(failure.body, failure.status);
  }
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return json({ error: 'The shared space returned an invalid response.' }, 502);
  let payload: unknown;
  try { payload = await response.json(); } catch { return json({ error: 'The shared space returned an invalid response.' }, 502); }
  const email = payload && typeof payload === 'object' ? (payload as JsonRecord).email : null;
  const resultEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (resultEmail !== space.emails[1]) return json({ error: 'The invitation does not belong to this shared space.' }, 403);
  const session: HubSession = { origin: space.origin, email: resultEmail, cookies: mergeUpstreamCookies({}, response) };
  if (!upstreamCookieHeader(session.cookies)) return json({ error: 'Please sign in with the password you just set.' }, 502);
  return writeSession(json({ ok: true }), session, key);
}

export async function routeHub(request: Request, env: HubEnvironment, fetcher: typeof fetch = fetch): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return null;
  const spaces = parseSpaces(env.DATE_ORGANISER_SPACES);
  const key = env.DATE_ORGANISER_SESSION_KEY?.trim();
  if (!spaces || !key || key.length < 32) {
    if (url.pathname === '/api/workspace' && request.method === 'GET') {
      return json({ error: 'Connect a shared space before signing in.', setupRequired: true }, 503);
    }
    return json({ error: 'This site is waiting for its host to connect a shared space.' }, 503);
  }

  if (url.pathname === '/api/shared/setup') {
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
    if (!sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
    const body = await readJson(request, 8 * 1024);
    if (!body || typeof body.email !== 'string' || body.email.length > 254) return json({ error: 'Enter a valid account email.' }, 400);
    const email = body.email.trim().toLowerCase();
    const space = spaces.find(item => item.emails[0] === email);
    if (!space) return json({ error: 'No shared space is registered for that email.' }, 404);
    return json({ setupUrl: `${space.origin}/setup` });
  }

  if (!['/api/auth', '/api/auth/set-password', '/api/auth/partner-invite', '/api/workspace'].includes(url.pathname)) {
    return json({ error: 'Not found.' }, 404);
  }

  if (url.pathname === '/api/auth' && request.method === 'POST') return authPost(request, spaces, fetcher, key);
  if (url.pathname === '/api/auth' && request.method === 'DELETE') {
    if (!sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
    const current = validSession(await readSession(request, key), spaces);
    if (!current) return clearSession(json({ ok: true }));
    const response = await upstream(fetcher, current.space, '/api/auth', 'DELETE', undefined, current.session.cookies);
    if (!response.ok) {
      const failure = await apiError(response);
      return clearSession(json(failure.body, failure.status));
    }
    return clearSession(json({ ok: true }));
  }
  if (url.pathname === '/api/auth/set-password' && request.method === 'POST') return setPassword(request, spaces, fetcher, key);

  if ((url.pathname === '/api/auth' && request.method !== 'POST' && request.method !== 'DELETE')
    || (url.pathname !== '/api/auth'
      && !((url.pathname === '/api/workspace' && (request.method === 'GET' || request.method === 'POST'))
        || (url.pathname !== '/api/workspace' && request.method === 'POST')))) {
    const allow = url.pathname === '/api/auth' ? 'POST, DELETE'
      : url.pathname === '/api/workspace' ? 'GET, POST' : 'POST';
    return json({ error: 'Method not allowed.' }, 405, { Allow: allow });
  }

  const current = validSession(await readSession(request, key), spaces);
  if (!current) return json({ error: 'Sign in to access your workspace.' }, 401);

  if (url.pathname === '/api/auth/partner-invite' && request.method === 'POST') {
    if (!sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
    if (current.session.email !== current.space.emails[0]) return json({ error: 'Only the owner can invite a partner.' }, 403);
    const body = await readJson(request, 8 * 1024);
    if (!body || typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.length > 80
      || typeof body.email !== 'string' || body.email.length > 254
      || body.email.trim().toLowerCase() !== current.space.emails[1]) {
      return json({ error: 'Enter your registered partner’s name and email address.' }, 400);
    }
    const response = await upstream(fetcher, current.space, '/api/auth/partner-invite', 'POST', {
      name: body.name.trim(), email: current.space.emails[1],
    }, current.session.cookies);
    if (!response.ok) {
      const failure = await apiError(response);
      return json(failure.body, failure.status);
    }
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') return json({ error: 'The shared space returned an invalid response.' }, 502);
    let payload: unknown;
    try { payload = await response.json(); } catch { return json({ error: 'The shared space returned an invalid response.' }, 502); }
    if (!payload || typeof payload !== 'object' || typeof (payload as JsonRecord).code !== 'string'
      || !/^pair_[A-Za-z0-9_-]{32}$/.test((payload as JsonRecord).code as string)
      || typeof (payload as JsonRecord).expiresAt !== 'string'
      || !Number.isFinite(Date.parse((payload as JsonRecord).expiresAt as string))
      || Date.parse((payload as JsonRecord).expiresAt as string) <= Date.now()) return json({ error: 'The shared space returned an invalid invitation.' }, 502);
    const code = await wrapPartnerInviteCode(current.space.origin, current.space.emails[1], (payload as JsonRecord).code as string, (payload as JsonRecord).expiresAt as string, key);
    const updated = await writeSession(json({ code, expiresAt: (payload as JsonRecord).expiresAt }), {
      ...current.session,
      cookies: mergeUpstreamCookies(current.session.cookies, response),
    }, key);
    return updated;
  }

  if (url.pathname === '/api/workspace' && (request.method === 'GET' || request.method === 'POST')) {
    if (request.method === 'POST' && !sameOriginMutation(request)) return json({ error: 'This request could not be verified.' }, 403);
    let body: JsonRecord | undefined;
    if (request.method === 'POST') {
      const parsed = await readJson(request, MAX_BODY_BYTES);
      if (!parsed) return json({ error: 'Invalid request.' }, 400);
      body = parsed;
    }
    const response = await upstream(fetcher, current.space, '/api/workspace', request.method, body, current.session.cookies);
    if (response.status === 401) return clearSession(json({ error: 'Sign in to access your workspace.' }, 401));
    return finishUpstream(response, current.session, key);
  }

  const allowed = url.pathname === '/api/auth/set-password' || url.pathname === '/api/auth/partner-invite' || url.pathname === '/api/workspace';
  if (allowed) return json({ error: 'Method not allowed.' }, 405, { Allow: url.pathname === '/api/workspace' ? 'GET, POST' : 'POST' });
  return json({ error: 'Not found.' }, 404);
}
