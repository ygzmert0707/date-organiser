import assert from 'node:assert/strict';
import test from 'node:test';
import { routeHub } from '../sites-hub/worker/routes';

const site = 'https://dates.chatgpt.site';
const alpha = { id: 'alpha', origin: 'https://alpha.date-host.com', emails: ['alex@example.net', 'andi@example.net'] };
const beta = { id: 'beta', origin: 'https://beta.date-host.com', emails: ['bea@example.net', 'ben@example.net'] };
const env = {
  DATE_ORGANISER_SPACES: JSON.stringify([alpha, beta].map(({ origin, emails }) => ({ origin, emails }))),
  DATE_ORGANISER_SESSION_KEY: 'test-secret-for-the-date-organiser-hub',
};
const partnerCode = 'pair_' + 'a'.repeat(32);

function browserRequest(path: string, options: { body?: object; cookie?: string; origin?: string } = {}) {
  const headers = new Headers();
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.body) {
    headers.set('Origin', options.origin ?? site);
    headers.set('Content-Type', 'application/json');
  }
  return new Request(site + path, {
    method: options.body ? 'POST' : 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

function sessionCookie(response: Response) {
  const lines = response.headers.getSetCookie();
  assert.ok(lines.length > 0);
  assert.ok(lines.every(line => /; Secure; HttpOnly; SameSite=Lax$/.test(line)));
  assert.ok(!lines.join('').includes('raw-supabase-cookie'));
  return lines.filter(line => !line.includes('Max-Age=0')).map(line => line.split(';')[0]).join('; ');
}

function backend() {
  const calls: { url: URL; cookie: string | null; body: unknown }[] = [];
  const usedInvites = new Set<string>();
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const space = url.origin === alpha.origin ? alpha : beta;
    const cookie = new Headers(init?.headers).get('Cookie');
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, cookie, body });
    assert.equal(init?.redirect, 'error');
    const headers = new Headers();
    headers.append('Set-Cookie', 'unrelated-cookie=ignored; Path=/');
    if (url.pathname === '/api/auth/set-password') {
      if ((body as { tokenHash: string }).tokenHash !== partnerCode || usedInvites.has(space.origin)) {
        return Response.json({ error: 'Invalid or used invitation' }, { status: 400 });
      }
      usedInvites.add(space.origin);
    }
    if (url.pathname === '/api/auth' || url.pathname === '/api/auth/set-password') {
      headers.append('Set-Cookie', `sb-${space.id}-auth-token=raw-supabase-cookie-${space.id}; Path=/`);
      return Response.json({ ok: true, email: space.emails[1] }, { headers });
    }
    if (url.pathname === '/api/auth/partner-invite') {
      return Response.json({ code: partnerCode, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    }
    return Response.json({ workspace: space.id }, { headers });
  };
  return { calls, fetcher };
}

test('a workspace session is bound to one registered backend', async () => {
  const { calls, fetcher } = backend();
  assert.equal((await routeHub(browserRequest('/api/workspace'), env, fetcher))?.status, 401);
  for (const space of [alpha, beta]) {
    const login = await routeHub(browserRequest('/api/auth', { body: { email: space.emails[0], password: 'Example1!' } }), env, fetcher);
    assert.ok(login?.ok);
    assert.deepEqual(await login.json(), { ok: true });
    const cookie = sessionCookie(login);
    const request = browserRequest('/api/workspace?space=other', { cookie, body: { action: 'setHorizon', date: null } });
    const result = await routeHub(request, env, fetcher);
    assert.deepEqual(await result?.json(), { workspace: space.id });
    assert.equal(calls.at(-1)?.url.href, space.origin + '/api/workspace');
    assert.equal(calls.at(-1)?.cookie, `sb-${space.id}-auth-token=raw-supabase-cookie-${space.id}`);

    const moved = { emails: space.emails, origin: 'https://replacement.date-host.com' };
    const changed = { ...env, DATE_ORGANISER_SPACES: JSON.stringify([moved]) };
    assert.equal((await routeHub(browserRequest('/api/workspace', { cookie }), changed, fetcher))?.status, 401);
  }
  assert.equal(calls.length, 4);
});

test('each opaque partner code forwards only to its own backend and works once', async () => {
  const { calls, fetcher } = backend();
  const redeem = (tokenHash: string) => browserRequest('/api/auth/set-password', { body: { tokenHash, password: 'Example1!' } });
  const issuedCodes = [];
  for (const space of [alpha, beta]) {
    const login = await routeHub(browserRequest('/api/auth', { body: { email: space.emails[0], password: 'Example1!' } }), env, fetcher);
    assert.ok(login?.ok);
    const cookie = sessionCookie(login);
    const invite = (email: string) => browserRequest('/api/auth/partner-invite', { cookie, body: { name: 'Partner', email } });
    const other = space === alpha ? beta : alpha;
    assert.equal((await routeHub(invite(other.emails[1]), env, fetcher))?.status, 400);
    const issued = await routeHub(invite(space.emails[1]), env, fetcher);
    assert.ok(issued?.ok);
    const { code } = await issued.json();
    assert.equal(typeof code, 'string');
    assert.ok(code && !code.startsWith(space.id + '.') && code !== partnerCode);
    issuedCodes.push(code);
    const callsBeforeInvalidCode = calls.length;
    const middle = Math.floor(code.length / 2);
    const tampered = code.slice(0, middle) + (code[middle] === 'a' ? 'b' : 'a') + code.slice(middle + 1);
    assert.equal((await routeHub(redeem(tampered), env, fetcher))?.status, 400);
    assert.equal((await routeHub(redeem(partnerCode), env, fetcher))?.status, 400);
    const reconfigured = { ...env, DATE_ORGANISER_SPACES: JSON.stringify([
      { origin: space.origin, emails: [space.emails[0], 'replacement@example.net'] },
    ]) };
    assert.equal((await routeHub(redeem(code), reconfigured, fetcher))?.status, 400);
    assert.equal(calls.length, callsBeforeInvalidCode);
    const signedUp = await routeHub(redeem(code), env, fetcher);
    assert.ok(signedUp?.ok);
    assert.deepEqual(calls.at(-1)?.body, { tokenHash: partnerCode, password: 'Example1!' });
    assert.equal(calls.at(-1)?.url.origin, space.origin);
    assert.equal((await routeHub(redeem(code), env, fetcher))?.status, 400);
  }
  assert.notEqual(issuedCodes[0], issuedCodes[1]);
});

test('an issued legacy code still requires the registered partner email', async () => {
  const legacyEnv = { ...env, DATE_ORGANISER_SPACES: JSON.stringify([alpha, beta]) };
  const redeem = () => browserRequest('/api/auth/set-password', { body: { tokenHash: 'alpha.' + partnerCode, password: 'Example1!' } });
  assert.equal((await routeHub(redeem(), legacyEnv, async () => Response.json({ email: beta.emails[1] })))?.status, 403);
  const { calls, fetcher } = backend();
  assert.equal((await routeHub(redeem(), legacyEnv, fetcher))?.status, 200);
  assert.equal(calls[0].url.origin, alpha.origin);
});

test('unregistered email, unsafe origins and cross-site mutations are blocked before forwarding', async () => {
  const { calls, fetcher } = backend();
  const signIn = (email: string, origin?: string) => browserRequest('/api/auth', { origin, body: { email, password: 'Example1!' } });
  assert.equal((await routeHub(signIn('unknown@example.net'), env, fetcher))?.status, 401);
  assert.equal((await routeHub(signIn(alpha.emails[0], 'https://other.date-host.com'), env, fetcher))?.status, 403);
  const unsafe = { ...env, DATE_ORGANISER_SPACES: JSON.stringify([{ ...alpha, origin: 'https://127.0.0.1' }]) };
  assert.equal((await routeHub(signIn(alpha.emails[0]), unsafe, fetcher))?.status, 503);
  const duplicate = { ...env, DATE_ORGANISER_SPACES: JSON.stringify([alpha, { ...beta, origin: alpha.origin }]) };
  assert.equal((await routeHub(signIn(alpha.emails[0]), duplicate, fetcher))?.status, 503);
  const findSetup = (email: string, origin?: string) => browserRequest('/api/shared/setup', { body: { email }, origin });
  assert.equal((await routeHub(findSetup('unknown@example.net'), env, fetcher))?.status, 404);
  assert.equal((await routeHub(findSetup(alpha.emails[1]), env, fetcher))?.status, 404);
  assert.equal((await routeHub(findSetup(alpha.emails[0], 'https://other.date-host.com'), env, fetcher))?.status, 403);
  const setup = await routeHub(findSetup('ALEX@EXAMPLE.NET'), env, fetcher);
  assert.deepEqual(await setup?.json(), { setupUrl: alpha.origin + '/setup' });
  assert.equal(calls.length, 0);
});
