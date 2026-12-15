'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowRight, CalendarDays, Check, ChevronLeft, Heart, LoaderCircle, RotateCw, X } from 'lucide-react';
import type { DateCard, Workspace } from '@/lib/domain';
import { addDays, suggestDateCardDay } from '@/lib/rules';
import { dateCardCover } from '@/lib/date-card-covers';
import { normalizeIdeaTitle } from '@/lib/idea-title';
import { DateRangeFields, PlanSizeLabel, PlanTimingFields } from './plan-timing-fields';
import { normalizeDateScale, type DateScale } from '@/lib/date-scale';

type DateCardsProps = {
  workspace: Workspace;
  active: boolean;
  open: boolean;
  busy: boolean;
  actionError: string;
  onOpenChange: (open: boolean) => void;
  onAction: (type: string, payload?: Record<string, unknown>) => Promise<Workspace | null>;
  onRefresh: () => Promise<unknown>;
  onDecisions: () => void;
};

const demoCards = (workspace: Workspace): DateCard[] => [
  ...workspace.ideas.map((idea) => ({
    id: `demo-card-${idea.id}`, title: idea.title, category: idea.category, ideaId: idea.id,
    what: idea.notes || `Make time for ${idea.title.toLocaleLowerCase('en-GB')} together.`,
    fit: 'It is already one of your shared ideas, so it starts with something you both chose.',
    start: 'Pick a day that works, then decide the small details together.',
  })),
  {
    id: 'demo-card-new-picnic', title: 'Pack a picnic and find a quiet view', category: 'Outdoors', ideaId: null,
    what: 'Put together a few favourite snacks and take them somewhere with a view.',
    fit: 'It keeps the plan simple and leaves room to make the day your own.',
    start: 'Choose a spot together and check the weather before you go.',
  },
];

const prettyDateRange = (date: string, days: number) => {
  const start = new Date(`${date}T12:00:00`);
  if (days <= 1) return start.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const end = new Date(`${addDays(date, days - 1)}T12:00:00`);
  return `${start.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}–${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`;
};

const modeSlideMs = 888;
const modeFadeDelayMs = 400;
const modeFadeInMs = 2500;
const modeOpenEasing = 'cubic-bezier(.4,0,.3,1)';
const modeCloseEasing = 'cubic-bezier(.7,0,.6,1)';

