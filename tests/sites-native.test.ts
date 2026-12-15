import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { aiAudience, exchangeOpenAiToken, federationMetadata, readSigningKey } from '../sites-hub/native/federation';
import { base64url, decodeBase64url, decodeUtf8, utf8 } from '../sites-hub/native/encoding';
import { fetchWithoutRedirect } from '../sites-hub/native/fetch-without-redirect';
import { createRegistry, type NativeDatabase } from '../sites-hub/native/registry';
import { routeNative } from '../sites-hub/native/routes';
import { runSchedulerTool } from '../sites-hub/native/scheduled';
import { readSession, writeSession } from '../sites-hub/worker/session';
import { calendarSubscriptionPath } from '../sites-hub/native/calendar';

const schema = ['0000_date_organiser.sql', '0001_calendar_subscriptions.sql']
  .map(file => readFileSync('sites-hub/native/drizzle/' + file, 'utf8')).join('\n');
function registryFixture(Database: typeof DatabaseSync) {
  const sql = new Database(':memory:');
  sql.exec(schema);
  const queued = new WeakMap<object, () => unknown>();
  const db: NativeDatabase = {
    prepare(query) {
      const statement = sql.prepare(query);
      let arguments_: SQLInputValue[] = [];
      const execute = () => statement.run(...arguments_);
      const prepared = {
        bind(...values: SQLInputValue[]) { arguments_ = values; return prepared; },
        async first<Row>() { return (statement.get(...arguments_) ?? null) as Row | null; },
        async all<Row>() { return { results: statement.all(...arguments_) as Row[] }; },
        async run() { return execute(); },
      };
      queued.set(prepared, execute);
      return prepared;
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        for (const statement of statements) queued.get(statement)!();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sql, db, registry: createRegistry(db, registrySecret) };
}

const registrySecret = 'test-only-native-registry-secret-for-encryption';
const alpha = { supabaseUrl: 'https://alpha.supabase.co', supabasePublishableKey: 'alpha-public', supabaseSecretKey: 'alpha-secret' };
const beta = { supabaseUrl: 'https://beta.supabase.co', supabasePublishableKey: 'beta-public', supabaseSecretKey: 'beta-secret' };
const ownerA = { id: 'sites-user-a', email: 'a@example.net' };
const ownerB = { id: 'sites-user-b', email: 'b@example.net' };

test('manual check rejects a mismatched Site identity before opening the tenant', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { db, registry } = registryFixture(DatabaseSync);
  await registry.reserveOwner(alpha, ownerA);
  await registry.activateOwner(alpha, ownerA);
  const site = 'https://date-test.chatgpt.site';
  const response = await runSchedulerTool(new Request(`${site}/mcp`, {
    method: 'POST',
    headers: { 'oai-authenticated-user-email': ownerA.email, 'oai-authenticated-user-id': ownerB.id },
    body: JSON.stringify({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name:'refresh_date_suggestions', arguments:{ cursor:'poll-my-memory' } } }),
  }), {
    DB: db, DATE_ORGANISER_OPERATOR_EMAIL: ownerA.email, DATE_ORGANISER_SESSION_KEY: registrySecret,
    DATE_ORGANISER_NATIVE_ORIGIN: site, DATE_ORGANISER_WIF_JWK: JSON.stringify({ kty:'RSA', kid:'fixture', n:'fixture', e:'AQAB', d:'fixture' }),
  });
  const result = (await response.json()).result;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /verified owner/);
});

test('native provider fetch uses the Sites-compatible redirect mode and never follows a redirect', async () => {
  const credential = 'Bearer test-only-token';
  const url = 'https://example.supabase.co/rest/v1/workspaces';
  let requests = 0;
  await assert.rejects(() => fetchWithoutRedirect(url, {
    headers: { Authorization: credential },
  }, async (input, init) => {
    requests += 1;
    assert.equal(input, url);
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('Authorization'), credential);
    return Response.redirect('https://example.org/', 307);
  }), /Unexpected upstream redirect/);
  assert.equal(requests, 1);
  const unchanged = await fetchWithoutRedirect(url, undefined, async () => new Response(null, { status: 304 }));
  assert.equal(unchanged.status, 304);
});

