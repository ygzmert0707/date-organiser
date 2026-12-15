'use client';

import { Check, Copy, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';

export function CopySetupSql() {
  const [sql, setSql] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/setup/schema', { cache: 'no-store' })
      .then(response => {
        if (!response.ok) throw new Error('Could not load setup SQL.');
        return response.text();
      })
      .then(text => { if (active) setSql(text); })
      .catch(() => { if (active) setStatus('SQL could not be loaded. Open the SQL text link to copy it manually.'); });
    return () => { active = false; };
  }, []);

  async function copySql() {
    if (!sql) return;
    try {
      await navigator.clipboard.writeText(sql);
      setStatus('Setup SQL copied. Paste it into Supabase SQL Editor.');
    } catch {
      setStatus('Copy was blocked. Open the SQL text link and copy it manually.');
    }
  }

  return <div className="setup-guide-sql-actions">
    <button type="button" className="secondary-button setup-guide-copy" onClick={copySql} disabled={!sql}>
      {status.startsWith('Setup SQL copied') ? <Check size={14}/> : <Copy size={14}/>}
      {sql ? (status.startsWith('Setup SQL copied') ? 'Copied' : 'Copy setup SQL') : 'Loading SQL…'}
    </button>
    <a href="/api/setup/schema" target="_blank" rel="noreferrer">Open SQL text for manual copy <ExternalLink size={12}/></a>
    <span className="setup-guide-sql-status" role="status" aria-live="polite">{status}</span>
  </div>;
}
