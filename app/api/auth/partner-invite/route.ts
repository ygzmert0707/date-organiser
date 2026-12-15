import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adminClient, configured, userClient } from '@/lib/server/supabase';
import { createPartnerInviteCode, hashPartnerInviteCode, isSameOriginRequest } from '@/lib/server/partner-invite';

const bodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254),
});

const json = (body: { error: string } | { code: string; expiresAt: string }, status: number) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: 'This request could not be verified.' }, 403);
  if (!configured()) return json({ error: 'The server is not configured yet.' }, 503);

  const result = bodySchema.safeParse(await request.json().catch(() => null));
  if (!result.success) return json({ error: 'Enter your partner’s name and a valid email address.' }, 400);

  const supabase = await userClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return json({ error: 'Sign in before inviting your partner.' }, 401);

  const code = createPartnerInviteCode();
  const codeHash = hashPartnerInviteCode(code);
  const { data: expiresAt, error } = await adminClient().rpc('issue_partner_invite', {
    p_owner_id: auth.user.id,
    p_partner_email: result.data.email.toLowerCase(),
    p_partner_name: result.data.name,
    p_code_hash: codeHash,
  });

  if (error?.code === 'PGRST202') return json({ error: 'Partner invites need the latest Date Organiser database migration.' }, 503);
  if (error) return json({ error: 'Could not create the partner invitation. Please try again.' }, 503);
  if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
    return json({ error: 'A partner invitation is not available for this shared space or email address.' }, 409);
  }

  return json({ code, expiresAt: new Date(expiresAt).toISOString() }, 200);
}
