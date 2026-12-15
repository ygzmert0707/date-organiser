import { createRoot } from 'react-dom/client';
import React from 'react';
import Home from '../app/page';
import SetPasswordPage from '../app/set-password/page';
import '../app/globals.css';

function SharedSetup() {
  const [email, setEmail] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const ownerEmail = email.trim();
    if (!ownerEmail) return;
    setBusy(true);
    try {
      const response = await fetch('/api/shared/setup', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail }),
      });
      const result = await response.json().catch(() => null) as { setupUrl?: unknown; error?: unknown } | null;
      if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'We could not find a setup page for that email. Check the address or contact your host.');
      if (typeof result?.setupUrl !== 'string') throw new Error('That email did not return a setup address. Please try again later.');
      const destination = new URL(result.setupUrl);
      if (destination.protocol !== 'https:' || destination.pathname !== '/setup') {
        throw new Error('The registered setup address is not secure. Contact the space owner.');
      }
      window.location.assign(destination.href);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open setup. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-shell setup-shell"><section className="setup-card">
    <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span><a className="secondary-button setup-guide-link" href="/setup/guide">Setup guide</a></header>
    <nav className="auth-tabs" aria-label="Account access"><a href="/">Sign in</a><a href="/set-password">Sign up</a><a href="/setup" aria-current="page">Setup</a></nav>
    <p className="login-overline setup-overline">SHARED SPACE</p>
    <h1 className="setup-heading">Set up your space.</h1>
    <p className="setup-lead">Enter your registered owner email address to open your server’s setup page and connect Supabase and OpenAI.</p>
    <form className="setup-form" onSubmit={submit}>
      <label>Owner email address<input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
      {error && <p className="login-error setup-error" role="alert">{error}</p>}
      <button className="primary-button setup-primary" type="submit" disabled={busy}>{busy ? 'Finding your setup page…' : 'Continue to setup'}<span aria-hidden="true"> ↗</span></button>
    </form>
    <p className="login-foot">Already have an account? <a href="/">Sign in</a>. Joining your partner? Enter their invite code under <a href="/set-password">Sign up</a>.</p>
  </section></main>;
}

function App() {
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  if (path === '/set-password') return <SetPasswordPage />;
  if (path === '/setup') return <SharedSetup />;
  if (path === '/setup/guide') return <SharedSetupGuide />;
  return <Home />;
}

function SharedSetupGuide() {
  return <main className="login-shell setup-shell setup-guide-shell"><article className="setup-card setup-guide-card">
    <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
    <h1 className="setup-heading">Setup guide</h1>
    <ol className="setup-guide-steps">
      <li><p>Ask your host to register your Date Organiser server and both account email addresses.</p></li>
      <li><p>Open <a href="/setup">Setup</a> and enter that owner email address. Your backend’s setup page explains how to connect your services; provider keys stay with your backend.</p></li>
      <li><p>After setting your password, sign in here. Open <strong>Settings → Invite partner</strong> and share the invite code. Your partner enters it under <a href="/set-password">Sign up</a>.</p></li>
    </ol>
    <a className="primary-button setup-primary" href="/setup">Open Setup</a>
  </article></main>;
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
