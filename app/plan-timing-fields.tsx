'use client';

import { useState } from 'react';
import { getDateSizeOptions, type DateScale } from '@/lib/date-scale';
import { addDays } from '@/lib/rules';

type Props = {
  date: string;
  durationDays: number;
  scale: DateScale;
  minDate?: string;
  onDateChange: (date: string) => void;
  onDurationChange: (days: number) => void;
  onScaleChange: (scale: DateScale) => void;
  compact?: boolean;
  title?: string;
  notes?: string;
};

const sizeLabel = (size: DateScale) => size[0].toLocaleUpperCase() + size.slice(1);

export function PlanSizeLabel({ title, notes = '', scale, className = '' }: { title: string; notes?: string; scale?: DateScale; className?: string }) {
  const options = getDateSizeOptions(title, notes, scale);
  return <span className={className}>Plan size: {options.map(sizeLabel).join(' – ')}</span>;
}

const displayRange = (date: string, durationDays: number) => {
  const start = new Date(`${date}T12:00:00`);
  const startLabel = start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  if (durationDays <= 1) return startLabel;
  const end = new Date(`${addDays(date, durationDays - 1)}T12:00:00`);
  return `${startLabel}–${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

export function DateRangeFields({ date, durationDays, minDate, onDateChange, onDurationChange, disabled = false, className = '', startInputId }: {
  date: string;
  durationDays: number;
  minDate?: string;
  onDateChange: (date: string) => void;
  onDurationChange: (days: number) => void;
  disabled?: boolean;
  className?: string;
  startInputId?: string;
}) {
  const [endDateOpen, setEndDateOpen] = useState(false);
  const endDate = date && durationDays > 1 ? addDays(date, durationDays - 1) : '';
  const changeEnd = (end: string) => {
    if (!date || !end) return;
    const start = new Date(`${date}T12:00:00`);
    const finish = new Date(`${end}T12:00:00`);
    const days = Math.round((finish.getTime() - start.getTime()) / 86400000) + 1;
    if (days >= 1 && days <= 366) onDurationChange(days);
  };

  return <div className={`date-range-fields${className ? ` ${className}` : ''}`}>
    <div className="date-range-start">
      <span className="date-range-caption">Start</span>
      <div className="date-range-date-field">
        <span>{date ? displayRange(date, durationDays) : 'Choose start date'}</span>
        <input id={startInputId} type="date" min={minDate} value={date} disabled={disabled} aria-label="Choose start date" onInput={event => onDateChange(event.currentTarget.value)}/>
      </div>
    </div>
    <label className="date-range-duration"><span>Days</span><input aria-label="Duration in days" type="number" min={1} max={Math.max(366, durationDays)} step={1} value={durationDays} disabled={disabled} onChange={event => { const days = Number(event.target.value); if (Number.isInteger(days) && days >= 1 && days <= Math.max(366, durationDays)) onDurationChange(days); }}/></label>
    <button type="button" className="date-range-end-toggle" aria-expanded={endDateOpen} disabled={disabled || !date} onClick={() => setEndDateOpen(open => !open)}>{endDateOpen ? 'Hide end date' : 'Choose end date'}</button>
    {endDateOpen && date && <label className="date-range-end"><span>End</span><input type="date" min={date} max={addDays(date, Math.max(365, durationDays - 1))} value={endDate} disabled={disabled} aria-label="Choose end date" onInput={event => changeEnd(event.currentTarget.value)}/></label>}
  </div>;
}

export function PlanTimingFields({ date, durationDays, scale, minDate, onDateChange, onDurationChange, onScaleChange, compact = false, title = '', notes = '' }: Props) {
  const sizes = getDateSizeOptions(title, notes, scale);
  const effectiveScale = sizes.includes(scale) ? scale : sizes[0];
  return <div className={`plan-timing-fields${compact ? ' plan-timing-compact' : ''}`}>
    <div className="plan-timing-details">
      <label><span>Scale</span>{sizes.length === 1 ? <output>{sizeLabel(sizes[0])}</output> : <select value={effectiveScale} onChange={event => { const next = event.target.value as DateScale; onScaleChange(next); if (effectiveScale === 'large' && next !== 'large') onDurationChange(1); }}>
      {sizes.map(size => <option key={size} value={size}>{sizeLabel(size)}</option>)}
      </select>}</label>
      <label><span>Duration</span>{effectiveScale === 'large' || durationDays > 1 ? <input aria-label="Duration in days" type="number" min={1} max={Math.max(366, durationDays)} step={1} value={durationDays} onChange={event => { const days = Number(event.target.value); if (Number.isInteger(days) && days >= 1 && days <= Math.max(366, durationDays)) onDurationChange(days); }}/> : <output>1 day</output>}</label>
    </div>
    <label className="plan-timing-date"><span>{durationDays > 1 ? 'Start' : 'Date'}</span><input aria-label={durationDays > 1 ? 'Start date' : 'Date'} type="date" min={minDate} value={date} onInput={event => onDateChange(event.currentTarget.value)}/></label>
    {durationDays > 1 && <label className="plan-timing-end"><span>End date</span><input aria-label="End date" type="date" min={date || minDate} max={date ? addDays(date, Math.max(365, durationDays - 1)) : undefined} value={date ? addDays(date, durationDays - 1) : ''} onInput={event => {
      if (!date || !(event.target as HTMLInputElement).value) return;
      const start = new Date(`${date}T12:00:00`);
      const finish = new Date(`${event.currentTarget.value}T12:00:00`);
      const days = Math.round((finish.getTime() - start.getTime()) / 86400000) + 1;
      if (days >= 1 && days <= Math.max(366, durationDays)) onDurationChange(days);
    }}/></label>}
  </div>;
}