export function DateCards({ workspace, active, open, busy, actionError, onOpenChange, onAction, onRefresh, onDecisions }: DateCardsProps) {
  const [demoIndex, setDemoIndex] = useState(0);
  const [demoFurthestIndex, setDemoFurthestIndex] = useState(0);
  const [acceptedDemoTitles, setAcceptedDemoTitles] = useState<Set<string>>(() => new Set());
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const [skipChoiceId, setSkipChoiceId] = useState<string | null>(null);
  const [planCard, setPlanCard] = useState<DateCard | null>(null);
  const [planScale, setPlanScale] = useState<DateScale>('small');
  const [planDuration, setPlanDuration] = useState(1);
  const [dateChoice, setDateChoice] = useState<{ cardId: string; date: string; source: 'manual' | 'open'; durationDays?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingBatch, setLoadingBatch] = useState<'automatic' | 'retry' | null>(null);
  const [fillError, setFillError] = useState('');
  const [waitingForNextLocal, setWaitingForNextLocal] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [displayedCover, setDisplayedCover] = useState<{ id: string; path: string } | null>(null);
  const fillLock = useRef(false);
  const lastFillKey = useRef('');
  const viewerRef = useRef(workspace.viewerId);
  const sectionRef = useRef<HTMLElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const stopModeAnimation = useRef<(() => void) | null>(null);
  const demoDeck = useMemo(() => demoCards(workspace).filter(card => !acceptedDemoTitles.has(normalizeIdeaTitle(card.title))), [acceptedDemoTitles, workspace]);
  const liveDeck = workspace.dateDeck;
  const cards = workspace.mode === 'demo' ? demoDeck : liveDeck?.cards ?? [];
  const index = workspace.mode === 'demo' ? demoIndex : liveDeck?.index ?? -1;
  const current = cards[index] ?? null;
  const deckPending = workspace.mode === 'live' && Boolean(liveDeck?.pending);
  const waitingForNext = workspace.mode === 'live' && (Boolean(liveDeck?.waitingForNext) || waitingForNextLocal);
  const deckUpdating = deckPending || loadingBatch !== null;
  const controlsDisabled = busy || saving || waitingForNext;
  const readyAhead = workspace.mode === 'live' ? liveDeck?.readyAhead ?? (current ? cards.length - index - 1 : 0) : 0;
  const visibleError = waitingForNext ? '' : error ? actionError || error : deckUpdating ? '' : fillError;
  const suggestedDate = current ? suggestDateCardDay(workspace, current) : null;

  useLayoutEffect(() => () => stopModeAnimation.current?.(), [active, open]);

  const toggleDateCards = (event: React.MouseEvent<HTMLButtonElement>) => {
    setError(''); setMessage(''); setSkipChoiceId(null);
    const next = !open;
    const controls = controlsRef.current;
    const animate = controls?.animate && event.detail !== 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = animate ? controls.getBoundingClientRect() : null;
    const shell = controls?.closest('.app-shell');
    const dailyPanel = shell?.querySelector('.daily-suggestion-transition');
    const deckSelector = '.date-card-deck';
    const outgoing = next ? dailyPanel : sectionRef.current?.querySelector(deckSelector);
    const bounds = animate && outgoing ? outgoing.getBoundingClientRect() : null;
    const outgoingOpacity = bounds && outgoing ? getComputedStyle(outgoing).opacity : '1';
    const snapshot = bounds?.width ? outgoing?.cloneNode(true) as HTMLElement | undefined : undefined;

    stopModeAnimation.current?.();
    flushSync(() => onOpenChange(next));
    if (next) window.scrollTo({ top: 0, behavior: 'instant' });
    if (!from || !controls) return;

    const to = controls.getBoundingClientRect();
    const easing = next ? modeOpenEasing : modeCloseEasing;
    const slide = controls.animate(
      [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }],
      { duration: modeSlideMs, easing },
    );
    const incoming = next ? sectionRef.current?.querySelector(deckSelector) : dailyPanel;
    const fadeIn = incoming?.animate([{ opacity: 0 }, { opacity: 1 }], {
      delay: modeFadeDelayMs, duration: modeFadeInMs, easing: modeOpenEasing, fill: 'backwards',
    });

    // Keep only the departing content visible while it fades beneath the live navigation.
    let fadeOut: Animation | undefined;
    if (snapshot && bounds && shell) {
      snapshot.classList.add('date-cards-outgoing');
      snapshot.setAttribute('aria-hidden', 'true');
      snapshot.inert = true;
      snapshot.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
      Object.assign(snapshot.style, { top: `${bounds.top}px`, left: `${bounds.left}px`, width: `${bounds.width}px` });
      shell.append(snapshot);
      fadeOut = snapshot.animate([{ opacity: outgoingOpacity }, { opacity: 0 }], {
        duration: modeSlideMs, easing, fill: 'forwards',
      });
      void fadeOut.finished.then(() => snapshot.remove(), () => snapshot.remove());
    }

    const stop = () => {
      slide.cancel();
      fadeIn?.cancel();
      fadeOut?.cancel();
      snapshot?.remove();
      stopModeAnimation.current = null;
    };
    stopModeAnimation.current = stop;
    void (fadeIn ?? slide).finished.then(() => {
      if (stopModeAnimation.current === stop) stopModeAnimation.current = null;
    }, () => undefined);
  };

  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState === 'visible');
    updateVisibility();
    window.addEventListener('focus', updateVisibility);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => {
      window.removeEventListener('focus', updateVisibility);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (viewerRef.current === workspace.viewerId) return;
    viewerRef.current = workspace.viewerId;
    setDemoIndex(0); setDemoFurthestIndex(0); setAcceptedDemoTitles(new Set()); setRevealedId(null); setPlanCard(null); setMessage(''); setError('');
    setFillError(''); setWaitingForNextLocal(false); lastFillKey.current = '';
    setDisplayedCover(null);
  }, [workspace.viewerId]);

  const begin = useCallback(async (retry = false) => {
    if (workspace.mode !== 'live' || !active || !open || deckPending || fillLock.current) return;
    const fillKey = `${current?.id ?? 'empty'}:${index}:${cards.length}`;
    if (!retry && lastFillKey.current === fillKey) return;
    lastFillKey.current = fillKey;
    fillLock.current = true;
    setLoadingBatch(retry ? 'retry' : 'automatic');
    setFillError('');
    if (retry) setError('');
    try {
      const response = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'fillDateDeck', ...(retry ? { retry: true } : {}) }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setFillError(data?.error || 'Could not load more date cards. Try again.');
        return;
      }
    } catch {
      setFillError('Could not load more date cards. Try again.');
    } finally {
      // Another partner may have advanced or released the shared claim.
      try { await onRefresh(); }
      finally { fillLock.current = false; setLoadingBatch(null); }
    }
  }, [active, cards.length, current?.id, deckPending, index, onRefresh, open, workspace.mode]);

  useEffect(() => {
    if (workspace.mode === 'live' && active && open && pageVisible && !deckPending && !waitingForNext && readyAhead < 5) void begin();
  }, [active, begin, deckPending, open, pageVisible, readyAhead, waitingForNext, workspace.mode]);

  useEffect(() => {
    if (active && open) void onRefresh();
  }, [active, onRefresh, open]);

  useEffect(() => {
    if (!active || !open) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !saving) void onRefresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [active, onRefresh, open, saving]);

  useEffect(() => {
    setRevealedId(null); setPlanCard(null); setSkipChoiceId(null);
    setDateChoice(null);
  }, [current?.id]);

  const currentCover = current
    ? displayedCover?.id === current.id ? displayedCover.path : dateCardCover(current.category, current.title, displayedCover?.path)
    : '';
  useEffect(() => {
    if (active && open && current && displayedCover?.id !== current.id) {
      setDisplayedCover({ id: current.id, path: currentCover });
    }
  }, [active, open, current, currentCover, displayedCover?.id]);

  useEffect(() => {
    if (!active || !open || !current) return;
    const next = cards[index + 1];
    if (!next) return;
    const preload = new Image();
    preload.decoding = 'async';
    preload.src = dateCardCover(next.category, next.title, currentCover);
  }, [active, cards, current, currentCover, index, open]);

  const act = async (type: 'advanceDateDeck' | 'previousDateCard', expectedCardId: string) => {
    if (busy || saving || (waitingForNext && type !== 'previousDateCard')) return;
    setMessage('');
    if (workspace.mode === 'demo') {
      if (type === 'advanceDateDeck') {
        setDemoIndex(index + 1);
        setDemoFurthestIndex(furthest => Math.max(furthest, index + 1));
      } else setDemoIndex(index - 1);
      return;
    }
    setError('');
    if (type === 'advanceDateDeck' && !cards[index + 1]) {
      setWaitingForNextLocal(true);
    }
    try {
      const result = await onAction(type, { expectedCardId });
      if (!result) {
        setError('The shared deck could not be updated. Try again.');
        void onRefresh();
      }
    } finally {
      setWaitingForNextLocal(false);
    }
  };

  const step = () => { if (current) void act('advanceDateDeck', current.id); };
  const requestSkip = () => {
    if (!current || controlsDisabled) return;
    if (current.ideaId) setSkipChoiceId(current.id);
    else step();
  };
  const keepIdeaAndSkip = () => {
    if (!current || skipChoiceId !== current.id) {
      setSkipChoiceId(null);
      setError('This card has changed. Choose an option on the current card.');
      void onRefresh();
      return;
    }
    setSkipChoiceId(null);
    void act('advanceDateDeck', current.id);
  };
  const deleteIdeaAndSkip = async () => {
    if (!current || skipChoiceId !== current.id) {
      setSkipChoiceId(null);
      setError('This card has changed. Choose an option on the current card.');
      void onRefresh();
      return;
    }
    const cardId = current.id;
    setSaving(true); setMessage(''); setError('');
    try {
      const result = await onAction('removeDateCardIdea', { expectedCardId: cardId });
      if (!result) {
        setError('Could not remove this idea. The card may have changed. Try again.');
        void onRefresh();
        return;
      }
      if (workspace.mode === 'demo') {
        const last = Math.max(0, cards.length - 2);
        setDemoIndex(currentIndex => Math.min(currentIndex, last));
        setDemoFurthestIndex(furthest => Math.min(furthest, last));
      }
      setSkipChoiceId(null);
    } finally { setSaving(false); }
  };
  const previousLimit = workspace.mode === 'demo' ? Math.max(0, demoFurthestIndex - 3) : 0;
  const previousCount = Math.max(0, index - previousLimit);
  const canGoPrevious = previousCount > 0;
  const previous = () => {
    const from = current ?? (index === cards.length ? cards.at(-1) : undefined);
    if (from && canGoPrevious) void act('previousDateCard', from.id);
  };
  const planDate = current
    ? dateChoice?.cardId === current.id ? dateChoice.date : suggestedDate ?? ''
    : '';
  const dateChoiceSource = current && dateChoice?.cardId === current.id ? dateChoice.source : suggestedDate ? 'suggested' : null;
  const footerDuration = current ? dateChoice?.cardId === current.id ? dateChoice.durationDays ?? current.durationDays ?? 1 : current.durationDays ?? 1 : 1;
  const removeDemoCard = (card: DateCard) => {
    const title = normalizeIdeaTitle(card.title);
    const lastIndex = Math.max(0, demoDeck.filter(idea => normalizeIdeaTitle(idea.title) !== title).length - 1);
    setAcceptedDemoTitles(titles => new Set(titles).add(title));
    setDemoIndex(Math.min(index, lastIndex));
    setDemoFurthestIndex(furthest => Math.min(lastIndex, Math.max(index, furthest - 1)));
  };
  const saveIdea = async (card: DateCard) => {
    if (controlsDisabled) return;
    setSaving(true); setMessage(''); setError('');
    try {
      const result = await onAction('saveDateCardIdea', { card, sharedDeck: true });
      if (!result) {
        setError('Could not save this idea. Try again.');
        void onRefresh();
        return;
      }
      if (workspace.mode === 'demo') removeDemoCard(card);
      if (result.ideaSaveResult === 'updated') setMessage('Idea updated.');
      else if (result.ideaSaveResult === 'existing') setMessage(card.ideaId ? 'Your idea is up to date.' : 'That idea is already saved.');
      else setMessage('Saved to your ideas.');
    } finally { setSaving(false); }
  };
  const makePlan = async () => {
    if (!planCard || controlsDisabled) return;
    const card = planCard;
    setSaving(true); setMessage(''); setError('');
    try {
      const result = await onAction('makeDateCardPlan', { card, date: planDate || null, scale: normalizeDateScale(card.title, card.what, planScale), durationDays: planDuration, sharedDeck: true, automaticDate: dateChoiceSource === 'suggested' || dateChoiceSource === null });
      if (!result) {
        setError('Could not save this plan. Try again.');
        void onRefresh();
        return;
      }
      if (workspace.mode === 'demo') removeDemoCard(card);
      setMessage('Added to Decisions.');
      onDecisions();
    } finally { setSaving(false); }
  };

  return <section className={`date-cards-section${open ? ' date-cards-open' : ''}`} aria-labelledby="date-cards-title" aria-hidden={!active} hidden={!active} ref={sectionRef}>
    <div className="date-cards-controls" ref={controlsRef}>
      <span className="date-cards-mode-icon" aria-hidden="true"><Heart size={16}/></span>
      <div className="date-cards-mode-copy">
        <h2 id="date-cards-title">Date Cards mode</h2>
        <small>Browse a few ideas and see if one feels right.</small>
      </div>
      <button type="button" className="date-cards-mode-toggle" role="switch" aria-checked={open} aria-label="Date Cards mode" onClick={toggleDateCards}>
        <span className="date-cards-mode-track" aria-hidden="true"><span className="date-cards-mode-knob" /></span>
      </button>
    </div>
    {open && <>
      <div className="date-card-deck" aria-live="polite">
        {waitingForNext ? <div className="date-card-waiting" role="status" aria-live="assertive"><span className="date-card-loader"><LoaderCircle size={24}/></span><strong>Wait for new ideas</strong><span>We’re finding the next date card for your shared deck.</span>{canGoPrevious && <button type="button" disabled={busy || saving} onClick={previous}><ChevronLeft size={17}/>Previous date card</button>}</div>
          : current ? <article className="date-card" aria-labelledby={`date-card-title-${current.id}`}>
          <div className="date-card-cover" style={{ backgroundImage: `linear-gradient(180deg, rgba(24, 18, 31, .18) 0%, rgba(24, 18, 31, .08) 34%, rgba(24, 18, 31, .76) 100%), url("${currentCover}")` }}>
            <div className="date-card-cover-tags"><span className="date-card-category">{current.category}</span><span className={`date-card-origin${current.ideaId ? ' date-card-origin-saved' : ''}`}>{current.ideaId ? 'From your ideas' : 'New idea'}</span></div>
            <button className="date-card-previous-overlay" type="button" disabled={controlsDisabled || !canGoPrevious} aria-label="Previous date card" onClick={previous}><ChevronLeft size={22}/></button>
            {canGoPrevious && <span className="date-card-count-overlay">{previousCount} previous</span>}
            <h3 id={`date-card-title-${current.id}`}>{current.title}</h3>
            <PlanSizeLabel title={current.title} notes={current.what} scale={current.scale} className="date-card-plan-size"/>
          </div>
          <div className="date-card-answers">
            <div><h4>What you’ll do</h4><p>{current.what}</p></div>
            <div><h4>Why it fits</h4><p>{current.fit}</p></div>
            <div><h4>How to start</h4><p>{current.start}</p></div>
          </div>
          {planCard?.id === current.id && <form className="date-card-plan" onSubmit={e => { e.preventDefault(); void makePlan(); }}>
            <PlanTimingFields date={planDate} durationDays={planDuration} scale={planScale} title={current.title} notes={current.what} minDate={workspace.today} onDateChange={date => setDateChoice({ cardId: current.id, date, source: date ? 'manual' : 'open', durationDays: planDuration })} onDurationChange={days => { setPlanDuration(days); setDateChoice({ cardId: current.id, date: planDate, source: planDate ? 'manual' : 'open', durationDays: days }); }} onScaleChange={value => { setPlanScale(value); if (value !== 'large' && planDuration === 1) setPlanDuration(1); }} compact />
            <p className="date-card-plan-summary">{planDate ? `Save this date for ${prettyDateRange(planDate, planDuration)}.` : 'Save this date with the day left open.'}</p>
            <button className="date-card-confirm" type="submit" disabled={controlsDisabled}>{saving ? <LoaderCircle size={15} className="date-card-spin"/> : <Check size={15}/>}Save to Decisions</button>
          </form>}
          <footer className="date-card-actions">
            <button className="date-card-skip" type="button" disabled={controlsDisabled || (workspace.mode === 'demo' && index >= cards.length - 1)} aria-label="Skip this date card" title="Show another card" onClick={requestSkip}><X size={20}/></button>
            <div className="date-card-date-choice">
              <label htmlFor="date-card-footer-day"><CalendarDays size={15}/><span>{dateChoiceSource === 'manual' ? footerDuration > 1 ? 'Chosen dates' : 'Chosen day' : planDate && footerDuration > 1 ? 'Suggested dates' : planDate ? 'Suggested day' : 'Choose a day'}</span></label>
              {(current.durationDays ?? 1) > 1 ? <DateRangeFields startInputId="date-card-footer-day" date={planDate} durationDays={footerDuration} minDate={workspace.today} disabled={controlsDisabled} className="date-card-footer-range" onDateChange={date => setDateChoice({ cardId: current.id, date, source: date ? 'manual' : 'open', durationDays: footerDuration })} onDurationChange={days => setDateChoice({ cardId: current.id, date: planDate, source: planDate ? 'manual' : 'open', durationDays: days })} /> :
                <div className="date-card-date-field"><span>{planDate ? prettyDateRange(planDate, footerDuration) : 'Choose a date'}</span><input id="date-card-footer-day" type="date" min={workspace.today} value={planDate} disabled={controlsDisabled} aria-label="Choose a date for this idea" onInput={event => {
                  const date = event.currentTarget.value;
                  setDateChoice({ cardId: current.id, date, source: date ? 'manual' : 'open', durationDays: footerDuration });
                }} /></div>}
              <button className="date-card-open-date" type="button" disabled={controlsDisabled} onClick={() => current && setDateChoice({ cardId: current.id, date: '', source: 'open', durationDays: footerDuration })}>Leave date open</button>
            </div>
            <button className="date-card-like" type="button" aria-label={revealedId === current.id ? 'Hide date card actions' : 'Show date card actions'} aria-expanded={revealedId === current.id} title="Explore this idea" onClick={() => setRevealedId(revealedId === current.id ? null : current.id)}><Check size={20}/></button>
            {revealedId === current.id && <div className="date-card-choices">
              <button type="button" disabled={controlsDisabled} onClick={() => { setPlanScale(current.scale ?? 'small'); setPlanDuration(footerDuration); setPlanCard(current); }}><CalendarDays size={15}/>Make it a date</button>
              <button type="button" disabled={controlsDisabled} onClick={() => void saveIdea(current)}><Heart size={15}/>{current.ideaId ? 'Update idea' : 'Save it to ideas'}</button>
            </div>}
          </footer>
          {skipChoiceId === current.id && current.ideaId && <div className="date-card-skip-choice" role="group" aria-labelledby={`date-card-skip-title-${current.id}`}>
            <p id={`date-card-skip-title-${current.id}`}>Keep this idea in your shared Ideas?</p>
            <div>
              <button type="button" disabled={controlsDisabled} onClick={keepIdeaAndSkip}>Keep idea</button>
              <button type="button" className="date-card-delete-idea" disabled={controlsDisabled} onClick={() => void deleteIdeaAndSkip()}>Delete idea</button>
              <button type="button" className="date-card-cancel-skip" disabled={controlsDisabled} onClick={() => setSkipChoiceId(null)}>Cancel</button>
            </div>
          </div>}
        </article> : deckUpdating ? <div className="date-card-loading" role="status"><span className="date-card-loader"><LoaderCircle size={22}/></span><strong>Finding a few ideas…</strong><span>Your shared deck is updating.</span></div>
          : visibleError ? <div className="date-card-empty" role="alert"><p>{visibleError}</p><button type="button" onClick={() => void begin(true)}><RotateCw size={15}/>Try again</button></div>
            : <div className="date-card-empty"><h3>You’re all caught up</h3><p>Add ideas or come back later for more date cards.</p><button type="button" onClick={() => void begin(true)}><ArrowRight size={15} />Explore more</button></div>}
      </div>
      {!waitingForNext && !visibleError && (message || (loadingBatch === 'retry' && current)) && <p className="date-cards-message" role="status">{loadingBatch === 'retry' ? 'Getting more date cards…' : message}</p>}
      {visibleError && current && <p className="date-cards-message date-cards-fill-error" role="alert">{visibleError}{(fillError || (error && readyAhead === 0)) && <> <button type="button" disabled={busy} onClick={() => void begin(true)}>Retry</button></>}</p>}
    </>}
  </section>;
}