test('native installations bind independent accounts and encrypt each Supabase configuration', async (context) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return context.skip('This registry test uses Node’s bundled SQLite driver.');
  const { sql, registry } = registryFixture(sqlite.DatabaseSync);
  assert.ok(await registry.reserveOwner(alpha, ownerA));
  assert.equal((await registry.member(ownerA.email))?.active, 0);
  assert.equal(await registry.reserveOwner(beta, ownerA), false);
  assert.equal(await registry.installation(beta.supabaseUrl), null);
  assert.equal(await registry.reserveOwner(alpha, ownerB), false);
  assert.ok(await registry.reserveOwner(beta, ownerB));
  await registry.activateOwner(alpha, ownerA);
  await registry.activateOwner(beta, ownerB);
  const first = await registry.installation(alpha.supabaseUrl);
  const second = await registry.installation(beta.supabaseUrl);
  assert.ok(first && second && first.active && second.active);
  assert.notEqual(first.subject, second.subject);
  assert.deepEqual(await registry.open(first), alpha);
  assert.deepEqual(await registry.open(second), beta);
  assert.ok(!JSON.stringify(sql.prepare('SELECT configuration FROM installations').all()).includes('alpha-secret'));
  await assert.rejects(() => registry.open({ ...second, configuration: first.configuration }));
  assert.equal(await registry.reservePartner(beta.supabaseUrl, ownerA), false);
  const partner = { id: 'sites-partner-a', email: 'partner@example.net' };
  assert.ok(await registry.reservePartner(alpha.supabaseUrl, partner));
  assert.equal(await registry.reservePartner(beta.supabaseUrl, partner), false);
  await registry.activatePartner(alpha.supabaseUrl, partner);
  assert.equal((await registry.member(partner.email))?.origin, alpha.supabaseUrl);
  sql.close();
});

test('native sign-in contacts only the configured Supabase project for that email', async context => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return context.skip('This registry test uses Node’s bundled SQLite driver.');
  const { sql, db, registry } = registryFixture(sqlite.DatabaseSync);
  context.after(() => sql.close());
  for (const [installation, owner] of [[alpha, ownerA], [beta, ownerB]] as const) {
    await registry.reserveOwner(installation, owner);
    await registry.activateOwner(installation, owner);
  }
  const issuer = 'https://native-dates.chatgpt.site';
  const env = { DB: db, DATE_ORGANISER_NATIVE_ORIGIN: issuer, DATE_ORGANISER_SESSION_KEY: registrySecret };
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (input: Request | URL | string) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url.origin);
    const owner = url.origin === alpha.supabaseUrl ? ownerA : ownerB;
    const user = { id: owner.id, email: owner.email, aud: 'authenticated', app_metadata: {}, user_metadata: {} };
    if (url.pathname === '/auth/v1/token') {
      const encode = (value: object) => base64url(utf8.encode(JSON.stringify(value)));
      const expiresAt = Math.floor(Date.now() / 1000) + 3600;
      const accessToken = [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: user.id, exp: expiresAt }), 'test'].join('.');
      return Response.json({ user, access_token: accessToken, refresh_token: 'mock-refresh-token', expires_at: expiresAt, expires_in: 3600, token_type: 'bearer' });
    }
    if (url.pathname === '/auth/v1/user') return Response.json(user);
    if (url.pathname === '/rest/v1/members') return Response.json({ user_id: user.id, workspace_id: 'test-workspace' });
    throw new Error('Unexpected provider endpoint: ' + url.pathname);
  });
  async function signIn(email: string) {
    return routeNative(new Request(issuer + '/api/auth', {
      method: 'POST', headers: { Origin: issuer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Example1!' }),
    }), env);
  }
  for (const [installation, owner] of [[alpha, ownerA], [beta, ownerB]] as const) {
    calls.length = 0;
    const response = await signIn(owner.email);
    assert.equal(response?.status, 200, await response?.clone().text());
    assert.ok(calls.length >= 2);
    assert.deepEqual([...new Set(calls)], [installation.supabaseUrl]);
    const cookie = response?.headers.getSetCookie().filter(line => !line.includes('Max-Age=0')).map(line => line.split(';')[0]).join('; ');
    assert.ok(cookie && !cookie.includes('mock-refresh-token'));
    const session = await readSession(new Request(issuer, { headers: { Cookie: cookie } }), registrySecret);
    assert.equal(session?.origin, installation.supabaseUrl);
    assert.equal(session?.email, owner.email);
  }
  calls.length = 0;
  assert.equal((await signIn('unknown@example.net'))?.status, 401);
  assert.equal(calls.length, 0);
});

