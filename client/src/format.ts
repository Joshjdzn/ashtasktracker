// How dates, times and sizes read in the app. Ecosystem convention: dates
// M/D/YYYY, times with their zone ("3:05 PM ET").

import { zoneAbbr } from '../../shared/time/zone';
import { parts } from '../../shared/time/civil';
import { logicalDate } from '../../shared/time/logicalday';

/** The day (your logical day, rolling over at your rollover time) an instant falls on: for "today", "yesterday" labels. */
export const dayOfInstant = (at: string | Date, day: { tz: string; rollover: string }) => logicalDate(new Date(at), day.tz, day.rollover);

/** "Tuesday, December 1" for a civil date. */
export function longDate(date: string): string {
  const { y, m, d } = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** "3:05 PM ET" for an instant, in a zone. */
export function clock(at: Date | string, zone: string): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  return `${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone })} ${zoneAbbr(zone, d)}`;
}

/** "12/1/2026, 3:05 PM ET" for an instant, in a zone. */
export function stamp(at: string, zone: string): string {
  const d = new Date(at);
  return `${d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: zone })}, ${clock(d, zone)}`;
}

export function ago(at: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "Chrome on Mac" from a user agent, good enough to recognise your own devices. */
export function deviceName(ua: string): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '·';

// ── task dates ────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayDiff(a: string, b: string): number {
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pa.y, pa.m - 1, pa.d) - Date.UTC(pb.y, pb.m - 1, pb.d)) / 86_400_000);
}

/** "Today", "Tomorrow", "Yesterday", "Fri" (this week), "Dec 12", "Dec 12, 2027". */
export function dayLabel(date: string, today: string): string {
  const diff = dayDiff(date, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const { y, m, d } = parts(date);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (diff > 1 && diff < 7) return DAYS[wd]!;
  return `${MONTHS[m - 1]} ${d}${y !== parts(today).y ? `, ${y}` : ''}`;
}

/** dayLabel mid-sentence: "due tomorrow", but "due Fri" and "due Nov 28". */
export function dayInline(date: string, today: string): string {
  const label = dayLabel(date, today);
  return Math.abs(dayDiff(date, today)) <= 1 ? label.toLowerCase() : label;
}

/** "Tomorrow", "Friday, Dec 12" — for headings. */
export function dayHeading(date: string, today: string): string {
  const diff = dayDiff(date, today);
  const { y, m, d } = parts(date);
  const wd = DAYS_LONG[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
  const rest = `${MONTHS[m - 1]} ${d}${y !== parts(today).y ? `, ${y}` : ''}`;
  if (diff === 0) return `Today · ${wd}, ${rest}`;
  if (diff === 1) return `Tomorrow · ${wd}, ${rest}`;
  return `${wd}, ${rest}`;
}

/** "3 PM", "3:30 PM" */
export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Fri 3 PM", "Today", "Dec 12" */
export function whenLabel(date: string, time: string | null, today: string): string {
  return time ? `${dayLabel(date, today)} ${timeLabel(time)}` : dayLabel(date, today);
}

/** whenLabel mid-sentence: "due today 3 PM", "due Fri 3 PM". */
export function whenInline(date: string, time: string | null, today: string): string {
  return time ? `${dayInline(date, today)} ${timeLabel(time)}` : dayInline(date, today);
}

export function minutesLabel(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "Sun, Dec 6" — for ranges and tight spaces. */
export function shortDay(date: string): string {
  const { y, m, d } = parts(date);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${MONTHS[m - 1]} ${d}`;
}
