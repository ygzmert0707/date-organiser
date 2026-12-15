'use client';

import { Heart } from 'lucide-react';
import { useEffect, useState } from 'react';

const heartbeatIntervalMs = 7_000;
const requestTimeoutMs = 7_000;
const staleStatusMs = 21_000;
const idleAfterMs = 30_000;

export function PartnerPresence() {
  const [online, setOnline] = useState(false);

  useEffect(() => {
    let request: AbortController | null = null;
    let lastAttempt = 0;
    let lastSuccess = 0;
    let lastInteraction = Date.now();
    let disposed = false;

    const reportActivity = async () => {
      const now = Date.now();
      if (disposed || document.hidden || request || now - lastAttempt < 1_000) return;
      lastAttempt = now;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
      try {
        const response = await fetch('/api/workspace', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'heartbeat', active: now - lastInteraction < idleAfterMs }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Could not check partner status.');
        const state = await response.json();
        if (typeof state?.partnerOnline !== 'boolean') throw new Error('Invalid partner status.');
        if (!disposed) {
          lastSuccess = Date.now();
          setOnline(state.partnerOnline);
        }
      } catch {
        if (!disposed && Date.now() - lastSuccess >= staleStatusMs) setOnline(false);
      } finally {
        window.clearTimeout(timeout);
        request = null;
      }
    };

    const markActive = () => {
      const wasIdle = Date.now() - lastInteraction >= idleAfterMs;
      lastInteraction = Date.now();
      if (wasIdle) void reportActivity();
    };
    const onVisible = () => {
      if (document.hidden) {
        lastInteraction = 0;
        return;
      }
      markActive();
      void reportActivity();
    };
    void reportActivity();
    const timer = window.setInterval(reportActivity, heartbeatIntervalMs);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('pointerdown', markActive);
    window.addEventListener('keydown', markActive);
    window.addEventListener('scroll', markActive, true);
    window.addEventListener('online', reportActivity);
    return () => {
      disposed = true;
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('pointerdown', markActive);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('scroll', markActive, true);
      window.removeEventListener('online', reportActivity);
    };
  }, []);

  return <span className={`partner-presence${online ? ' partner-presence-online' : ''}`} role="status" title={online ? 'Partner online' : 'Partner offline'}>
    <Heart size={17} aria-hidden="true" />
    <span className={online ? undefined : 'partner-presence-hidden'}>{online ? 'Partner online' : 'Partner offline'}</span>
  </span>;
}
