import { base64url, utf8 } from './encoding';
import { fetchWithoutRedirect } from './fetch-without-redirect';

export const aiAudience = 'https://api.openai.com/v1';
const tokenEndpoint = 'https://auth.openai.com/oauth/token';
type SigningKey = JsonWebKey & { kid: string; kty: 'RSA'; n: string; e: string; d: string };
export type AiMapping = { identityProviderId: string; serviceAccountId: string };

export function readSigningKey(value: string | undefined): SigningKey | null {
  if (!value || value.length > 16_384) return null;
  try {
    const key = JSON.parse(value) as SigningKey;
    return key.kty === 'RSA' && typeof key.kid === 'string' && key.kid.length > 0
      && typeof key.n === 'string' && typeof key.e === 'string' && typeof key.d === 'string' ? key : null;
  } catch {
    return null;
  }
}

export function federationMetadata(path: string, issuer: string, key: SigningKey): Response | null {
  if (path === '/.well-known/openid-configuration') {
    return Response.json({
      issuer, jwks_uri: issuer + '/.well-known/jwks.json', subject_types_supported: ['pairwise'],
      response_types_supported: ['id_token'], id_token_signing_alg_values_supported: ['RS256'],
    }, { headers: { 'Cache-Control': 'public, max-age=300' } });
  }
  if (path === '/.well-known/jwks.json') {
    return Response.json({
      keys: [{ kty: 'RSA', kid: key.kid, n: key.n, e: key.e, alg: 'RS256', use: 'sig' }],
    }, { headers: { 'Cache-Control': 'public, max-age=300' } });
  }
  return null;
}

export async function exchangeOpenAiToken(
  issuer: string, subject: string, key: SigningKey, mapping: AiMapping, fetcher: typeof fetch = fetch,
): Promise<string> {
  const issued = Math.floor(Date.now() / 1_000);
  const claims = { iss: issuer, sub: subject, aud: aiAudience, iat: issued, exp: issued + 120, jti: crypto.randomUUID() };
  const encode = (value: object) => base64url(utf8.encode(JSON.stringify(value)));
  const signed = [encode({ alg: 'RS256', typ: 'JWT', kid: key.kid }), encode(claims)].join('.');
  const cryptoKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, utf8.encode(signed));
  const response = await fetchWithoutRedirect(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token: signed + '.' + base64url(new Uint8Array(signature)),
      identity_provider_id: mapping.identityProviderId,
      service_account_id: mapping.serviceAccountId,
    }),
    signal: AbortSignal.timeout(12_000),
  }, fetcher);
  if (!response.ok) throw new Error('OpenAI rejected this space’s service account connection.');
  const payload = await response.json() as Record<string, unknown>;
  if (typeof payload.access_token !== 'string' || !payload.access_token) throw new Error('OpenAI returned no access token.');
  return payload.access_token;
}
