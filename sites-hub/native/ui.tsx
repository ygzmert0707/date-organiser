import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, CheckCircle2, Copy, ExternalLink, LockKeyhole } from 'lucide-react';
import Home from '../../app/page';
import SetPasswordPage from '../../app/set-password/page';
import { AuthTabs } from '../../app/auth-tabs';
import { isValidPassword, MAX_PASSWORD_LENGTH, PASSWORD_REQUIREMENTS } from '../../lib/password-policy';
import { NativeOpenAiGuide, SetupGuideTabs } from './openai-guide';
import '../../app/globals.css';

type Federation = { issuer: string; audience: string; subject: string };
type SetupStatus = {
  verified: boolean;
  email?: string;
  configured?: boolean;
  aiConnected?: boolean;
  federation?: Federation | null;
};

const setupEndpoint = '/api/native/setup';

async function readSetupStatus(): Promise<SetupStatus> {
  const response = await fetch(setupEndpoint, { cache: 'no-store', credentials: 'same-origin' });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = body && typeof body.error === 'string' ? body.error : 'Setup details are unavailable. Please try again.';
    throw new Error(message);
  }
  if (!body || typeof body.verified !== 'boolean') throw new Error('The Site returned an invalid setup status.');
  return body as SetupStatus;
}

function SignInWithChatGPT({ returnTo, title }: { returnTo: '/setup' | '/set-password'; title: string }) {
  return <main className="login-shell setup-shell">
    <section className="setup-card">
      <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
      <h1 className="setup-heading">{title}</h1>
      <p className="setup-lead">Verify your email with ChatGPT to continue. Date Organiser uses that verified identity to protect setup and partner invitations.</p>
      <a className="primary-button setup-primary" href={`/signin-with-chatgpt?return_to=${encodeURIComponent(returnTo)}`} target="_top">
        Continue with ChatGPT <ArrowUpRight size={16} aria-hidden="true" />
      </a>
      <p className="login-foot"><a href="/">Return to Date Organiser</a></p>
    </section>
  </main>;
}

