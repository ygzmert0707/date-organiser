const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];

type PushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64UrlEncode(value: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function bytes(...parts: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function ascii(value: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(value);
}

function allowedEndpoint(value: string): URL | null {
  try {
    const endpoint = new URL(value);
    if (endpoint.protocol !== 'https:' || !PUSH_HOSTS.some((host) => endpoint.hostname === host || endpoint.hostname.endsWith('.' + host))) return null;
    return endpoint;
  } catch {
    return null;
  }
}

async function deriveHkdf(input: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(derived);
}

async function encryptPayload(payload: Uint8Array<ArrayBuffer>, subscription: PushSubscription): Promise<Uint8Array<ArrayBuffer>> {
  const clientPublicKey = base64UrlDecode(subscription.keys.p256dh);
  const authSecret = base64UrlDecode(subscription.keys.auth);
  if (clientPublicKey.length !== 65 || authSecret.length < 16) throw new Error('Invalid push subscription keys.');

  const clientKey = await crypto.subtle.importKey('raw', clientPublicKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const serverKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const serverPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeys.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, serverKeys.privateKey, 256));
  const inputKeyMaterial = await deriveHkdf(
    sharedSecret,
    authSecret,
    bytes(ascii('WebPush: info\0'), clientPublicKey, serverPublicKey),
    32,
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentKey = await deriveHkdf(inputKeyMaterial, salt, ascii('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await deriveHkdf(inputKeyMaterial, salt, ascii('Content-Encoding: nonce\0'), 12);
  const aesKey = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    aesKey,
    bytes(payload, new Uint8Array([2])),
  ));

  const recordSize = new Uint8Array([0, 0, 16, 0]);
  return bytes(salt, recordSize, new Uint8Array([serverPublicKey.length]), serverPublicKey, encrypted);
}

function vapidAudienceKey(publicKey: Uint8Array<ArrayBuffer>, privateKey: Uint8Array<ArrayBuffer>): JsonWebKey {
  if (publicKey.length !== 65 || privateKey.length !== 32) throw new Error('Invalid VAPID key.');
  return {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(publicKey.slice(1, 33)),
    y: base64UrlEncode(publicKey.slice(33, 65)),
    d: base64UrlEncode(privateKey),
    ext: true,
    key_ops: ['sign'],
  };
}

async function vapidAuthorization(endpoint: URL, config: { publicKey: string; privateKey: string; subject: string }): Promise<string> {
  const publicBytes = base64UrlDecode(config.publicKey);
  const privateBytes = base64UrlDecode(config.privateKey);
  const key = await crypto.subtle.importKey('jwk', vapidAudienceKey(publicBytes, privateBytes), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = base64UrlEncode(ascii(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = base64UrlEncode(ascii(JSON.stringify({ aud: endpoint.origin, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: config.subject })));
  const signingInput = header + '.' + claims;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, ascii(signingInput)));
  return 'vapid t=' + signingInput + '.' + base64UrlEncode(signature) + ', k=' + config.publicKey;
}

export async function sendWebPush(subscription: PushSubscription, payload: string, config: { publicKey: string; privateKey: string; subject: string }): Promise<Response> {
  const endpoint = allowedEndpoint(subscription.endpoint);
  if (!endpoint) throw new Error('Unsupported push endpoint.');
  const body = await encryptPayload(ascii(payload), subscription);
  const authorization = await vapidAuthorization(endpoint, config);
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
    },
    body: body.buffer as ArrayBuffer,
  });
}