test('each calendar link follows only its verified couple’s dates and can be revoked independently', async context => {
  const { DatabaseSync } = await import('node:sqlite');
  const { sql, db, registry } = registryFixture(DatabaseSync);
  context.after(() => sql.close());
  const partner = { id: 'sites-partner-a', email: 'partner@example.net' };
  for (const [installation, owner] of [[alpha, ownerA], [beta, ownerB]] as const) {
    await registry.reserveOwner(installation, owner);
    await registry.activateOwner(installation, owner);
  }
  await registry.reservePartner(alpha.supabaseUrl, partner);
  await registry.activatePartner(alpha.supabaseUrl, partner);

  const issuer = 'https://native-dates.chatgpt.site';
  const env = { DB: db, DATE_ORGANISER_NATIVE_ORIGIN: issuer, DATE_ORGANISER_SESSION_KEY: registrySecret };
  const encode = (value: object) => base64url(utf8.encode(JSON.stringify(value)));
  const accounts = [ownerA, ownerB, partner];
  const createdAt = '2026-12-01T00:00:00Z';
  const row = (id: string, title: string, date: string | null, extra?: object) => ({ id, created_at: createdAt,
    data: { id, title, date, notes: 'Confidential notes', createdAt, ...extra } });
  let alphaPlans = [row('plan-12', 'Ice skating', '2026-12-12'), row('plan-16', 'Cinema', '2026-12-16'),
    row('plan-29', 'Weekend away', '2026-12-29', { ideaId: 'trip', done: true }),
    row('plan-paris', 'Europe getaway', '2027-01-17', { ideaId: 'trip', scale: 'large', durationDays: 4 }),
    row('open', 'Open date', null)];
  let partnerIsMember = true;
  let directReads = 0;
  context.mock.method(globalThis, 'fetch', async (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.ok(url.origin === alpha.supabaseUrl || url.origin === beta.supabaseUrl, 'Calendar export must stay within Supabase');
    const belongsToAlpha = url.origin === alpha.supabaseUrl;
    const scope = belongsToAlpha ? 'alpha-space' : 'beta-space';
    if (url.pathname === '/auth/v1/token') {
      const { email } = JSON.parse(String(init?.body));
      const account = accounts.find(item => item.email === email)!;
      const user = { id: account.id, email: account.email, aud: 'authenticated', app_metadata: {}, user_metadata: {} };
      const expiresAt = Math.floor(Date.now() / 1000) + 3600;
      return Response.json({ user, access_token: [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: user.id, exp: expiresAt }), 'test'].join('.'),
        refresh_token: 'fixture-refresh', expires_at: expiresAt, expires_in: 3600, token_type: 'bearer' });
    }
    if (url.pathname === '/auth/v1/user') {
      const jwt = (new Headers(init?.headers).get('Authorization') ?? '').split('.')[1];
      const { sub } = JSON.parse(decodeUtf8.decode(decodeBase64url(jwt)));
      const user = accounts.find(account => account.id === sub)!;
      return Response.json({ id: user.id, email: user.email, aud: 'authenticated', app_metadata: {}, user_metadata: {} });
    }
    if (url.pathname === '/rest/v1/members') {
      const wid = url.searchParams.get('workspace_id');
      if (wid) assert.equal(wid, 'eq.' + scope);
      if (!partnerIsMember && url.searchParams.get('user_id') === 'eq.' + partner.id) return Response.json(null);
      return Response.json({ workspace_id: scope });
    }
    if (url.pathname === '/rest/v1/entries') {
      directReads++;
      assert.equal(url.searchParams.get('workspace_id'), 'eq.' + scope);
      if (url.searchParams.get('kind') === 'eq.idea') return Response.json([{ id: 'trip', data: { durationDays: 3 } }]);
      assert.equal(url.searchParams.get('kind'), 'eq.plan');
      return Response.json(belongsToAlpha ? alphaPlans : [row('other', 'Only in the other couple', '2026-12-13')]);
    }
    throw new Error('Unexpected provider request ' + url.pathname);
  });

  async function signIn(email: string) {
    const signed = await routeNative(new Request(issuer + '/api/auth', { method: 'POST', headers: { Origin: issuer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Example1!' }) }), env);
    assert.equal(signed?.status, 200, await signed?.clone().text());
    return signed!.headers.getSetCookie().filter(item => !item.includes('Max-Age=0')).map(item => item.split(';')[0]).join('; ');
  }
  const cookie = await signIn(ownerA.email);
  const partnerCookie = await signIn(partner.email);
  const otherCookie = await signIn(ownerB.email);
  const manage = (method: string, account?: string, origin = issuer) => routeNative(new Request(issuer + calendarSubscriptionPath, {
    method, headers: { Origin: origin, ...(account ? { Cookie: account } : {}) },
  }), env);
  const feed = (url: string, method = 'GET') => routeNative(new Request(url, { method }), env);
  assert.equal((await manage('POST'))?.status, 401);
  assert.equal((await manage('POST', cookie, 'https://unrelated.example'))?.status, 403);
  assert.deepEqual(await (await manage('GET', cookie))?.json(), { url: null });
  const first = await (await manage('POST', cookie))?.json();
  assert.match(first.url, /\.ics$/);
  assert.deepEqual(await (await manage('POST', cookie))?.json(), first);
  assert.deepEqual(await (await manage('GET', cookie))?.json(), first);
  const partnerLink = await (await manage('POST', partnerCookie))?.json();
  const other = await (await manage('POST', otherCookie))?.json();
  assert.notEqual(first.url, partnerLink.url);
  assert.notEqual(first.url, other.url);
  const feedResponse = await feed(first.url);
  assert.equal(feedResponse?.status, 200);
  assert.match(feedResponse?.headers.get('Content-Type') ?? '', /^text\/calendar/);
  assert.match(feedResponse?.headers.get('Cache-Control') ?? '', /no-store/);
  const ics = (await feedResponse?.text())!;
  for (const date of ['20261212', '20261216', '20261229']) assert.ok(ics.includes('DTSTART;VALUE=DATE:' + date));
  assert.match(ics, /DTSTART;VALUE=DATE:20261229\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270117\r\nDTEND;VALUE=DATE:20270121/);
  assert.doesNotMatch(ics, /Confidential notes|DESCRIPTION:|Only in the other couple|Open date/);
  assert.equal(await (await feed(partnerLink.url))?.text(), ics);
  assert.match((await (await feed(other.url))?.text()) ?? '', /Only in the other couple/);
  const priorReads = directReads;
  assert.equal((await feed(first.url, 'HEAD'))?.status, 200);
  assert.equal(directReads, priorReads);
  assert.equal((await feed(first.url.replace(/\/feed\/./, '/feed/!')))?.status, 404);
  assert.equal(directReads, priorReads);

  alphaPlans = [row('plan-16', 'Cinema', '2026-12-20', { calendarSequence: 1, updatedAt: '2026-12-06T00:01:00Z' })];
  const changed = (await (await feed(first.url))?.text())!;
  assert.match(changed, /SEQUENCE:1\r\nDTSTART;VALUE=DATE:20261220/);
  assert.doesNotMatch(changed, /20261212|20261216|20261229/);
  assert.deepEqual(await (await manage('DELETE', cookie))?.json(), { url: null });
  assert.equal((await feed(first.url))?.status, 404);
  assert.equal((await feed(partnerLink.url))?.status, 200);
  partnerIsMember = false;
  assert.equal((await feed(partnerLink.url))?.status, 404);
  assert.equal((await feed(other.url))?.status, 200);
});

test('native workspace and invitations require an OpenAI connection for both roles', async context => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return context.skip('This registry test uses Node’s bundled SQLite driver.');
  const { sql, db, registry } = registryFixture(sqlite.DatabaseSync);
  context.after(() => sql.close());
  const partner = { id: 'sites-partner-a', email: 'partner@example.net' };
  await registry.reserveOwner(alpha, ownerA);
  await registry.activateOwner(alpha, ownerA);
  await registry.reservePartner(alpha.supabaseUrl, partner);
  await registry.activatePartner(alpha.supabaseUrl, partner);
  const issuer = 'https://native-dates.chatgpt.site';
  const pair = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['sign', 'verify']);
  const signingKey = JSON.stringify({ ...await crypto.subtle.exportKey('jwk', pair.privateKey), kid: 'test' });
  const env = { DB: db, DATE_ORGANISER_NATIVE_ORIGIN: issuer, DATE_ORGANISER_SESSION_KEY: registrySecret, DATE_ORGANISER_WIF_JWK: signingKey };
  let providerCalls = 0;
  context.mock.method(globalThis, 'fetch', async () => {
    providerCalls += 1;
    throw new Error('The connection gate must not contact providers');
  });
  async function cookie(email: string) {
    const response = await writeSession(new Response(), { email, origin: alpha.supabaseUrl, cookies: {} }, registrySecret);
    return response.headers.getSetCookie().filter(line => !line.includes('Max-Age=0')).map(line => line.split(';')[0]).join('; ');
  }
  const ownerCookie = await cookie(ownerA.email);
  const partnerCookie = await cookie(partner.email);
  const requests = [
    ['GET', '/api/workspace'],
    ['POST', '/api/workspace'],
    ['POST', '/api/auth/partner-invite'],
  ] as const;
  async function request(method: string, path: string, sessionCookie?: string, currentEnv = env) {
    return routeNative(new Request(issuer + path, {
      method,
      headers: { Origin: issuer, 'Content-Type': 'application/json', ...(sessionCookie ? { Cookie: sessionCookie } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify({ name: 'Partner', email: 'new@example.net' }) } : {}),
    }), currentEnv);
  }
  for (const [method, path] of requests) {
    for (const [sessionCookie, canConnectOpenAi] of [[ownerCookie, true], [partnerCookie, false]] as const) {
      const response = await request(method, path, sessionCookie);
      assert.equal(response?.status, 428, `${method} ${path}`);
      const body = await response!.json();
      assert.equal(body.code, 'openai_connection_required');
      assert.equal(body.canConnectOpenAi, canConnectOpenAi);
    }
    const anonymous = await request(method, path);
    assert.equal(anonymous?.status, 401);
    const body = await anonymous!.json();
    assert.equal('canConnectOpenAi' in body, false);
    assert.notEqual(body.code, 'openai_connection_required');
  }
  await registry.setAiMapping(alpha.supabaseUrl, { identityProviderId: 'wip_test_alpha', serviceAccountId: 'svc_test_alpha' });
  const missingKey = { ...env, DATE_ORGANISER_WIF_JWK: '' };
  for (const [sessionCookie, canConnectOpenAi] of [[ownerCookie, true], [partnerCookie, false]] as const) {
    const response = await request('GET', '/api/workspace', sessionCookie, missingKey);
    assert.equal(response?.status, 428);
    const body = await response!.json();
    assert.equal(body.code, 'openai_connection_required');
    assert.equal(body.canConnectOpenAi, canConnectOpenAi);
  }
  const allowed = await routeNative(new Request(issuer + '/api/workspace', {
    method: 'POST',
    headers: { Origin: issuer, Cookie: ownerCookie, 'Content-Type': 'application/json' },
    body: '{',
  }), env);
  assert.equal(allowed?.status, 400, 'a configured space reaches normal workspace validation');
  assert.equal(providerCalls, 0);
});

