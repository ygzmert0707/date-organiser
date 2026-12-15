'use client';

import { ArrowUpRight, ExternalLink, LockKeyhole } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

type SetupFields = {
  setupToken: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  openAiApiKey: string;
  ownerName: string;
  ownerEmail: string;
};

const emptyFields: SetupFields = {
  setupToken: '',
  supabaseUrl: '',
  supabasePublishableKey: '',
  supabaseSecretKey: '',
  openAiApiKey: '',
  ownerName: '',
  ownerEmail: '',
};

export function SetupForm({ enabled }: { enabled: boolean }) {
  const [fields, setFields] = useState(emptyFields);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  function update(field: keyof SetupFields, value: string) {
    setFields(current => ({ ...current, [field]: value }));
    if (error) setError('');
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!window.isSecureContext) {
      setError('For your security, open this setup page over HTTPS (or on localhost) before sending credentials.');
      return;
    }

    setBusy(true);
    try {
      const response = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          setupToken: fields.setupToken.trim(),
          supabaseUrl: fields.supabaseUrl.trim(),
          supabasePublishableKey: fields.supabasePublishableKey.trim(),
          supabaseSecretKey: fields.supabaseSecretKey.trim(),
          openAiApiKey: fields.openAiApiKey.trim(),
          ownerName: fields.ownerName.trim(),
          ownerEmail: fields.ownerEmail.trim(),
        }),
        cache: 'no-store',
        credentials: 'same-origin',
        referrerPolicy: 'same-origin',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Setup could not be completed. Check the details and try again.');
      if (typeof result.activationToken !== 'string' || !result.activationToken) throw new Error('Setup completed without an account activation link. Please contact the installation owner.');
      setFields(emptyFields);
      window.location.replace('/set-password#token=' + encodeURIComponent(result.activationToken));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Setup could not be completed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="setup-form" onSubmit={submit}>
    <fieldset disabled={!enabled}>
      <legend><span className="setup-step-number">2</span> Connect your services</legend>
      <label>Installation access code
        <input type="password" autoComplete="one-time-code" required maxLength={2048} value={fields.setupToken} onChange={event => update('setupToken', event.target.value)} />
        <small>Use the private setup code supplied by the person hosting this installation.</small>
      </label>
      <label>Supabase project URL
        <input type="url" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://your-project.supabase.co" required value={fields.supabaseUrl} onChange={event => update('supabaseUrl', event.target.value)} />
        <small>In your Supabase project, choose <strong>Connect → App Frameworks</strong>. Copy the <code>.supabase.co</code> address from <code>NEXT_PUBLIC_SUPABASE_URL</code>. <a href="/setup/guide#project-url" target="_blank" rel="noreferrer">See an example</a>.</small>
      </label>
      <label>Supabase publishable key
        <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} required value={fields.supabasePublishableKey} onChange={event => update('supabasePublishableKey', event.target.value)} />
        <small>Use the publishable key from Project Settings → API Keys (or the legacy <code>anon</code> key).</small>
      </label>
      <label>Supabase secret key
        <input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} required value={fields.supabaseSecretKey} onChange={event => update('supabaseSecretKey', event.target.value)} />
        <small>Use the secret key from API Keys (or the legacy <code>service_role</code> key). Keep it private.</small>
      </label>
      <label>OpenAI API key <span className="setup-optional">Optional</span>
        <input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} value={fields.openAiApiKey} onChange={event => update('openAiApiKey', event.target.value)} />
        <small>Find or create a key in <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">OpenAI API keys<ExternalLink size={11}/></a>. Calendar availability and saved plans work without it; AI chat needs a key.</small>
      </label>
    </fieldset>
    <fieldset disabled={!enabled}>
      <legend><span className="setup-step-number">3</span> Create the owner account</legend>
      <label>Your name
        <input type="text" autoComplete="name" required maxLength={80} value={fields.ownerName} onChange={event => update('ownerName', event.target.value)} />
      </label>
      <label>Email address
        <input type="email" autoComplete="email" required maxLength={254} value={fields.ownerEmail} onChange={event => update('ownerEmail', event.target.value)} />
        <small>We’ll send you to choose a password after setup.</small>
      </label>
    </fieldset>
    {error && <p ref={errorRef} className="login-error setup-error" role="alert" tabIndex={-1}>{error}</p>}
    <button className="primary-button setup-primary" type="submit" disabled={busy || !enabled}>{busy ? 'Connecting your space…' : 'Set up Date Organiser'}<ArrowUpRight size={16}/></button>
    <p className="setup-secure-note"><LockKeyhole size={14}/> Credentials are submitted only to this site over HTTPS.</p>
  </form>;
}
