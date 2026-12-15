'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { MAX_PASSWORD_LENGTH, PASSWORD_REQUIREMENTS, isValidPassword } from '@/lib/password-policy';
import { AuthTabs } from '../auth-tabs';

export default function SetPasswordPage() {
  const [tokenHash, setTokenHash] = useState('');
  const [fromInviteLink, setFromInviteLink] = useState(false);
  const [setupCode, setSetupCode] = useState('');
  const [ready, setReady] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const hash = params.get('token');
    if (hash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      setTokenHash(hash);
      setFromInviteLink(true);
    }
    setReady(true);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!isValidPassword(password)) {
      setError(PASSWORD_REQUIREMENTS);
      return;
    }
    if (password !== confirmation) {
      setError('The passwords do not match.');
      return;
    }
    const submittedTokenHash = tokenHash || setupCode.trim();
    if (!submittedTokenHash) {
      setError('Enter the private setup code from your invitation.');
      return;
    }

    setBusy(true);
    try {
      const response = await fetch('/api/auth/set-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tokenHash: submittedTokenHash, password }),
        cache: 'no-store',
        credentials: 'same-origin',
        referrerPolicy: 'same-origin',
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not set your password.');
      setComplete(true);
      setTokenHash('');
      setSetupCode('');
      setPassword('');
      setConfirmation('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set your password. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-shell">
    <meta name="referrer" content="no-referrer" />
    <div className="login-card">
      <div className="brand-mark">d.</div>
      <p className="login-overline">MAKE PLANS TOGETHER</p>
      <h1>{complete ? 'You’re all set.' : 'Set your password.'}</h1>
      {!complete && <AuthTabs active="sign-up" />}
      <p className="login-subtitle">{complete ? 'Your account is set up and you’re signed in.' : fromInviteLink ? 'Choose a password for your shared space.' : 'Enter the private setup code from your invitation.'}</p>
      {!ready ? <p className="login-foot" role="status">Preparing your secure link…</p> : complete ? <a className="primary-button login-submit" href="/">Continue to app<ArrowUpRight size={16} /></a> : <form onSubmit={submit}>
        {!fromInviteLink && <label>Private setup code<input type="text" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} required maxLength={2048} value={setupCode} onChange={event => setSetupCode(event.target.value)} /></label>}
        {!fromInviteLink && <p className="password-hint">Paste the full code you received.</p>}
        <label>New password<input type="password" autoComplete="new-password" required maxLength={MAX_PASSWORD_LENGTH} aria-describedby="password-requirements" value={password} onChange={event => setPassword(event.target.value)} /></label>
        <p id="password-requirements" className="password-hint">{PASSWORD_REQUIREMENTS}</p>
        <label>Confirm password<input type="password" autoComplete="new-password" required maxLength={MAX_PASSWORD_LENGTH} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="primary-button login-submit" disabled={busy}>{busy ? 'Setting password…' : 'Set password'}<ArrowUpRight size={16} /></button>
      </form>}
    </div>
  </main>;
}
