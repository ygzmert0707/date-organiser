import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { getInstallationConfig } from './installation-config';

export const configured = () => Boolean(getInstallationConfig());

export async function userClient() {
  const config = getInstallationConfig();
  if (!config) throw new Error('Supabase is not configured.');
  const jar = await cookies();
  return createServerClient(config.supabaseUrl, config.supabasePublishableKey, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll(items) {
        try {
          for (const { name, value, options } of items) jar.set(name, value, options);
        } catch {
          // Server components have read-only access to cookies.
        }
      },
    },
  });
}

export function adminClient() {
  const config = getInstallationConfig();
  if (!config) throw new Error('Supabase is not configured.');
  return createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function statelessAuthClient() {
  const config = getInstallationConfig();
  if (!config) throw new Error('Supabase is not configured.');
  return createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function londonToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
