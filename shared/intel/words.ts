// Plain words for the explanations in shared/intel/: lengths of time, days and
// times, counts. Short, and the same on the device and in a notification.

import { addDays, daysBetween, parts, weekdayOf } from '../time/civil';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 45 min · 2 h · 1 h 20 */
export function mins(n: number): string {
  const m = Math.max(0, Math.round(n));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r}` : `${h} h`;
}

/** today · tomorrow · yesterday · Fri · Mon, Dec 14 */
export function dayWord(date: string, today: string): string {
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  if (date === addDays(today, -1)) return 'yesterday';
  const n = daysBetween(today, date);
  if (n > 0 && n < 7) return WEEKDAY[weekdayOf(date)]!;
  const { m, d } = parts(date);
  return `${WEEKDAY[weekdayOf(date)]}, ${MONTH[m - 1]} ${d}`;
}

/** 9 AM · 2:30 PM, from minutes of the day or 'HH:MM' */
export function clockWord(at: number | string): string {
  const total = typeof at === 'number' ? at : Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));
  const h = Math.floor(total / 60) % 24, m = total % 60;
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** 'HH:MM' from minutes of the day */
export const wall = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** “Call the plumber” (shortened) */
export const quoted = (s: string, max = 48) => `“${s.length > max ? `${s.slice(0, max - 2)}…` : s}”`;

/** a, b and c */
export function list(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
