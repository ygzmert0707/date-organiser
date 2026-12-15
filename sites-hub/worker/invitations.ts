const PURPOSE = 'date-organiser:partner-invite-wrap:v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

type WrappedInvite = { origin: string; partnerEmail: string; rawCode: string; expiresAt: string };

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return encodeBase64Url(bytes) === value ? bytes : null;
  } catch { return null; }
}

async function keyFor(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('Invite secret must contain at least 32 characters');
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${PURPOSE}\0${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function wrapPartnerInviteCode(
  origin: string,
  partnerEmail: string,
  rawCode: string,
  expiresAt: string,
  secret: string,
): Promise<string> {
  if (!/^pair_[A-Za-z0-9_-]{32}$/.test(rawCode) || !Number.isFinite(Date.parse(expiresAt))
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partnerEmail)) {
    throw new Error('Invalid upstream partner invitation');
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify({ v: 1, origin, partnerEmail, rawCode, expiresAt }));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(PURPOSE), tagLength: 128 },
    await keyFor(secret),
    plaintext,
  );
  return `do1_${encodeBase64Url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]))}`;
}

export async function unwrapPartnerInviteCode(token: string, secret: string): Promise<WrappedInvite | null> {
  if (!token.startsWith('do1_') || token.length > 2048) return null;
  const packed = decodeBase64Url(token.slice(4));
  if (!packed || packed.length < 29 || packed.length > 1536) return null;
  try {
    const iv = packed.slice(0, 12);
    const ciphertext = packed.slice(12);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(PURPOSE), tagLength: 128 },
      await keyFor(secret),
      ciphertext,
    );
    const value: unknown = JSON.parse(decoder.decode(plaintext));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    if (candidate.v !== 1 || typeof candidate.origin !== 'string'
      || typeof candidate.partnerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate.partnerEmail)
      || typeof candidate.rawCode !== 'string' || !/^pair_[A-Za-z0-9_-]{32}$/.test(candidate.rawCode)
      || typeof candidate.expiresAt !== 'string' || !Number.isFinite(Date.parse(candidate.expiresAt))
      || Date.parse(candidate.expiresAt) <= Date.now()) return null;
    return { origin: candidate.origin, partnerEmail: candidate.partnerEmail, rawCode: candidate.rawCode, expiresAt: candidate.expiresAt };
  } catch { return null; }
}
