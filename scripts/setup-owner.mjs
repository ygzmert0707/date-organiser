import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';

const usage = 'node --env-file=.env.local scripts/setup-owner.mjs --email owner@example.com --name "Your name" --url https://your-app.example';
const inputSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(80),
  url: z.url(),
});

function origin(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an HTTPS address.`);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new Error(`${label} must use HTTPS, except for local testing.`);
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${label} must be a site origin, without credentials, a path or a query.`);
  }
  return url.origin;
}

async function findAuthUser(admin, email) {
  let page = 1;
  while (page !== null) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw new Error('Could not look up the existing owner account in Supabase.');
    const user = data.users.find(user => user.email?.toLowerCase() === email);
    if (user) return user;
    page = data.nextPage;
  }
  return null;
}

async function getOwner(admin, email) {
  const { data: members, error } = await admin.from('members').select('user_id').limit(2);
  if (error) throw new Error('Could not read Supabase membership. Check your server key and install the database schema.');

  if (members.length) {
    for (const member of members) {
      const { data, error } = await admin.auth.admin.getUserById(member.user_id);
      if (error) throw new Error('Could not check the existing workspace accounts in Supabase.');
      if (data.user?.email?.toLowerCase() === email) return data.user;
    }
    throw new Error('This installation already has a workspace. Use one of its existing account emails.');
  }

  const { data, error: createError } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (!createError && data.user) return data.user;
  if (createError?.code === 'email_exists' || createError?.code === 'user_already_exists') {
    const existing = await findAuthUser(admin, email);
    if (existing) return existing;
  }
  throw new Error('Could not create the owner account. Check the Supabase project settings and try again.');
}

function readSavedInstallation() {
  const directory = process.env.DATE_ORGANISER_CONFIG_DIR?.trim() || '.date-organiser';
  try {
    return JSON.parse(readFileSync(resolve(directory, 'installation.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Could not read the installation settings. Check that the server configuration folder is accessible.');
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    email: { type: 'string' }, name: { type: 'string' }, url: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
    return;
  }
  const input = inputSchema.safeParse(values);
  if (!input.success) throw new Error(`Enter an email, a name and your app address.\n${usage}`);

  const appOrigin = origin(input.data.url, 'The app address');
  const environmentUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const environmentKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const saved = environmentUrl && environmentKey ? null : readSavedInstallation();
  const projectUrl = saved ? saved.supabaseUrl : environmentUrl;
  const key = saved ? saved.supabaseSecretKey : environmentKey;
  if (!projectUrl || !key) throw new Error('Open Setup on your Date Organiser site or configure Supabase in .env.local.');
  const admin = createClient(origin(projectUrl, 'The Supabase address'), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const owner = await getOwner(admin, input.data.email);
  const { data: workspaceId, error } = await admin.rpc('initialize_couple', {
    p_owner_id: owner.id,
    p_owner_name: input.data.name,
  });
  if (error?.code === 'PGRST202') throw new Error('Install the partner pairing migration in Supabase, then run this command again.');
  if (error || !workspaceId) throw new Error('Could not initialise this workspace. Check that this Supabase project belongs to this installation.');

  const { data, error: linkError } = await admin.auth.admin.generateLink({ type: 'recovery', email: input.data.email });
  const token = data?.properties?.hashed_token;
  if (linkError || data?.user?.id !== owner.id || !token) {
    throw new Error('The workspace is ready. Could not create your password setup link. Run this command again.');
  }

  if (!process.env.DATE_ORGANISER_OPENAI_API_KEY && !process.env.OPENAI_API_KEY && !saved?.openAiApiKey) {
    console.warn('Set DATE_ORGANISER_OPENAI_API_KEY on your server to enable AI features.');
  }
  console.log('Open this private, one-time link to set your password:');
  console.log(`${appOrigin}/set-password#token=${encodeURIComponent(token)}`);
  console.log('Then sign in and open Settings → Invite partner.');
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Owner setup failed.');
  process.exitCode = 1;
}
