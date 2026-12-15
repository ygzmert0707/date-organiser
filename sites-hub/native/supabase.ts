import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { isValidPassword, MAX_PASSWORD_LENGTH, PASSWORD_REQUIREMENTS } from '../../lib/password-policy';
import { fetchWithoutRedirect } from './fetch-without-redirect';

export type NativeInstallation = {
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
};

type RpcResult<T> = { data: T; error: { code?: string; status?: number; message?: string } | null };

const encoder = new TextEncoder();
const noStoreHeaders = { 'Cache-Control': 'no-store' };
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const authCookieName = /^sb-[a-z0-9-]+-auth-token(?:\.\d+)?$/;

function json(body: object, status = 200): Response {
  return Response.json(body, { status, headers: noStoreHeaders });
}

function createStatelessClient(config: NativeInstallation): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchWithoutRedirect },
  });
}

function createAdminClient(config: NativeInstallation): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchWithoutRedirect, headers: { 'User-Agent': 'DateOrganiser-Sites/1.0' } },
  });
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validPassword(password: string): boolean {
  return password.length <= MAX_PASSWORD_LENGTH && isValidPassword(password);
}

function retryable(error: RpcResult<unknown>['error']): boolean {
  return !error || error.status === undefined || error.status === 0 || error.status >= 500;
}

/** Retries operations whose RPC contract is idempotent or read-only. */
async function retryIdempotent<T>(operation: () => Promise<RpcResult<T>>): Promise<RpcResult<T>> {
  let first: RpcResult<T>;
  try {
    first = await operation();
  } catch {
    return operation();
  }
  if (!first.error || !retryable(first.error)) return first;
  return operation();
}

async function callRpc<T>(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<RpcResult<T>> {
  return await client.rpc(name, args) as unknown as RpcResult<T>;
}

function inviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `pair_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`;
}

