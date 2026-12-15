'use client';

import { useRef, useState, type PointerEvent } from 'react';
import { Check, ChevronLeft, ChevronRight, Heart, X } from 'lucide-react';
import type { Workspace } from '@/lib/domain';
import { CalendarSubscription } from './calendar-subscription';

const MAX_SELECTION = 366;
const dateISO = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const prettyDate = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', weekday: 'long' });

type Props = {
  mode: Workspace['mode'];
  month: Date;
  onMonthChange: (month: Date) => void;
  ownDates: Set<string>;
  partnerDates: Set<string>;
  plannedDates: ReadonlyMap<string, readonly { id: string; title: string }[]>;
  onOpenPlan: (id: string) => void;
  busy: boolean;
  onToggleSingle: (date: string) => void;
  onCommit: (dates: string[], available: boolean) => Promise<unknown>;
};

export function AvailabilityCalendar({ mode, month, onMonthChange, ownDates, partnerDates, plannedDates, onOpenPlan, busy, onToggleSingle, onCommit }: Props) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [selectionMessage, setSelectionMessage] = useState('');
  const drag = useRef<{ pointerId: number; anchor: string; base: Set<string>; hasMoved: boolean; lastTarget: string } | null>(null);
  const ignoreNextClick = useRef(false);

  const shiftMonth = (amount: number) => onMonthChange(new Date(month.getFullYear(), month.getMonth() + amount, 1));
  const monthLength = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const blanks = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7;
  const visibleDates = Array.from({ length: monthLength }, (_, i) => dateISO(new Date(month.getFullYear(), month.getMonth(), i + 1)));
  const planRuns: { start: number; end: number; row: number; id: string; title: string; lane: number }[] = [];
  const planLane = new Map<string, number>();
  const laneByDate = new Map<string, number>();
  for (const date of visibleDates) for (const plan of plannedDates.get(date) ?? []) {
    if (!planLane.has(plan.id)) planLane.set(plan.id, laneByDate.get(date) ?? 0);
    laneByDate.set(date, (laneByDate.get(date) ?? 0) + 1);
  }
  const visiblePlans = new Map(visibleDates.flatMap(date => plannedDates.get(date) ?? []).map(plan => [plan.id, plan]));
  for (const plan of visiblePlans.values()) {
    let run: typeof planRuns[number] | null = null;
    visibleDates.forEach((date, index) => {
      const hasPlan = (plannedDates.get(date) ?? []).some(item => item.id === plan.id);
      const row = Math.floor((blanks + index) / 7);
      if (!hasPlan) { if (run) planRuns.push(run); run = null; return; }
      if (run && run.row === row && run.end === (blanks + index) % 7) run.end += 1;
      else { if (run) planRuns.push(run); run = { start: (blanks + index) % 7, end: (blanks + index) % 7 + 1, row, id: plan.id, title: plan.title, lane: planLane.get(plan.id) ?? 0 }; }
    });
    if (run) planRuns.push(run);
  }
  const rangedSlots = new Set(planRuns.flatMap(run => run.end - run.start > 1
    ? Array.from({ length: run.end - run.start }, (_, offset) => run.row * 7 + run.start + offset)
    : []));

  const commitRange = (anchor: string, target: string, base: Set<string>) => {
    const low = anchor < target ? anchor : target;
    const high = anchor < target ? target : anchor;
    const range: string[] = [];
    const cursor = new Date(`${low}T12:00:00`);
    const end = new Date(`${high}T12:00:00`);
    while (cursor <= end) {
      range.push(dateISO(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    if (base.size + range.filter(date => !base.has(date)).length > MAX_SELECTION) {
      setSelectionMessage(`You can select up to ${MAX_SELECTION} dates at a time.`);
      return;
    }
    setSelected(new Set([...base, ...range]));
    setSelectionMessage(`${range.length} ${range.length === 1 ? 'date' : 'dates'} selected.`);
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>, date: string) => {
    if (!selecting || busy || !event.isPrimary || event.button !== 0) return;
    drag.current = { pointerId: event.pointerId, anchor: date, base: new Set(selected), hasMoved: false, lastTarget: date };
    ignoreNextClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const updateDragAt = (x: number, y: number) => {
    if (!drag.current) return;
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-calendar-date]')?.dataset.calendarDate;
    if (target && target !== drag.current.lastTarget) {
      if (target !== drag.current.anchor) drag.current.hasMoved = true;
      drag.current.lastTarget = target;
      commitRange(drag.current.anchor, target, drag.current.base);
    }
  };

  const endDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const moved = drag.current.hasMoved;
    if (moved) updateDragAt(event.clientX, event.clientY);
    drag.current = null;
    if (moved) {
      ignoreNextClick.current = true;
      window.setTimeout(() => { ignoreNextClick.current = false; }, 0);
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const cancelDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) {
      if (drag.current.hasMoved) setSelected(new Set(drag.current.base));
      drag.current = null;
    }
  };

  const toggleSelected = (date: string) => {
    const next = new Set(selected);
    if (next.has(date)) next.delete(date);
    else if (next.size < MAX_SELECTION) next.add(date);
    else { setSelectionMessage(`You can select up to ${MAX_SELECTION} dates at a time.`); return; }
    setSelected(next);
    setSelectionMessage(`${next.size} ${next.size === 1 ? 'date' : 'dates'} selected.`);
  };

  const selectVisibleMonth = () => {
    const next = new Set(selected);
    let capped = false;
    for (const date of visibleDates) {
      if (!next.has(date) && next.size === MAX_SELECTION) {
        capped = true;
        break;
      }
      next.add(date);
    }
    setSelected(next);
    setSelectionMessage(capped ? `Selection is limited to ${MAX_SELECTION} dates.` : `${next.size} ${next.size === 1 ? 'date' : 'dates'} selected.`);
  };

  const saveSelection = async (available: boolean) => {
    if (selected.size === 0 || busy) return;
    const result = await onCommit([...selected].sort(), available);
    if (result) {
      setSelected(new Set());
      setSelecting(false);
      setSelectionMessage(`${available ? 'Marked free' : 'Availability cleared'} for the selected dates.`);
    }
  };

  return <div className="calendar-card">
    <div className="calendar-heading">
      <button onClick={() => shiftMonth(-1)} aria-label="Previous month" disabled={busy}><ChevronLeft size={20}/></button>
      <h2>{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
      <button onClick={() => shiftMonth(1)} aria-label="Next month" disabled={busy}><ChevronRight size={20}/></button>
    </div>
    <div className="calendar-mode-row">
      <button type="button" className={`secondary-button small ${selecting ? 'calendar-mode-active' : ''}`} aria-pressed={selecting} disabled={busy} onClick={() => { setSelecting(!selecting); setSelected(new Set()); setSelectionMessage(!selecting ? 'Multiple selection is on. Tap dates or drag across a range.' : 'Multiple selection is off.'); }}>
        {selecting ? 'Done selecting' : 'Select multiple'}
      </button>
      <CalendarSubscription mode={mode}/>
    </div>
    {selecting && <>
      <div className="calendar-selection-tools">
        <button type="button" onClick={selectVisibleMonth} disabled={busy}>Select month</button>
        <button type="button" onClick={() => { setSelected(new Set()); setSelectionMessage('Selection cleared.'); }} disabled={busy || selected.size === 0}>Clear selection</button>
      </div>
      <div className="calendar-bulk-actions">
        <span>{selected.size} selected</span>
        <button type="button" className="primary-button" onClick={() => void saveSelection(true)} disabled={busy || selected.size === 0}><Check size={15}/>Mark free</button>
        <button type="button" className="secondary-button small" onClick={() => void saveSelection(false)} disabled={busy || selected.size === 0}><X size={15}/>Clear days</button>
      </div>
    </>}
    <div className={`calendar-grid ${selecting ? 'calendar-grid-selecting' : ''}`} role="grid" aria-label="Availability calendar" onPointerMove={event => { if (drag.current?.pointerId === event.pointerId) updateDragAt(event.clientX, event.clientY); }}>
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <div className="weekday" key={day}>{day}</div>)}
      {planRuns.map(item => <div className="calendar-plan-mark" key={`${item.id}-${item.row}-${item.start}`}
        style={{ gridColumn: `${item.start + 1} / ${item.end + 1}`, gridRow: `${item.row + 2} / ${item.row + 3}` }}
        data-range={item.end - item.start > 1 || undefined}>
        <button type="button" disabled={selecting} className="calendar-corner-heart" style={{ right: (item.lane % 2) * 13 }}
          title={`Open ${item.title}`} aria-label={`Open plan ${item.title}`} onClick={() => onOpenPlan(item.id)}>
          <Heart size={11} aria-hidden="true"/>
        </button>
      </div>)}
      {Array.from({ length: blanks }, (_, index) => <div className="calendar-blank" key={`blank-${index}`} aria-hidden="true"/>)}
      {visibleDates.map((date, index) => {
        const me = ownDates.has(date);
        const partner = partnerDates.has(date);
        const common = me && partner;
        const staged = selected.has(date);
        const plans = plannedDates.get(date) ?? [];
        const hasPlans = plans.length > 0;
        const plannedLabel = hasPlans ? ` · Planned date: ${plans.map(plan => plan.title).join(', ')}` : '';
        const day = index + 1;
        return <button key={date} type="button" data-calendar-date={date}
          className={`day-button ${me ? 'day-self' : ''} ${partner ? 'day-partner' : ''} ${common ? 'day-common' : ''} ${hasPlans ? 'day-planned' : ''} ${rangedSlots.has(blanks + index) ? 'day-in-plan-range' : ''} ${staged ? 'day-staged' : ''}`}
          disabled={busy}
          aria-pressed={selecting ? staged : me}
          aria-label={`${prettyDate(date)}${me ? ' · you are free' : ''}${partner ? ' · your partner is free' : ''}${plannedLabel}${staged ? ' · selected for bulk update' : ''}`}
          title={hasPlans ? `Planned: ${plans.map(plan => plan.title).join(', ')}` : undefined}
          onClick={() => {
            if (ignoreNextClick.current) { ignoreNextClick.current = false; return; }
            if (busy) return;
            if (selecting) toggleSelected(date);
            else onToggleSingle(date);
          }}
          onPointerDown={event => handlePointerDown(event, date)}
          onPointerUp={endDrag} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
          onKeyDown={event => { if (selecting && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation(); }}
        ><span>{day}</span>{(me || partner) && <i aria-hidden="true"/>}</button>;
      })}
    </div>
    <div className="calendar-hint"><span><span className="hint-dot self"/>{selecting ? 'Tap or drag to select dates' : 'Tap to mark your free days'}</span><span><span className="hint-dot partner"/>Marked by your partner</span></div>
    <p className="calendar-status" role="status" aria-live="polite">{selectionMessage}</p>
  </div>;
}
