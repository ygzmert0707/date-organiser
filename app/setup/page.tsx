import { ArrowUpRight, CheckCircle2, CircleHelp } from 'lucide-react';
import { getInstallationConfig } from '@/lib/server/installation-config';
import { AuthTabs } from '../auth-tabs';
import { SetupForm } from './setup-form';

export const dynamic = 'force-dynamic';

export default async function SetupPage() {
  const installation = await getInstallationConfig();
  const setupEnabled = (process.env.DATE_ORGANISER_SETUP_TOKEN?.trim().length ?? 0) >= 24;

  return <main className="login-shell setup-shell">
    <section className="setup-card">
      <header className="setup-brand">
        <span className="brand-mark">d.</span>
        <span>Date Organiser</span>
        <a className="secondary-button setup-guide-link" href="/setup/guide" target="_blank" rel="noreferrer">
          <CircleHelp size={15} aria-hidden="true" /> Setup guide
        </a>
      </header>
      <AuthTabs active="setup" />
      {installation ? <div className="setup-complete">
        <span className="setup-status-icon"><CheckCircle2 size={23}/></span>
        <h1>This space is ready.</h1>
        <dl className="setup-connections">
          <div><dt>Supabase</dt><dd>Configured</dd></div>
          <div><dt>OpenAI</dt><dd>{installation.openAiApiKey ? 'Configured' : 'Optional · Key needed for AI'}</dd></div>
        </dl>
        <a className="primary-button setup-primary" href="/">Go to sign in<ArrowUpRight size={16}/></a>
      </div> : <>
        <p className="login-overline setup-overline">PRIVATE INSTALLATION</p>
        <h1 className="setup-heading">Set up your space.</h1>
        <p className="setup-lead">Connect your own Supabase project and create the owner account. Your keys are sent directly to this installation over a secure connection.</p>
        {!setupEnabled && <p className="setup-unavailable" role="status">First-time setup has not been enabled by this site’s owner yet. Ask the host to configure the private setup access code on the server before continuing.</p>}
        <section className="setup-prerequisite" aria-labelledby="setup-prerequisite-heading">
          <span className="setup-step-number">1</span>
          <div>
            <h2 id="setup-prerequisite-heading">Prepare your database</h2>
            <p>In your Supabase project, open <strong>SQL Editor</strong>, paste the Date Organiser schema, and run it once before submitting this form.</p>
            <a href="/api/setup/schema" target="_blank" rel="noreferrer">Open the setup SQL<ArrowUpRight size={14}/></a>
          </div>
        </section>
        <SetupForm enabled={setupEnabled} />
      </>}
      {!installation && <footer className="setup-footer"><a href="/">Back to sign in</a><span>Keys are stored by this installation and are not displayed again.</span></footer>}
    </section>
  </main>;
}