async function hashInviteCode(code: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(code)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isInviteCode(code: string): boolean {
  return /^pair_[A-Za-z0-9_-]{32}$/.test(code);
}

function migrationMissing(error: RpcResult<unknown>['error']): boolean {
  return error?.code === 'PGRST202';
}

async function findAuthUser(admin: SupabaseClient, email: string): Promise<User | null> {
  for (let page = 1; page <= 1_000; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw new Error('Could not look up the existing owner account.');
    const found = data.users.find((user) => normalizeEmail(user.email ?? '') === email);
    if (found) return found;
    if (!data.nextPage) return null;
  }
  throw new Error('Could not complete the owner account lookup.');
}

function isDuplicateEmail(error: { code?: string } | null): boolean {
  return error?.code === 'email_exists' || error?.code === 'user_already_exists';
}

export function createNativeSupabase(
  config: NativeInstallation,
  initialCookies: Record<string, string> = {},
): {
  userClient: () => Promise<SupabaseClient>;
  adminClient: () => SupabaseClient;
  cookies: Record<string, string>;
  signIn(email: string, password: string): Promise<Response>;
  signInExistingMember(email: string, password: string): Promise<Response>;
  signOut(): Promise<Response>;
  issuePartnerInvite(name: string, email: string): Promise<Response>;
  findExistingPartner(email: string): Promise<boolean>;
  redeemPartnerInvite(rawCode: string, password: string, expectedEmail: string): Promise<Response>;
  initializeOwner(email: string, name: string, password: string): Promise<Response>;
} {
  const cookies: Record<string, string> = {};
  for (const [name, value] of Object.entries(initialCookies)) {
    if (authCookieName.test(name) && typeof value === 'string' && !/[;\r\n\u0000]/.test(value)) cookies[name] = value;
  }

  const userClient = async (): Promise<SupabaseClient> => createServerClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    {
      cookies: {
        getAll: () => Object.entries(cookies).map(([name, value]) => ({ name, value })),
        setAll(items) {
          for (const { name, value, options } of items) {
            if (!authCookieName.test(name)) continue;
            if ((options as { maxAge?: number } | undefined)?.maxAge === 0 || value === '') delete cookies[name];
            else if (!/[;\r\n\u0000]/.test(value)) cookies[name] = value;
          }
        },
      },
      auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetchWithoutRedirect },
    },
  );

  const adminClient = (): SupabaseClient => createAdminClient(config);

  const signIn = async (email: string, password: string): Promise<Response> => {
    const normalized = normalizeEmail(email);
    if (!validEmail(normalized) || normalized.length > 254 || password.length < 1 || password.length > 256) {
      return json({ error: 'Invalid sign-in details.' }, 400);
    }
    const supabase = await userClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email: normalized, password });
    if (error || !data.user || normalizeEmail(data.user.email ?? '') !== normalized) {
      try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* Best effort cleanup. */ }
      return json({ error: 'Could not verify your sign-in details.' }, 401);
    }
    const { data: membership, error: membershipError } = await adminClient()
      .from('members').select('user_id').eq('user_id', data.user.id).maybeSingle();
    if (membershipError || !membership) {
      try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* Do not retain an unlinked account session. */ }
      return json({ error: 'Could not verify your sign-in details.' }, 401);
    }
    return json({ ok: true });
  };

  // Explicit entry point for recovery after provider membership already exists
  // (for example, the provider claim committed before a central registry update).
  const signInExistingMember = signIn;

  const signOut = async (): Promise<Response> => {
    const supabase = await userClient();
    await supabase.auth.signOut();
    return json({ ok: true });
  };

  const issuePartnerInvite = async (name: string, email: string): Promise<Response> => {
    const normalizedName = name.trim();
    const normalizedEmail = normalizeEmail(email);
    if (normalizedName.length < 1 || normalizedName.length > 80 || !validEmail(normalizedEmail) || normalizedEmail.length > 254) {
      return json({ error: 'Enter your partner’s name and a valid email address.' }, 400);
    }

    const supabase = await userClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return json({ error: 'Sign in before inviting your partner.' }, 401);

    const code = inviteCode();
    const codeHash = await hashInviteCode(code);
    const rpcArgs = {
      p_owner_id: auth.user.id,
      p_partner_email: normalizedEmail,
      p_partner_name: normalizedName,
      p_code_hash: codeHash,
    };
    let result: RpcResult<string | null>;
    try {
      result = await retryIdempotent(() => callRpc<string | null>(adminClient(), 'issue_partner_invite', rpcArgs));
    } catch {
      return json({ error: 'Could not create the partner invitation. Please try again.' }, 503);
    }
    if (migrationMissing(result.error)) return json({ error: 'Partner invites need the latest Date Organiser database migration.' }, 503);
    if (result.error) return json({ error: 'Could not create the partner invitation. Please try again.' }, 503);
    if (typeof result.data !== 'string' || !Number.isFinite(Date.parse(result.data))) {
      return json({ error: 'A partner invitation is not available for this shared space or email address.' }, 409);
    }
    return json({ code, expiresAt: new Date(result.data).toISOString() });
  };

  const findExistingPartner = async (email: string): Promise<boolean> => {
    const normalizedEmail = normalizeEmail(email);
    if (!validEmail(normalizedEmail) || normalizedEmail.length > 254) return false;

    const supabase = await userClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return false;

    const admin = adminClient();
    const { data: callerMembership, error: callerMembershipError } = await admin
      .from('members').select('workspace_id').eq('user_id', auth.user.id).maybeSingle();
    if (callerMembershipError || !callerMembership?.workspace_id) return false;

    let target: User | null;
    try {
      target = await findAuthUser(admin, normalizedEmail);
    } catch {
      return false;
    }
    if (!target || target.id === auth.user.id) return false;

    const { data: targetMembership, error: targetMembershipError } = await admin
      .from('members').select('workspace_id').eq('user_id', target.id).maybeSingle();
    return !targetMembershipError && targetMembership?.workspace_id === callerMembership.workspace_id;
  };

  const redeemPartnerInvite = async (rawCode: string, password: string, expectedEmail: string): Promise<Response> => {
    const email = normalizeEmail(expectedEmail);
    if (!isInviteCode(rawCode)) return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    if (!validEmail(email) || email.length > 254) return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    if (password.length > MAX_PASSWORD_LENGTH) return json({ error: `Use no more than ${MAX_PASSWORD_LENGTH} characters.` }, 400);
    if (!validPassword(password)) return json({ error: PASSWORD_REQUIREMENTS }, 400);

    const admin = adminClient();
    const codeHash = await hashInviteCode(rawCode);
    let lookup: RpcResult<string | null>;
    try {
      lookup = await retryIdempotent(() => callRpc<string | null>(admin, 'lookup_partner_invite', { p_code_hash: codeHash }));
    } catch {
      return json({ error: 'Partner invitations are temporarily unavailable. Please try again.' }, 503);
    }
    if (lookup.error) return json({ error: 'Partner invitations are temporarily unavailable. Please try again.' }, 503);
    if (typeof lookup.data !== 'string' || !lookup.data) {
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }
    const invitedEmail = normalizeEmail(lookup.data);
    // The expected identity is supplied by the host. Check it before account work or invite claim.
    if (invitedEmail !== email) return json({ error: 'This invitation does not belong to this email address.' }, 403);

    const stateless = createStatelessClient(config);
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: invitedEmail,
      password,
      email_confirm: true,
    });

    let userId: string;
    let accessToken: string;
    let refreshToken: string;
    if (!createError && created.user) {
      userId = created.user.id;
      const { data: verified, error: signInError } = await stateless.auth.signInWithPassword({ email: invitedEmail, password });
      if (signInError || !verified.user || !verified.session || verified.user.id !== userId
        || normalizeEmail(verified.user.email ?? '') !== invitedEmail) {
        return json({ error: 'Your account was created, but sign-in could not be verified. Retry with the same password or contact the person who invited you.' }, 503);
      }
      accessToken = verified.session.access_token;
      refreshToken = verified.session.refresh_token;
    } else {
      if (!isDuplicateEmail(createError)) return json({ error: 'Could not create your account. Please try again.' }, 503);
      const { data: verified, error: signInError } = await stateless.auth.signInWithPassword({ email: invitedEmail, password });
      if (signInError || !verified.user || !verified.session || normalizeEmail(verified.user.email ?? '') !== invitedEmail) {
        return json({ error: 'This email already has an account. Sign in with that account’s current password to accept the invitation.' }, 409);
      }
      userId = verified.user.id;
      accessToken = verified.session.access_token;
      refreshToken = verified.session.refresh_token;
    }

    const { data: existingMembership, error: existingMembershipError } = await admin
      .from('members').select('user_id').eq('user_id', userId).maybeSingle();
    if (existingMembershipError) return json({ error: 'Could not verify the shared space membership. Please retry.' }, 503);
    if (existingMembership) return json({ error: 'This account is already linked to a shared space.' }, 409);

    // claim_partner_invite consumes the invite, so resolve an ambiguous result before retrying.
    // We confirmed the user had no membership immediately before the first claim.
    const hasMembership = async (): Promise<boolean | null> => {
      const { data, error } = await admin.from('members').select('user_id').eq('user_id', userId).maybeSingle();
      if (error) return null;
      return Boolean(data);
    };
    let claimed: RpcResult<boolean> | null = null;
    let claimAmbiguous = false;
    try {
      claimed = await callRpc<boolean>(admin, 'claim_partner_invite', { p_code_hash: codeHash, p_user_id: userId });
    } catch {
      // A network error may happen after Postgres committed. Membership proves the claim completed.
      claimAmbiguous = true;
    }
    if (claimed && migrationMissing(claimed.error)) return json({ error: 'Partner invites need the latest Date Organiser database migration.' }, 503);

    let claimSucceeded = claimed?.error === null && claimed.data === true;
    if (!claimSucceeded && (claimed?.error || claimed?.data !== true)) {
      let alreadyJoined = await hasMembership();
      if (alreadyJoined === null) return json({ error: 'Could not verify the shared space membership. Please retry.' }, 503);
      if (alreadyJoined) claimSucceeded = true;
    }
    if (!claimSucceeded && (claimed?.error || claimAmbiguous)) {
      // Retry only while the same invite remains pending; claim itself remains a one-time RPC.
      let stillPending: RpcResult<string | null>;
      try {
        stillPending = await retryIdempotent(() => callRpc<string | null>(admin, 'lookup_partner_invite', { p_code_hash: codeHash }));
      } catch {
        return json({ error: 'Could not complete the invitation right now. Your account is safe; please retry.' }, 503);
      }
      if (stillPending.error) return json({ error: 'Could not complete the invitation right now. Your account is safe; please retry.' }, 503);
      if (typeof stillPending.data === 'string' && normalizeEmail(stillPending.data) === invitedEmail) {
        try {
          claimed = await callRpc<boolean>(admin, 'claim_partner_invite', { p_code_hash: codeHash, p_user_id: userId });
        } catch {
          claimed = null;
          claimAmbiguous = true;
        }
        if (claimed) claimAmbiguous = false;
        claimSucceeded = claimed?.error === null && claimed.data === true;
        if (!claimSucceeded) {
          const joinedAfterRetry = await hasMembership();
          if (joinedAfterRetry === null) return json({ error: 'Could not verify the shared space membership. Please retry.' }, 503);
          if (joinedAfterRetry) claimSucceeded = true;
        }
      }
    }
    if (!claimSucceeded) {
      if (claimed?.error || claimAmbiguous) return json({ error: 'Could not complete the invitation right now. Your account is safe; please retry.' }, 503);
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }

    const sessionClient = await userClient();
    const { data: stored, error: sessionError } = await sessionClient.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (sessionError || !stored.session) {
      try { await sessionClient.auth.signOut({ scope: 'local' }); } catch { /* Best effort cleanup after claim. */ }
      return json({ error: 'Your invitation was accepted, but this browser could not sign you in. Go to Sign in and use the email and password you just set.' }, 503);
    }
    return json({ ok: true, email: invitedEmail });
  };

  const initializeOwner = async (email: string, name: string, password: string): Promise<Response> => {
    const normalizedEmail = normalizeEmail(email);
    const normalizedName = name.trim();
    if (!validEmail(normalizedEmail) || normalizedEmail.length > 254 || normalizedName.length < 1 || normalizedName.length > 80) {
      return json({ error: 'Enter all setup details in the required format.' }, 400);
    }
    if (password.length > MAX_PASSWORD_LENGTH) return json({ error: `Use no more than ${MAX_PASSWORD_LENGTH} characters.` }, 400);
    if (!validPassword(password)) return json({ error: PASSWORD_REQUIREMENTS }, 400);

    const admin = adminClient();
    const { data: members, error: membersError } = await admin.from('members').select('workspace_id,user_id').limit(3);
    if (membersError) return json({ error: 'The Date Organiser database schema is not installed or the secret key cannot read it.' }, 503);
    if (members.length > 2) return json({ error: 'This Supabase project has an invalid workspace membership.' }, 409);

    let owner: User | null = null;
    if (members.length > 0) {
      const workspaceId = members[0].workspace_id;
      const memberIds = new Set<string>();
      for (const member of members) {
        if (typeof workspaceId !== 'string' || !workspaceId || typeof member.workspace_id !== 'string'
          || member.workspace_id !== workspaceId || typeof member.user_id !== 'string'
          || !member.user_id || memberIds.has(member.user_id)) {
          return json({ error: 'This Supabase project has an invalid workspace membership.' }, 409);
        }
        memberIds.add(member.user_id);
      }
      const memberUsers: User[] = [];
      for (const member of members) {
        const { data, error } = await admin.auth.admin.getUserById(member.user_id);
        if (error || !data.user || !validEmail(normalizeEmail(data.user.email ?? ''))) {
          return json({ error: 'Could not check the existing workspace members.' }, 503);
        }
        memberUsers.push(data.user);
      }
      const matchingOwners = memberUsers.filter((user) => normalizeEmail(user.email ?? '') === normalizedEmail);
      if (matchingOwners.length !== 1) {
        return json({ error: 'This Supabase project already has a different workspace owner.' }, 409);
      }
      owner = matchingOwners[0];
    } else {
      try {
        owner = await findAuthUser(admin, normalizedEmail);
      } catch {
        return json({ error: 'Could not look up the existing owner account.' }, 503);
      }
      if (!owner) {
        const { data, error } = await admin.auth.admin.createUser({
          email: normalizedEmail,
          password,
          email_confirm: true,
        });
        if (!error && data.user) owner = data.user;
        else if (isDuplicateEmail(error)) {
          try { owner = await findAuthUser(admin, normalizedEmail); } catch {
            return json({ error: 'Could not look up the existing owner account.' }, 503);
          }
        } else {
          return json({ error: 'Could not create the owner account. Check the Supabase Auth settings.' }, 503);
        }
      }
    }
    if (!owner) return json({ error: 'Could not prepare the owner account.' }, 503);

    // Existing accounts are never reset: this verifies the submitted current password.
    const stateless = createStatelessClient(config);
    const { data: verified, error: signInError } = await stateless.auth.signInWithPassword({ email: normalizedEmail, password });
    if (signInError || !verified.user || !verified.session || verified.user.id !== owner.id
      || normalizeEmail(verified.user.email ?? '') !== normalizedEmail) {
      return json({ error: 'This email already has an account. Use its current password; setup will not reset it.' }, 409);
    }

    const initialized = await retryIdempotent(() => callRpc<string | null>(admin, 'initialize_couple', {
      p_owner_id: owner!.id,
      p_owner_name: normalizedName,
    })).catch(() => null);
    if (!initialized) return json({ error: 'Could not initialise the owner workspace. Check that the installed schema is current.' }, 503);
    if (migrationMissing(initialized.error)) return json({ error: 'The Date Organiser setup migration is missing from this project.' }, 503);
    if (initialized.error || typeof initialized.data !== 'string' || !initialized.data) {
      if (/already has a workspace/i.test(initialized.error?.message ?? '')) {
        return json({ error: 'This Supabase project already has another workspace member.' }, 409);
      }
      return json({ error: 'Could not initialise the owner workspace. Check that the installed schema is current.' }, 503);
    }

    const sessionClient = await userClient();
    const { data: stored, error: sessionError } = await sessionClient.auth.setSession({
      access_token: verified.session.access_token,
      refresh_token: verified.session.refresh_token,
    });
    if (sessionError || !stored.session) {
      try { await sessionClient.auth.signOut({ scope: 'local' }); } catch { /* Best effort cleanup. */ }
      return json({ error: 'The workspace is ready, but this browser could not sign in. Use the email and password you just verified.' }, 503);
    }
    return json({ ok: true, email: normalizedEmail });
  };

  return { userClient, adminClient, cookies, signIn, signInExistingMember, signOut, issuePartnerInvite, findExistingPartner, redeemPartnerInvite, initializeOwner };
}
