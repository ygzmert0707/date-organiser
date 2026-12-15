'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarPlus, Check, Copy, Link2, LoaderCircle, Shield, X } from 'lucide-react';

type Props = { mode: 'demo' | 'live' };
type RequestState = 'idle' | 'loading' | 'creating' | 'revoking';

const APPLE_GUIDE = 'https://support.apple.com/en-gb/guide/iphone/iph3d1110d4/ios';
const GOOGLE_GUIDE = 'https://support.google.com/calendar/answer/37100?hl=en-GB';

export function CalendarSubscription({ mode }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<RequestState>('idle');
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  async function openDialog() {
    setOpen(true);
    setError('');
    setCopyStatus('');
    if (mode !== 'live') return;
    setState('loading');
    try {
      const response = await fetch('/api/calendar/subscription', { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Could not check your calendar link. Please try again.');
      setUrl(typeof data?.url === 'string' && data.url.startsWith('https://') ? data.url : null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not check your calendar link. Please try again.');
    } finally {
      setState('idle');
    }
  }

  async function createLink() {
    setState('creating');
    setError('');
    try {
      const response = await fetch('/api/calendar/subscription', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Could not create your calendar link. Please try again.');
      if (typeof data?.url !== 'string' || !data.url.startsWith('https://')) throw new Error('The service did not return a valid secure calendar link.');
      setUrl(data.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create your calendar link. Please try again.');
    } finally {
      setState('idle');
    }
  }

  async function revokeLink() {
    setState('revoking');
    setError('');
    try {
      const response = await fetch('/api/calendar/subscription', { method: 'DELETE' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Could not disconnect your calendar. Please try again.');
      setUrl(null);
      setCopyStatus('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not disconnect your calendar. Please try again.');
    } finally {
      setState('idle');
    }
  }

  async function copyLink() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus('Calendar link copied.');
    } catch {
      setCopyStatus('Copy is unavailable here. Select the link and copy it instead.');
    }
  }

  return <>
    <button type="button" className="calendar-subscribe-trigger" onClick={() => void openDialog()}>
      <CalendarPlus size={16} aria-hidden="true"/><span>Subscribe to calendar</span>
    </button>
    <dialog ref={dialogRef} className="calendar-subscription-dialog" aria-labelledby="calendar-subscription-title" onCancel={() => setOpen(false)} onClose={() => setOpen(false)}>
      <div className="calendar-subscription-heading">
        <h2 id="calendar-subscription-title">Subscribe to your dates</h2>
        <button type="button" aria-label="Close calendar subscription" onClick={() => setOpen(false)}><X size={19}/></button>
      </div>
      {mode === 'demo' ? <div className="calendar-subscription-content">
        <p className="calendar-subscription-status" role="status">Open your connected account to create a calendar subscription.</p>
      </div> : <div className="calendar-subscription-content">
        <p>Your dated decisions appear as all-day events. The link includes plan names and dates. Your calendar app controls when changes appear.</p>
        <div className="calendar-link-panel">
          {state === 'loading' ? <p className="calendar-subscription-status" role="status"><LoaderCircle size={15} className="calendar-subscription-spin" aria-hidden="true"/>Checking your calendar link…</p>
          : url ? <>
            <label htmlFor="calendar-subscription-url">Your private calendar link</label>
            <div className="calendar-link-field"><input id="calendar-subscription-url" type="url" readOnly value={url} onFocus={event => event.currentTarget.select()} aria-describedby="calendar-link-privacy"/><button type="button" className="calendar-copy-button" onClick={() => void copyLink()}><Copy size={14} aria-hidden="true"/>Copy</button></div>
            <p id="calendar-link-privacy" className="calendar-link-privacy"><Shield size={14} aria-hidden="true"/>Only someone who has this link can view the calendar. Keep it private.</p>
            <div className="calendar-subscription-actions"><button type="button" className="calendar-disconnect-button" disabled={state !== 'idle'} onClick={() => void revokeLink()}>{state === 'revoking' ? 'Disconnecting…' : 'Disconnect calendar'}</button></div>
          </> : state === 'idle' ? <>
            <p className="calendar-subscription-status" role="status">No calendar link has been created yet.</p>
            <button type="button" className="primary-button calendar-create-button" disabled={state !== 'idle'} onClick={() => void createLink()}><Link2 size={15} aria-hidden="true"/>Create private calendar link</button>
          </> : <p className="calendar-subscription-status" role="status"><LoaderCircle size={15} className="calendar-subscription-spin" aria-hidden="true"/>{state === 'creating' ? 'Creating your calendar link…' : 'Disconnecting your calendar…'}</p>}
        </div>
        {copyStatus && <p className="calendar-copy-status" role="status" aria-live="polite">{copyStatus}</p>}
        {url && <div className="calendar-subscription-guides">
          <h3>Add it to your calendar app</h3>
          <ol>
            <li>On <strong>iPhone</strong>, open Calendar &gt; Calendars &gt; Add Calendar &gt; Add Subscription Calendar and paste the link. <a href={APPLE_GUIDE} target="_blank" rel="noreferrer">Apple’s guide</a></li>
            <li>For <strong>Android</strong>, open Google Calendar on a computer and choose Other calendars &gt; + &gt; From URL. Paste the link, then use the same Google account on your phone. <a href={GOOGLE_GUIDE} target="_blank" rel="noreferrer">Google’s guide</a></li>
          </ol>
        </div>}
        {error && <p className="calendar-subscription-error" role="alert">{error}</p>}
      </div>}
      <div className="calendar-subscription-footer"><button type="button" className="primary-button" onClick={() => setOpen(false)}><Check size={15} aria-hidden="true"/>Done</button></div>
    </dialog>
  </>;
}