function PasswordVerificationGate() {
  const [status, setStatus] = useState<'checking' | 'verified' | 'unverified' | 'error'>('checking');
  useEffect(() => {
    let active = true;
    readSetupStatus().then((result) => {
      if (active) setStatus(result.verified ? 'verified' : 'unverified');
    }).catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, []);

  if (status === 'verified') return <SetPasswordPage />;
  if (status === 'unverified') return <SignInWithChatGPT returnTo="/set-password" title="Verify to sign up." />;
  return <main className="login-shell setup-shell"><section className="setup-card">
    <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
    <h1 className="setup-heading">{status === 'error' ? 'Sign-up is unavailable.' : 'Checking your sign-in…'}</h1>
    {status === 'error' && <p className="setup-lead">We could not verify the current sign-in. Reload this page or return to the app and try again.</p>}
    {status === 'checking' && <p className="login-foot" role="status">Checking your verified ChatGPT identity…</p>}
  </section></main>;
}

function NativeSetup() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sqlNotice, setSqlNotice] = useState('');
  const [fields, setFields] = useState({ name: '', password: '', supabaseUrl: '', supabasePublishableKey: '', supabaseSecretKey: '' });
  const [mapping, setMapping] = useState({ identityProviderId: '', serviceAccountId: '' });

  async function refreshStatus() {
    const next = await readSetupStatus();
    setStatus(next);
    return next;
  }

  useEffect(() => {
    let active = true;
    readSetupStatus().then((result) => { if (active) setStatus(result); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Setup details are unavailable.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function copySchema() {
    setSqlNotice('');
    try {
      const response = await fetch('/api/native/schema', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not fetch the setup SQL.');
      const sql = await response.text();
      await navigator.clipboard.writeText(sql);
      setSqlNotice('Setup SQL copied. Paste it into your Supabase SQL Editor.');
    } catch {
      setSqlNotice('Copy was unavailable. Use “Open setup SQL” to view and copy it manually.');
    }
  }

  async function copyAiLimitsMigration() {
    setSqlNotice('');
    try {
      const response = await fetch('/api/native/remove-daily-ai-limits', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not fetch the migration SQL.');
      await navigator.clipboard.writeText(await response.text());
      setSqlNotice('Migration SQL copied. Paste it into your Supabase SQL Editor.');
    } catch {
      setSqlNotice('Copy was unavailable. Open the migration SQL to view and copy it manually.');
    }
  }

  async function submitSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!isValidPassword(fields.password)) { setError(PASSWORD_REQUIREMENTS); return; }
    setBusy(true);
    try {
      const response = await fetch(setupEndpoint, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          name: fields.name.trim(), password: fields.password,
          supabaseUrl: fields.supabaseUrl.trim(),
          supabasePublishableKey: fields.supabasePublishableKey.trim(),
          supabaseSecretKey: fields.supabaseSecretKey.trim(),
        }),
      });
      const result = await response.json().catch(() => null) as { error?: unknown } | null;
      if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Could not connect your Supabase project. Check the details and try again.');
      setFields({ name: '', password: '', supabaseUrl: '', supabasePublishableKey: '', supabaseSecretKey: '' });
      const next = await refreshStatus();
      if (!next.configured) throw new Error('Setup was accepted, but the Site has not confirmed the configured account yet. Reload and check again.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Setup could not be completed. Please try again.');
    } finally { setBusy(false); }
  }

  async function submitMapping(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const response = await fetch('/api/native/ai', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          identityProviderId: mapping.identityProviderId.trim(),
          serviceAccountId: mapping.serviceAccountId.trim(),
        }),
      });
      const result = await response.json().catch(() => null) as { error?: unknown } | null;
      if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Could not save the OpenAI identity mapping.');
      const next = await refreshStatus();
      setNotice(next.aiConnected ? 'OpenAI identity mapping saved.' : 'The mapping was saved, but the Site has not confirmed the connection yet.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the OpenAI identity mapping.');
    } finally { setBusy(false); }
  }

  if (!loading && status && !status.verified) return <SignInWithChatGPT returnTo="/setup" title="Verify to set up your space." />;

  return <main className="login-shell setup-shell"><section className="setup-card">
    <header className="setup-brand">
      <span className="brand-mark">d.</span><span>Date Organiser</span>
      <a className="secondary-button setup-guide-link" href="/setup/guide"><ExternalLink size={14} aria-hidden="true" /> Setup guide</a>
    </header>
    <AuthTabs active="setup" />
    {loading ? <p className="login-foot" role="status">Checking your verified account…</p> : error && !status ? <p className="login-error setup-error" role="alert">{error}</p> : status?.configured
      ? <>
        <div className="setup-complete">
          {status.aiConnected && <span className="setup-status-icon"><CheckCircle2 size={23} aria-hidden="true" /></span>}
          <p className="login-overline setup-overline">OWNER SETUP</p>
          <h1>{status.aiConnected ? 'This space is ready.' : 'Connect OpenAI to finish setup.'}</h1>
          <p className="setup-lead">{status.aiConnected ? 'Your shared space is ready to use.' : 'Supabase is connected. This last step links a billable OpenAI API project for both partners.'}</p>
          <dl className="setup-connections">
            <div><dt>Supabase</dt><dd>Connected</dd></div>
            <div><dt>OpenAI</dt><dd>{status.aiConnected ? 'Identity configured' : 'Required · Not connected'}</dd></div>
          </dl>
        </div>
        <section className="setup-prerequisite" aria-labelledby="native-wif-heading">
          <span className="setup-step-number">i</span>
          <div>
            <h2 id="native-wif-heading">OpenAI federation details</h2>
            {status.federation ? <dl className="setup-connections setup-federation-values">
              <div><dt>Issuer</dt><dd><code>{status.federation.issuer}</code></dd></div>
              <div><dt>Audience</dt><dd><code>{status.federation.audience}</code></dd></div>
              <div><dt>Mapping Value (Subject)</dt><dd><code>{status.federation.subject}</code></dd></div>
            </dl> : <p>Federated OpenAI access is not available on this Site yet. Contact the Site host if you want to connect it.</p>}
            <p>Copy Issuer and Audience into the provider form. In Create mapping, enter <code>sub</code> as Key and paste Mapping Value into Value. The linked project pays for WIF usage; the guide explains the recommended $5 monthly project hard limit. A limit on an API key does not cap WIF requests. <a href="/setup/guide/openai" target="_blank" rel="noreferrer">OpenAI setup and billing guide<ExternalLink size={11} aria-hidden="true" /></a></p>
          </div>
        </section>
        <form className="setup-form" onSubmit={submitMapping}>
          <fieldset disabled={busy || !status.federation}>
            <legend><span className="setup-step-number">4</span> Connect OpenAI</legend>
            <label>Identity provider ID
              <input autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={160} value={mapping.identityProviderId} onChange={event => setMapping(current => ({ ...current, identityProviderId: event.target.value }))} />
            </label>
            <label>Service account ID
              <input autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={160} value={mapping.serviceAccountId} onChange={event => setMapping(current => ({ ...current, serviceAccountId: event.target.value }))} />
            </label>
          </fieldset>
          {!status.federation && <p className="setup-unavailable" role="status">Federated OpenAI access is not available on this Site yet.</p>}
          {error && <p className="login-error setup-error" role="alert">{error}</p>}
          {notice && <p className="setup-unavailable" role="status">{notice}</p>}
          <button className="primary-button setup-primary" type="submit" disabled={busy || !status.federation}>{busy ? 'Saving connection…' : status.aiConnected ? 'Update OpenAI connection' : 'Save OpenAI connection'}</button>
        </form>
        {status.aiConnected
          ? <a className="primary-button setup-primary" href="/">Open Date Organiser</a>
          : <p className="login-foot">Need to restore your app session? <a href="/">Sign in to Date Organiser</a>.</p>}
        <section className="setup-prerequisite" aria-labelledby="native-existing-space-heading">
          <span className="setup-step-number">i</span>
          <div>
            <h2 id="native-existing-space-heading">Already had this space?</h2>
            <p>New spaces have no daily AI request cap. If you installed this space before the cap was removed, run the migration once in its Supabase SQL Editor. It keeps your existing data and removes the old limit.</p>
            <div className="setup-form-actions" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button className="secondary-button" type="button" onClick={() => void copyAiLimitsMigration()}><Copy size={14} aria-hidden="true" /> Copy migration SQL</button>
              <a href="/api/native/remove-daily-ai-limits" target="_blank" rel="noreferrer">Open migration SQL<ArrowUpRight size={13} aria-hidden="true" /></a>
            </div>
            {sqlNotice && <p className="setup-key-note" role="status">{sqlNotice}</p>}
          </div>
        </section>
      </>
      : <>
        <p className="login-overline setup-overline">PRIVATE SETUP</p>
        <h1 className="setup-heading">Connect your space.</h1>
        <p className="setup-lead">Connect Supabase and create your owner account. Then connect your OpenAI API project to finish setup.</p>
        <section className="setup-prerequisite" aria-labelledby="native-database-heading">
          <span className="setup-step-number">1</span>
          <div>
            <h2 id="native-database-heading">Prepare your database</h2>
            <p>Run the Date Organiser schema once in your Supabase SQL Editor before connecting the project.</p>
              <div className="setup-form-actions" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button className="secondary-button" type="button" onClick={() => void copySchema()}><Copy size={14} aria-hidden="true" /> Copy setup SQL</button>
              <a href="/api/native/schema" target="_blank" rel="noreferrer">Open setup SQL<ArrowUpRight size={13} aria-hidden="true" /></a>
            </div>
            {sqlNotice && <p className="setup-key-note" role="status">{sqlNotice}</p>}
          </div>
        </section>
        <form className="setup-form" onSubmit={submitSetup}>
          <fieldset disabled={busy}>
            <legend><span className="setup-step-number">2</span> Connect Supabase</legend>
            <label>Supabase project URL
              <input type="url" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://your-project.supabase.co" required maxLength={255} value={fields.supabaseUrl} onChange={event => setFields(current => ({ ...current, supabaseUrl: event.target.value }))} />
              <small>Use the project URL from your Supabase project’s API settings. <a href="/setup/guide">Read the setup guide</a>.</small>
            </label>
            <label>Supabase publishable key
              <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={2048} value={fields.supabasePublishableKey} onChange={event => setFields(current => ({ ...current, supabasePublishableKey: event.target.value }))} />
            </label>
            <label>Supabase secret key
              <input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} required maxLength={2048} value={fields.supabaseSecretKey} onChange={event => setFields(current => ({ ...current, supabaseSecretKey: event.target.value }))} />
              <small>Keep this key private. It will be stored by the Site and cannot be viewed again.</small>
            </label>
          </fieldset>
          <fieldset disabled={busy}>
            <legend><span className="setup-step-number">3</span> Sign up</legend>
            <label>Your name
              <input type="text" autoComplete="name" required maxLength={80} value={fields.name} onChange={event => setFields(current => ({ ...current, name: event.target.value }))} />
            </label>
            <label>Password
              <input type="password" autoComplete="new-password" required maxLength={MAX_PASSWORD_LENGTH} value={fields.password} onChange={event => setFields(current => ({ ...current, password: event.target.value }))} />
              <small>{PASSWORD_REQUIREMENTS}</small>
            </label>
          </fieldset>
          {error && <p className="login-error setup-error" role="alert">{error}</p>}
          {notice && <p className="setup-unavailable" role="status">{notice}</p>}
          <button className="primary-button setup-primary" type="submit" disabled={busy}>{busy ? 'Connecting Supabase…' : 'Connect Supabase and set up account'}<ArrowUpRight size={16} aria-hidden="true" /></button>
          <p className="setup-secure-note"><LockKeyhole size={14} aria-hidden="true" /> Credentials are sent only to this Site over HTTPS.</p>
        </form>
      </>}
  </section></main>;
}