test('setup distinguishes Supabase preflight failures without creating a workspace or exposing provider details', async context => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return context.skip('This registry test uses Node’s bundled SQLite driver.');
  const { sql, db, registry } = registryFixture(sqlite.DatabaseSync);
  context.after(() => sql.close());
  const issuer = 'https://native-dates.chatgpt.site';
  const env = { DB: db, DATE_ORGANISER_NATIVE_ORIGIN: issuer, DATE_ORGANISER_SESSION_KEY: registrySecret };
  const form = {
    name: 'Alex',
    password: 'Example1!',
    supabaseUrl: alpha.supabaseUrl,
    supabasePublishableKey: 'sb_publishable_' + 'x'.repeat(32),
    supabaseSecretKey: 'sb_secret_' + 'x'.repeat(32),
  };
  const sensitiveMessage = 'Sensitive provider error text should stay server-side';
  let upstream: { status: number; code?: string } = { status: 0 };
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls += 1;
    assert.equal(url.origin, alpha.supabaseUrl);
    assert.equal(url.pathname, '/rest/v1/workspaces');
    assert.match(new Headers(init?.headers).get('user-agent') ?? '', /^DateOrganiser-Sites\//i);
    if (!upstream.status) throw new TypeError(sensitiveMessage);
    return Response.json({ code: upstream.code, message: sensitiveMessage }, { status: upstream.status });
  });
  const setup = (data = form) => routeNative(new Request(issuer + '/api/native/setup', {
    method: 'POST',
    headers: {
      Origin: issuer, 'Content-Type': 'application/json',
      'oai-authenticated-user-id': ownerA.id, 'oai-authenticated-user-email': ownerA.email,
    },
    body: JSON.stringify(data),
  }), env);

  for (const [status, code, message] of [
    [401, 'PGRST301', /secret key|accept the key/i],
    [404, 'PGRST205', /setup SQL|schema/i],
    [403, '42501', /permission|access/i],
    [0, '', /reach|connect|unavailable/i],
  ] as const) {
    upstream = { status, code };
    const response = await setup();
    assert.ok(response && !response.ok);
    const { error } = await response.json();
    assert.match(error, message);
    assert.ok(!error.includes(sensitiveMessage));
  }
  assert.ok(calls >= 4);
  const callsBeforeSwappedKeys = calls;
  assert.equal((await setup({ ...form, supabaseSecretKey: form.supabasePublishableKey }))?.status, 400);
  assert.equal(calls, callsBeforeSwappedKeys);
  assert.equal(await registry.member(ownerA.email), null);
  assert.equal(await registry.installation(alpha.supabaseUrl), null);
});

