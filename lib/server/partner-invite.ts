import { createHash, randomBytes } from 'node:crypto';

export function createPartnerInviteCode() {
  return `pair_${randomBytes(24).toString('base64url')}`;
}

export function hashPartnerInviteCode(code: string) {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

export function isPartnerInviteCode(code: string) {
  return /^pair_[A-Za-z0-9_-]{32}$/.test(code);
}

export function isSameOriginRequest(request: Request) {
  // Compare against the externally visible origin behind a trusted reverse proxy.
  // The forwarded headers are the host/scheme the browser used; request.url may
  // instead contain the proxy's internal HTTP address.
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  let targetOrigin: string;
  try {
    const requestUrl = new URL(request.url);
    const host = forwardedHost || request.headers.get('host') || requestUrl.host;
    targetOrigin = new URL(`${forwardedProto || requestUrl.protocol.slice(0, -1)}://${host}`).origin;
  } catch {
    return false;
  }

  // Fetch Metadata is set by browsers and rejects cross-site fetches, while the
  // Origin comparison also rejects same-site requests from another subdomain.
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return site === 'same-origin';
  try {
    if (new URL(origin).origin !== targetOrigin) return false;
    return !site || site === 'same-origin';
  } catch {
    return false;
  }
}
