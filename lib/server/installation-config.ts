import { randomUUID } from 'node:crypto';
import { link, mkdir, open, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export type InstallationConfig = {
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  openAiApiKey?: string;
};

export type InstallationSetupErrorCode =
  | 'INSTALLATION_SETUP_BUSY'
  | 'INSTALLATION_ALREADY_CONFIGURED'
  | 'INSTALLATION_CONFIG_INVALID';

export class InstallationSetupError extends Error {
  constructor(public readonly code: InstallationSetupErrorCode) {
    const message = code === 'INSTALLATION_SETUP_BUSY'
      ? 'Installation setup is already in progress.'
      : code === 'INSTALLATION_ALREADY_CONFIGURED'
        ? 'Installation is already configured.'
        : 'The saved installation settings are invalid.';
    super(message);
    this.name = 'InstallationSetupError';
  }
}

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value?.trim() || undefined;
};

function configDirectory(): string {
  return path.resolve(/*turbopackIgnore: true*/ env('DATE_ORGANISER_CONFIG_DIR') || path.join(process.cwd(), '.date-organiser'));
}

function configPath(): string {
  return path.join(configDirectory(), 'installation.json');
}

function readSavedConfig(): InstallationConfig | null {
  let serialized: string;
  try {
    serialized = readFileSync(configPath(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new InstallationSetupError('INSTALLATION_CONFIG_INVALID');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InstallationSetupError('INSTALLATION_CONFIG_INVALID');
  }
  const candidate = parsed as Record<string, unknown>;
  const required = ['supabaseUrl', 'supabasePublishableKey', 'supabaseSecretKey'];
  if (required.some((key) => typeof candidate[key] !== 'string' || !candidate[key].trim())
    || (candidate.openAiApiKey !== undefined && (typeof candidate.openAiApiKey !== 'string' || !candidate.openAiApiKey.trim()))
    || Object.keys(candidate).some((key) => ![...required, 'openAiApiKey'].includes(key))) {
    throw new InstallationSetupError('INSTALLATION_CONFIG_INVALID');
  }

  return {
    supabaseUrl: (candidate.supabaseUrl as string).trim(),
    supabasePublishableKey: (candidate.supabasePublishableKey as string).trim(),
    supabaseSecretKey: (candidate.supabaseSecretKey as string).trim(),
    ...(typeof candidate.openAiApiKey === 'string' ? { openAiApiKey: candidate.openAiApiKey.trim() } : {}),
  };
}

/**
 * Resolve Supabase settings at request time. A complete environment tuple takes
 * priority; incomplete environment values never mix projects with saved keys.
 */
export function getInstallationConfig(): InstallationConfig | null {
  const saved = readSavedConfig();
  const envUrl = env('NEXT_PUBLIC_SUPABASE_URL');
  const envPublishableKey = env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') || env('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  const envSecretKey = env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY');
  const fromEnvironment = envUrl && envPublishableKey && envSecretKey;
  const selected = fromEnvironment ? {
    supabaseUrl: envUrl,
    supabasePublishableKey: envPublishableKey,
    supabaseSecretKey: envSecretKey,
  } : saved;
  if (!selected) return null;
  const openAiApiKey = fromEnvironment
    ? getEnvironmentOpenAiKey() || saved?.openAiApiKey
    : saved?.openAiApiKey || getEnvironmentOpenAiKey();

  return {
    ...selected,
    ...(openAiApiKey ? { openAiApiKey } : {}),
  };
}

function getEnvironmentOpenAiKey(): string | undefined {
  return env('DATE_ORGANISER_OPENAI_API_KEY') || env('OPENAI_API_KEY');
}

/** OpenAI can be configured independently from Supabase. */
export function getInstallationOpenAiKey(): string | undefined {
  const saved = readSavedConfig();
  const envKey = getEnvironmentOpenAiKey();
  const envSupabaseIsComplete = Boolean(
    env('NEXT_PUBLIC_SUPABASE_URL')
      && (env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') || env('NEXT_PUBLIC_SUPABASE_ANON_KEY'))
      && (env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY')),
  );
  return envSupabaseIsComplete ? envKey || saved?.openAiApiKey : saved?.openAiApiKey || envKey;
}

function isConfigured(): boolean {
  return getInstallationConfig() !== null;
}

async function ensureConfigDirectory(): Promise<void> {
  await mkdir(configDirectory(), { recursive: true, mode: 0o700 });
}

/**
 * Atomically persist a first installation. Hard-linking a fully written private
 * temporary file creates the destination only if absent, without exposing a
 * partially written config or replacing an existing one.
 */
export async function saveInstallationConfig(config: InstallationConfig): Promise<void> {
  validateConfig(config);
  if (isConfigured()) throw new InstallationSetupError('INSTALLATION_ALREADY_CONFIGURED');
  await ensureConfigDirectory();
  const target = configPath();
  const temporary = path.join(configDirectory(), `.installation-${randomUUID()}.tmp`);
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(serialized, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await link(temporary, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new InstallationSetupError('INSTALLATION_ALREADY_CONFIGURED');
    }
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

function validateConfig(config: InstallationConfig): void {
  if (!config || typeof config !== 'object'
    || Object.keys(config).some((key) => !['supabaseUrl', 'supabasePublishableKey', 'supabaseSecretKey', 'openAiApiKey'].includes(key))
    || ['supabaseUrl', 'supabasePublishableKey', 'supabaseSecretKey'].some((key) => {
      const value = config[key as keyof InstallationConfig];
      return typeof value !== 'string' || !value.trim();
    })
    || (config.openAiApiKey !== undefined && (typeof config.openAiApiKey !== 'string' || !config.openAiApiKey.trim()))) {
    throw new InstallationSetupError('INSTALLATION_CONFIG_INVALID');
  }
}

const setupGuard = globalThis as typeof globalThis & { __dateOrganiserSetupInProgress?: boolean };

/** Serialize setup requests in the single Node server for this installation. */
export async function withInstallationSetup<T>(fn: () => Promise<T>): Promise<T> {
  if (setupGuard.__dateOrganiserSetupInProgress) throw new InstallationSetupError('INSTALLATION_SETUP_BUSY');
  if (isConfigured()) throw new InstallationSetupError('INSTALLATION_ALREADY_CONFIGURED');
  // Set before the first await so concurrent requests and route HMR share the guard.
  setupGuard.__dateOrganiserSetupInProgress = true;
  try {
    if (isConfigured()) throw new InstallationSetupError('INSTALLATION_ALREADY_CONFIGURED');
    return await fn();
  } finally {
    setupGuard.__dateOrganiserSetupInProgress = false;
  }
}


