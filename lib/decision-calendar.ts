export type DateCalendarEvent = {
  id: string;
  title: string;
  date: string | null;
  durationDays?: number;
  sequence?: number;
  createdAt: string;
  updatedAt?: string;
};

const CRLF = '\r\n';
const FALLBACK_TIMESTAMP = '19700101T000000Z';
const encoder = new TextEncoder();

function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1];
}

function addDays(date: string, days: number): string | null {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(0);
  value.setUTCHours(0, 0, 0, 0);
  value.setUTCFullYear(year, month - 1, day + days);
  const endYear = value.getUTCFullYear();
  if (!Number.isFinite(endYear) || endYear < 1 || endYear > 9999) return null;
  return `${String(endYear).padStart(4, '0')}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
}

function utcTimestamp(value: string | undefined): string | null {
  if (!value) return null;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  const iso = new Date(milliseconds).toISOString();
  return `${iso.slice(0, 19).replace(/[-:]/g, '')}Z`;
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/** Fold a content line without splitting Unicode code points; continuation space counts as an octet. */
function foldLine(line: string): string {
  let output = '';
  let current = '';
  let octets = 0;

  for (const character of line) {
    const size = encoder.encode(character).length;
    if (octets + size > 75) {
      output += current + CRLF + ' ';
      current = '';
      octets = 1;
    }
    current += character;
    octets += size;
  }

  return output + current;
}

function stableUid(id: string): string {
  const bytes = encoder.encode(id);
  const encoded = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${encoded || '00'}@date-organiser.local`;
}

function renderEvent(event: DateCalendarEvent): string[] | null {
  if (!event.date || !isValidDateOnly(event.date)) return null;
  const duration = Number.isInteger(event.durationDays) && (event.durationDays ?? 0) > 0
    ? event.durationDays!
    : 1;
  const endDate = addDays(event.date, duration);
  if (!endDate) return null;

  const created = utcTimestamp(event.createdAt);
  const updated = utcTimestamp(event.updatedAt);
  const stamp = updated ?? created ?? FALLBACK_TIMESTAMP;
  const sequence = Math.min(2_147_483_647, Math.max(0, Number.isSafeInteger(event.sequence) ? event.sequence! : 0));
  const lines = [
    'BEGIN:VEVENT',
    `UID:${stableUid(event.id)}`,
    `DTSTAMP:${stamp}`,
    `SEQUENCE:${sequence}`,
    `DTSTART;VALUE=DATE:${event.date.replace(/-/g, '')}`,
    `DTEND;VALUE=DATE:${endDate.replace(/-/g, '')}`,
  ];
  if (updated) lines.push(`LAST-MODIFIED:${updated}`);
  lines.push(`SUMMARY:${escapeText(event.title)}`, 'END:VEVENT');
  return lines;
}

/** Render scoped decisions as a read-only RFC 5545 all-day calendar. */
export function renderDecisionCalendar(events: DateCalendarEvent[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Date Organiser//Decided Dates//EN',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Date Organiser',
    ...events.flatMap(event => renderEvent(event) ?? []),
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join(CRLF) + CRLF;
}
