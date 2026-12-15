'use client';

import { useRef, useState } from 'react';
import { Check, Copy, KeyRound, Send } from 'lucide-react';

type Invite = { code: string; expiresAt: string };

export function PartnerInvite() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const codeInput = useRef<HTMLInputElement>(null);

  async function createInvite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const response = await fetch('/api/auth/partner-invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), email: email.trim() }),
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const result = await response.json().catch(() => null) as (Invite & { error?: string }) | null;
      if (!response.ok) throw new Error(result?.error || 'Could not create an invitation. Please try again.');
      if (!result || typeof result.code !== 'string' || !result.code || typeof result.expiresAt !== 'string') {
        throw new Error('The server returned an incomplete invitation. Please try again.');
      }
      setInvite({ code: result.code, expiresAt: result.expiresAt });
      setFeedback('New invite code ready. Any older code has been replaced.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create an invitation. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.code);
      setFeedback('Invite code copied. Share it with your partner.');
    } catch {
      codeInput.current?.focus();
      codeInput.current?.select();
      codeInput.current?.setSelectionRange(0, invite.code.length);
      setFeedback('The code is selected. Copy it from your device’s text menu.');
    }
  }

  const expiry = invite ? new Date(invite.expiresAt) : null;
  const expiryText = expiry && Number.isFinite(expiry.getTime())
    ? expiry.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  return <section className="partner-invite" aria-labelledby="partner-invite-heading">
    <div className="partner-invite-heading">
      <div className="setting-icon"><KeyRound size={18}/></div>
      <div className="setting-copy">
        <h3 id="partner-invite-heading">Invite partner</h3>
        <p>Create a private sign-up code for your shared space.</p>
      </div>
    </div>
    <form className="partner-invite-form" onSubmit={createInvite}>
      <label>Partner’s name
        <input autoComplete="off" required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
      </label>
      <label>Partner’s email address
        <input type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
      </label>
      <button className="primary-button partner-invite-submit" disabled={busy || !name.trim() || !email.trim()}>
        <Send size={15}/>{busy ? 'Creating code…' : invite ? 'Create a new code' : 'Create invite code'}
      </button>
    </form>

    {error && <p className="partner-invite-error" role="alert">{error}</p>}
    {feedback && <p className="partner-invite-feedback" role="status">{feedback}</p>}
    {invite && <div className="invite-code-card" aria-label="Partner invite code">
      <label htmlFor="partner-invite-code">Private invite code</label>
      <div className="invite-code-row">
        <input
          id="partner-invite-code"
          ref={codeInput}
          className="invite-code-input"
          type="text"
          value={invite.code}
          readOnly
          spellCheck={false}
          autoCapitalize="off"
          onFocus={event => event.currentTarget.select()}
          aria-describedby="partner-invite-instructions"
        />
        <button className="secondary-button invite-copy-button" type="button" onClick={() => void copyCode()}>
          {feedback.startsWith('Invite code copied') ? <Check size={15}/> : <Copy size={15}/>}
          {feedback.startsWith('Invite code copied') ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="invite-expiry">{expiryText ? `Expires ${expiryText}.` : 'This code expires soon.'}</p>
      <p id="partner-invite-instructions" className="invite-instructions">
        Share this code privately. Your partner opens this site, selects <strong>Sign up</strong>, and enters the code and a new password.
      </p>
    </div>}
  </section>;
}
