export type HubSession = {
  /** Retained only to read existing encrypted sessions. New sessions omit it. */
  spaceId?: string;
  origin: string;
  email: string;
  cookies: Record<string, string>;
};

const COOKIE_BASE = "__Host-date-organiser-session";
const COOKIE_AAD = "date-organiser:hub-session:v1:__Host-date-organiser-session";
const VERSION = 1;
const MAX_AGE_SECONDS = 14 * 24 * 60 * 60;
const CHUNK_SIZE = 3_000;
const MAX_CHUNKS = 12;
const MAX_PAYLOAD_BYTES = 20_000;
const AUTH_COOKIE_NAME = /^sb-[a-z0-9-]+-auth-token(?:\.\d+)?$/;
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

type StoredSession = HubSession & { expiresAt: number };

function validSecret(secret: string): boolean {
  return typeof secret === "string" && secret.length >= 32;
}

async function encryptionKey(secret: string): Promise<CryptoKey> {
  if (!validSecret(secret)) throw new Error("Session secret must contain at least 32 characters");
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    // atob accepts some non-canonical encodings; require a canonical round trip.
    return encodeBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

function allowedAuthCookie(name: string): boolean {
  return AUTH_COOKIE_NAME.test(name);
}

function cleanSession(value: unknown): HubSession | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    (candidate.spaceId !== undefined && (typeof candidate.spaceId !== "string" ||
      candidate.spaceId.length === 0 || candidate.spaceId.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(candidate.spaceId))) ||
    typeof candidate.origin !== "string" ||
    !candidate.origin.startsWith("https://") ||
    candidate.origin.length > 270 ||
    typeof candidate.email !== "string" ||
    candidate.email.length === 0 ||
    candidate.email.length > 320 ||
    /[\u0000-\u001f\u007f]/.test(candidate.email) ||
    !candidate.cookies || typeof candidate.cookies !== "object" || Array.isArray(candidate.cookies)
  ) return null;

  const cookies: Record<string, string> = {};
  for (const [name, cookieValue] of Object.entries(candidate.cookies as Record<string, unknown>)) {
    if (!allowedAuthCookie(name) || typeof cookieValue !== "string" || /[;\r\n\u0000]/.test(cookieValue)) continue;
    cookies[name] = cookieValue;
  }
  return {
    ...(typeof candidate.spaceId === "string" ? { spaceId: candidate.spaceId } : {}),
    origin: candidate.origin,
    email: candidate.email,
    cookies,
  };
}

function readSessionChunks(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  const parts = new Map<number, string>();
  let sawName = false;
  for (const segment of header.split(";")) {
    const separator = segment.indexOf("=");
    if (separator < 0) continue;
    const name = segment.slice(0, separator).trim();
    const value = segment.slice(separator + 1).trim();
    const chunkPrefix = `${COOKIE_BASE}.`;
    if (!name.startsWith(chunkPrefix)) continue;
    const suffix = name.slice(chunkPrefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    sawName = true;
    const index = Number(suffix);
    if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_CHUNKS || parts.has(index) || value.length > CHUNK_SIZE) return null;
    parts.set(index, value);
  }
  if (!sawName || !parts.has(0)) return null;
  const indexes = [...parts.keys()].sort((a, b) => a - b);
  if (indexes.some((index, position) => index !== position)) return null;
  const joined = indexes.map((index) => parts.get(index)!).join("");
  return joined.length > 0 ? joined : null;
}

/** Decrypts and validates the common gateway session cookie. Invalid or expired cookies are ignored. */
export async function readSession(request: Request, secret: string): Promise<HubSession | null> {
  try {
    const serialized = readSessionChunks(request);
    if (!serialized || serialized.length > CHUNK_SIZE * MAX_CHUNKS) return null;
    const bytes = decodeBase64Url(serialized);
    if (!bytes || bytes.length > MAX_PAYLOAD_BYTES) return null;
    const envelope: unknown = JSON.parse(decoder.decode(bytes));
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return null;
    const record = envelope as Record<string, unknown>;
    if (record.v !== VERSION || typeof record.iv !== "string" || typeof record.ciphertext !== "string") return null;
    const iv = decodeBase64Url(record.iv);
    const ciphertext = decodeBase64Url(record.ciphertext);
    if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length < 17 || ciphertext.length > MAX_PAYLOAD_BYTES) return null;
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asArrayBuffer(iv), additionalData: asArrayBuffer(encoder.encode(COOKIE_AAD)), tagLength: 128 },
      await encryptionKey(secret),
      asArrayBuffer(ciphertext),
    );
    const stored: unknown = JSON.parse(decoder.decode(plaintext));
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
    const value = stored as Record<string, unknown>;
    if (typeof value.expiresAt !== "number" || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) return null;
    return cleanSession(value);
  } catch {
    // Malformed, unauthenticated, or undecryptable cookies are treated as signed out.
    return null;
  }
}

