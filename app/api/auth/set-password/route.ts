import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adminClient, configured, statelessAuthClient, userClient } from '@/lib/server/supabase';
import { isValidPassword, MAX_PASSWORD_LENGTH, PASSWORD_REQUIREMENTS } from '@/lib/password-policy';
import { hashPartnerInviteCode, isPartnerInviteCode, isSameOriginRequest } from '@/lib/server/partner-invite';

const bodySchema = z.object({
  tokenHash: z.string().trim().min(1).max(2048),
  password: z.string(),
});
const json = (body: { error: string } | { ok: true; email?: string }, status: number) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: 'This request could not be verified.' }, 403);

  const result = bodySchema.safeParse(await request.json().catch(() => null));
  if (!result.success) return json({ error: 'Enter your setup code and password.' }, 400);

  const body = result.data;
  if (body.password.length > MAX_PASSWORD_LENGTH) {
    return json({ error: `Use no more than ${MAX_PASSWORD_LENGTH} characters.` }, 400);
  }
  if (!isValidPassword(body.password)) return json({ error: PASSWORD_REQUIREMENTS }, 400);

  if (!configured()) return json({ error: 'The server is not configured yet.' }, 503);

  if (body.tokenHash.startsWith('pair_')) {
    if (!isPartnerInviteCode(body.tokenHash)) {
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }

    const codeHash = hashPartnerInviteCode(body.tokenHash);
    const admin = adminClient();
    const { data: invitedEmail, error: lookupError } = await admin.rpc('lookup_partner_invite', {
      p_code_hash: codeHash,
    });
    if (lookupError) return json({ error: 'Partner invitations are temporarily unavailable. Please try again.' }, 503);
    if (typeof invitedEmail !== 'string' || !invitedEmail) {
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }

    const email = invitedEmail.trim().toLowerCase();
    const stateless = statelessAuthClient();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: body.password,
      email_confirm: true,
    });

    let userId: string;
    let verifiedSession: { access_token: string; refresh_token: string } | null = null;
    if (!createError && created.user) {
      userId = created.user.id;
    } else {
      const duplicateEmail = createError?.code === 'email_exists' || createError?.code === 'user_already_exists';
      if (!duplicateEmail) {
        return json({ error: 'Could not create your account. Please try again.' }, 503);
      }

      // Do not reset an existing account. The invitee must prove their current password.
      const { data: signedIn, error: signInError } = await stateless.auth.signInWithPassword({ email, password: body.password });
      if (signInError || !signedIn.user || !signedIn.session
        || signedIn.user.email?.trim().toLowerCase() !== email) {
        return json({ error: 'This email already has an account. Sign in with that account’s current password to accept the invitation.' }, 409);
      }
      userId = signedIn.user.id;
      verifiedSession = signedIn.session;
    }

    // Obtain a stateless provider session before consuming the invite. If auth is temporarily
    // unavailable here, the code remains redeemable and the account can retry without a reset.
    if (!verifiedSession) {
      const { data: authenticated, error: authError } = await stateless.auth.signInWithPassword({ email, password: body.password });
      if (authError || !authenticated.user || !authenticated.session || authenticated.user.id !== userId
        || authenticated.user.email?.trim().toLowerCase() !== email) {
        return json({ error: 'Your account was created, but sign-in could not be verified. Retry with the same password or contact the person who invited you.' }, 503);
      }
      verifiedSession = authenticated.session;
    }

    const { data: claimed, error: claimError } = await admin.rpc('claim_partner_invite', {
      p_code_hash: codeHash,
      p_user_id: userId,
    });
    if (claimError) return json({ error: 'Could not complete the invitation right now. Your account is safe; please retry.' }, 503);
    if (claimed !== true) {
      return json({ error: 'This partner invitation is invalid, expired or has already been used.' }, 400);
    }

    const sessionClient = await userClient();
    const { data: storedSession, error: sessionError } = await sessionClient.auth.setSession({
      access_token: verifiedSession.access_token,
      refresh_token: verifiedSession.refresh_token,
    });
    if (sessionError || !storedSession.session) {
      try { await sessionClient.auth.signOut({ scope: 'local' }); } catch { /* Best effort: do not keep a partial session. */ }
      return json({ error: 'Your invitation was accepted, but this browser could not sign you in. Go to Sign in and use the email and password you just set.' }, 503);
    }

    return json({ ok: true, email }, 200);
  }

  const supabase = await userClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: body.tokenHash, type: 'recovery' });
  if (error || !data.user) {
    return json({ error: 'This setup code is invalid, has expired or has already been used. Ask the person managing your account for a new one.' }, 400);
  }

  const discardSession = async () => {
    try { await supabase.auth.signOut(); } catch { /* Best effort: do not retain a partial activation session. */ }
  };

  const { data: membership, error: membershipError } = await supabase
    .from('members')
    .select('user_id')
    .eq('user_id', data.user.id)
    .maybeSingle();
  if (membershipError || !membership) {
    await discardSession();
    return json({ error: 'This account is not set up for the shared space. Ask the person managing your account for help.' }, 403);
  }

  const { error: updateError } = await supabase.auth.updateUser({ password: body.password });
  if (updateError) {
    await discardSession();
    return json({ error: 'Could not set your password. Ask the person managing your account for a new setup link.' }, 400);
  }

  return json({ ok: true }, 200);
}