test('token exchange signs only the space subject and exposes a public verification key', async () => {
  const issuer = 'https://dates.chatgpt.site';
  const reason = { identityProviderId: 'wip_test_alpha', serviceAccountId: 'svc_test_alpha' };
  const keyPair = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['sign', 'verify']);
  const key = readSigningKey(JSON.stringify({ ...await crypto.subtle.exportKey('jwk', keyPair.privateKey), kid: 'one' }));
  assert.ok(key);
  const jwks = await federationMetadata('/.well-known/jwks.json', issuer, key)?.json();
  assert.deepEqual(Object.keys(jwks.keys[0]).sort(), ['alg', 'e', 'kid', 'kty', 'n', 'use']);
  const token = await exchangeOpenAiToken(issuer, 'date-organiser:alpha', key, reason, async (input, init) => {
    assert.equal(String(input), 'https://auth.openai.com/oauth/token');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.identity_provider_id, reason.identityProviderId);
    assert.equal(body.service_account_id, reason.serviceAccountId);
    const [header, claims, signature] = body.subject_token.split('.');
    assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', keyPair.publicKey, decodeBase64url(signature), utf8.encode(header + '.' + claims)), true);
    const decoded = JSON.parse(decodeUtf8.decode(decodeBase64url(claims)));
    assert.equal(decoded.iss, issuer);
    assert.equal(decoded.sub, 'date-organiser:alpha');
    assert.equal(decoded.aud, aiAudience);
    assert.equal(decoded.exp - decoded.iat, 120);
    return Response.json({ access_token: 'test-short-lived-token' });
  });
  assert.equal(token, 'test-short-lived-token');
});