function NativeSetupGuide() {
  return <main className="login-shell setup-shell setup-guide-shell"><article className="setup-card setup-guide-card native-setup-guide">
    <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
    <SetupGuideTabs active="supabase" />
    <h1 className="setup-heading">Connect Supabase.</h1>
    <p className="setup-lead">Use this guide while completing the owner setup form. Your partner will create their own account later from the invitation you send them.</p>
    <section aria-labelledby="native-guide-before-heading">
      <h2 id="native-guide-before-heading">Before you connect Supabase</h2>
      <ol className="setup-guide-steps">
        <li className="setup-guide-step"><span className="setup-step-number" aria-hidden="true">1</span><div className="setup-guide-step-copy"><div className="setup-guide-body"><p>For a new Supabase project, open <strong>SQL Editor → New query</strong>, paste <a href="/api/native/schema" target="_blank" rel="noreferrer">the setup SQL</a>, and select <strong>Run</strong> once. If this project already has the Date Organiser tables, continue to Setup. Spaces created before the daily AI cap was removed can apply the one-time <a href="/api/native/remove-daily-ai-limits" target="_blank" rel="noreferrer">AI limits migration SQL</a> from Setup.</p></div></div></li>
        <li className="setup-guide-step"><span className="setup-step-number" aria-hidden="true">2</span><div className="setup-guide-step-copy"><h2>Configure Supabase sign-in</h2><div className="setup-guide-body"><p>In your Supabase dashboard, open your project and go to <strong>Authentication → Sign In / Providers</strong>. Turn off <strong>Allow new users to sign up</strong>, keep the <strong>Email</strong> provider enabled, and save if prompted. Date Organiser’s trusted owner setup and partner invitation flow create the accounts. See <a href="https://supabase.com/docs/guides/auth/general-configuration" target="_blank" rel="noreferrer">Supabase’s Auth configuration guide<ExternalLink size={11} aria-hidden="true" /></a>.</p></div></div></li>
        <li className="setup-guide-step"><span className="setup-step-number" aria-hidden="true">3</span><div className="setup-guide-step-copy"><div className="setup-guide-body"><p>Return to <a href="/setup">Setup</a> and verify your ChatGPT account. Enter the details below to connect Supabase and create your owner account.</p></div></div></li>
      </ol>
    </section>
    <section aria-labelledby="native-guide-fields-heading">
      <h2 id="native-guide-fields-heading">What to enter in each field</h2>
      <div className="setup-guide-body">
        <h3>2. Connect Supabase</h3>
        <section className="setup-guide-url-example" aria-labelledby="native-guide-url-heading">
          <h3 id="native-guide-url-heading">Supabase project URL</h3>
          <p>In Supabase, open <strong>Connect → App Frameworks → Next.js</strong>. Copy the address after <code>NEXT_PUBLIC_SUPABASE_URL=</code>. The examples below use a sample project ID.</p>
          <dl><dt>Project URL for the form</dt><dd><code>https://qz7m4n2p.supabase.co</code></dd><dt>Project page in Supabase</dt><dd><code>https://supabase.com/dashboard/project/qz7m4n2p</code></dd></dl>
        </section>
        <section className="setup-guide-url-example" aria-labelledby="native-guide-publishable-heading">
          <h3 id="native-guide-publishable-heading">Supabase publishable key</h3>
          <p>Open <strong>Project Settings → API Keys</strong> and copy the publishable key. Its newer format starts with <code>sb_publishable_</code>.</p>
        </section>
        <section className="setup-guide-url-example" aria-labelledby="native-guide-secret-heading">
          <h3 id="native-guide-secret-heading">Supabase secret key</h3>
          <p>On the same <strong>Project Settings → API Keys</strong> page, reveal and copy the secret key that starts with <code>sb_secret_</code>. Paste it only into the Supabase secret key field on Setup.</p>
        </section>
        <h3>3. Sign up</h3>
        <section className="setup-guide-url-example" aria-labelledby="native-guide-name-heading">
          <h3 id="native-guide-name-heading">Your name</h3>
          <p>Enter the display name your partner will see, for example <strong>Alex</strong>.</p>
        </section>
        <section className="setup-guide-url-example" aria-labelledby="native-guide-password-heading">
          <h3 id="native-guide-password-heading">Password</h3>
          <p>Use your current Date Organiser password if you already have an account. For a new account, choose your own password. {PASSWORD_REQUIREMENTS}</p>
        </section>
      </div>
      <p className="setup-guide-body">See <a href="https://supabase.com/docs/guides/getting-started/api-keys" target="_blank" rel="noreferrer">Supabase’s API keys guide<ExternalLink size={11} aria-hidden="true" /></a> for more detail.</p>
    </section>
    <section aria-labelledby="native-guide-partner-heading">
      <h2 id="native-guide-partner-heading">After setup</h2>
      <p className="setup-guide-body">Select <strong>Connect Supabase and set up account</strong>, then follow the <a href="/setup/guide/openai">OpenAI setup guide</a> to finish activating your space. Once both services are connected, open Date Organiser and go to <strong>Settings → Invite partner</strong>. Your partner enters the invite code under <strong>Sign up</strong>.</p>
    </section>
    <a className="primary-button setup-primary" href="/setup">Open Setup<ArrowUpRight size={16} aria-hidden="true" /></a>
  </article></main>;
}

function App() {
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  if (path === '/setup') return <NativeSetup />;
  if (path === '/setup/guide') return <NativeSetupGuide />;
  if (path === '/setup/guide/openai') return <NativeOpenAiGuide />;
  if (path === '/set-password') return <PasswordVerificationGate />;
  return <Home />;
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