function appendSetCookie(response: Response, values: string[]): Response {
  if (values.length === 0) return response;
  try {
    for (const value of values) response.headers.append("Set-Cookie", value);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const value of values) headers.append("Set-Cookie", value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

function sessionCookie(index: number, value: string, maxAge: number): string {
  return `${COOKIE_BASE}.${index}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

/** Encrypts a fresh session and writes bounded, host-only HttpOnly cookie chunks. */
export async function writeSession(response: Response, session: HubSession, secret: string): Promise<Response> {
  const clean = cleanSession(session);
  if (!clean) throw new Error("Invalid hub session");
  const stored: StoredSession = { ...clean, expiresAt: Date.now() + MAX_AGE_SECONDS * 1_000 };
  const plaintext = encoder.encode(JSON.stringify(stored));
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error("Hub session is too large to store safely");

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: asArrayBuffer(iv), additionalData: asArrayBuffer(encoder.encode(COOKIE_AAD)), tagLength: 128 },
    await encryptionKey(secret),
    asArrayBuffer(plaintext),
  ));
  const serialized = encodeBase64Url(encoder.encode(JSON.stringify({
    v: VERSION,
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(ciphertext),
  })));
  const count = Math.ceil(serialized.length / CHUNK_SIZE);
  if (count === 0 || count > MAX_CHUNKS) throw new Error("Encrypted hub session exceeds the cookie size limit");

  const cookies: string[] = [];
  // Expire slots beyond the new length so a shorter replacement cannot leave stale chunks.
  for (let index = count; index < MAX_CHUNKS; index += 1) cookies.push(sessionCookie(index, "", 0));
  for (let index = 0; index < count; index += 1) {
    cookies.push(sessionCookie(index, serialized.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE), MAX_AGE_SECONDS));
  }
  return appendSetCookie(response, cookies);
}

/** Clears every chunk slot used by this cookie format. */
export function clearSession(response: Response): Response {
  const cookies = Array.from({ length: MAX_CHUNKS }, (_, index) => sessionCookie(index, "", 0));
  return appendSetCookie(response, cookies);
}

/** Formats only validated Supabase auth cookies for an upstream Cookie header. */
export function upstreamCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([name, value]) => allowedAuthCookie(name) && typeof value === "string" && !/[;\r\n\u0000]/.test(value))
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function setCookieLines(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[]; getAll?: (name: string) => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  if (typeof headers.getAll === "function") {
    try {
      return headers.getAll("Set-Cookie");
    } catch {
      // Some runtimes expose getAll but reject this restricted header.
    }
  }
  const combined = headers.get("Set-Cookie");
  if (!combined) return [];
  // Commas inside Expires dates are not followed by a cookie-name '=' pair.
  return combined.split(/,(?=\s*[^;,=\s]+\s*=)/g).map((line) => line.trim()).filter(Boolean);
}

function parseSetCookie(line: string): { name: string; value: string; deleted: boolean } | null {
  const first = line.split(";", 1)[0];
  const separator = first.indexOf("=");
  if (separator <= 0) return null;
  const name = first.slice(0, separator).trim();
  const value = first.slice(separator + 1).trim();
  if (!COOKIE_NAME.test(name) || /[\r\n\u0000]/.test(value)) return null;
  const attributes = line.slice(first.length).split(";").map((attribute) => attribute.trim());
  const maxAge = attributes.find((attribute) => /^max-age\s*=/i.test(attribute));
  const expires = attributes.find((attribute) => /^expires\s*=/i.test(attribute));
  const deleted = value === "" || Boolean(maxAge && /^max-age\s*=\s*-?\d+$/i.test(maxAge) && Number(maxAge.split("=")[1]) <= 0) ||
    Boolean(expires && Date.parse(expires.slice(expires.indexOf("=") + 1)) <= Date.now());
  return { name, value, deleted };
}

/** Applies upstream auth-cookie rotations and deletions without accepting unrelated cookies. */
export function mergeUpstreamCookies(cookies: Record<string, string>, response: Response): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(cookies)) {
    if (allowedAuthCookie(name) && typeof value === "string" && !/[;\r\n\u0000]/.test(value)) merged[name] = value;
  }
  for (const line of setCookieLines(response)) {
    const parsed = parseSetCookie(line);
    if (!parsed || !allowedAuthCookie(parsed.name)) continue;
    if (parsed.deleted) delete merged[parsed.name];
    else merged[parsed.name] = parsed.value;
  }
  return merged;
}
