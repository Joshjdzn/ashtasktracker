// A rule in plain English (docs/recurrence.md §16): "Every day at 10 AM and
// 10 PM", "Every other week on Monday and Thursday", "Monthly on the last
// weekday", "3 times a week, aim for 4", "90 days after it's done".
// The routine editor shows it live, beside the next few occurrences.

import { parts } from '../time/civil';
import { type RuleSpec, WEEKDAY_CODES, WEEKDAY_SPEC } from './rule';

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}
const ORD_WORD: Record<number, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', [-1]: 'last', [-2]: 'second-to-last' };

export function listJoin(xs: string[]): string {
  if (xs.length <= 1) return xs[0] ?? '';
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

export function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  if (h === 12 && m === 0) return 'noon';
  if (h === 0 && m === 0) return 'midnight';
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

const WEEKDAYS_MF = ['MO', 'TU', 'WE', 'TH', 'FR'];
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const dayName = (code: string) => DAY_NAMES[WEEKDAY_CODES.indexOf(code as (typeof WEEKDAY_CODES)[number])]!;

function weekdayPhrase(spec: string): string {
  const m = WEEKDAY_SPEC.exec(spec)!;
  return m[1] ? `${ORD_WORD[Number(m[1])] ?? ordinal(Number(m[1]))} ${dayName(m[2]!)}` : dayName(m[2]!);
}

function monthDayPhrase(n: number): string {
  if (n === -1) return 'the last day';
  if (n < 0) return `${ordinal(-n)}-to-last day`;
  return `the ${ordinal(n)}`;
}

export function measurePhrase(s: Pick<RuleSpec, 'measure' | 'target' | 'unit' | 'stretch'>): string {
  if (s.measure === 'check' || !s.target) return '';
  const aim = s.stretch && s.stretch > s.target ? `, aim for ${s.stretch}` : '';
  if (s.measure === 'duration') return `${s.target} min${aim}`;
  if (s.measure === 'quantity') return `${s.target} ${s.unit ?? ''}${aim}`.trim();
  return `${s.target} time${s.target === 1 ? '' : 's'}${aim}`;
}

function every(n: number, unit: string): string {
  if (n === 1) return `every ${unit}`;
  if (n === 2) return `every other ${unit}`;
  return `every ${n} ${unit}s`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function describe(s: RuleSpec): string {
  if (s.mode === 'goal') {
    const period = s.goalPeriod ?? 'week';
    if (s.measure === 'duration') return `${s.target} minutes a ${period}${s.stretch ? `, aim for ${s.stretch}` : ''}`;
    if (s.measure === 'quantity') return `${s.target} ${s.unit ?? ''} a ${period}${s.stretch ? `, aim for ${s.stretch}` : ''}`.replace(/\s+/g, ' ');
    return `${s.target} time${s.target === 1 ? '' : 's'} a ${period}${s.stretch ? `, aim for ${s.stretch}` : ''}`;
  }
  if (s.mode === 'after_completion') {
    const unit = s.afterUnit ?? 'day', n = s.afterInterval ?? 1;
    const span = `${n} ${unit}${n === 1 ? '' : 's'}`;
    const base = s.afterAnchor === 'due' ? `Every ${span} from when it was due` : `${cap(span)} after it’s done`;
    return `${base}${s.afterAt ? `, at ${clock12(s.afterAt)}` : ''}`;
  }
  let head = '';
  const wd = s.byWeekday;
  const start = parts(s.startDate);
  switch (s.freq) {
    case 'daily':
      if (wd.length && sameSet(wd, WEEKDAYS_MF) && s.interval === 1) head = 'every weekday';
      else if (wd.length && sameSet(wd, ['SA', 'SU']) && s.interval === 1) head = 'every weekend day';
      else if (wd.length && s.interval === 1) head = `every ${listJoin(wd.map(dayName))}`;
      else head = every(s.interval, 'day');
      break;
    case 'weekly': {
      const days = wd.length ? wd : [WEEKDAY_CODES[new Date(Date.UTC(start.y, start.m - 1, start.d)).getUTCDay()]!];
      if (sameSet(days, WEEKDAYS_MF) && s.interval === 1 && !s.bySetPos.length) head = 'every weekday';
      else if (sameSet(days, ['SA', 'SU']) && s.interval === 1 && !s.bySetPos.length) head = 'every weekend';
      else if (s.interval === 1) head = `every ${listJoin(days.map(dayName))}`;
      else head = `${every(s.interval, 'week')} on ${listJoin(days.map(dayName))}`;
      break;
    }
    case 'monthly': {
      let on: string;
      if (wd.length && sameSet(wd, WEEKDAYS_MF) && s.bySetPos.length === 1) on = `the ${s.bySetPos[0] === -1 ? 'last' : ORD_WORD[s.bySetPos[0]!] ?? ordinal(s.bySetPos[0]!)} weekday`;
      else if (wd.length) on = `the ${listJoin(wd.map(weekdayPhrase))}`;
      else if (s.byMonthDay.length) on = listJoin(s.byMonthDay.map(monthDayPhrase));
      else on = monthDayPhrase(start.d);
      head = `${s.interval === 1 ? 'monthly' : every(s.interval, 'month')} on ${on}`;
      if (s.overflow === 'clamp' && (s.byMonthDay.some((d) => d > 28) || (!s.byMonthDay.length && !wd.length && start.d > 28))) head += ' (or the last day of shorter months)';
      if (s.overflow === 'skip' && (s.byMonthDay.some((d) => d > 28) || (!s.byMonthDay.length && !wd.length && start.d > 28))) head += ' (skipping months without one)';
      break;
    }
    case 'yearly': {
      const months = s.byMonth.length ? s.byMonth : [start.m];
      const day = s.byMonthDay.length ? s.byMonthDay[0]! : start.d;
      const on = wd.length ? `the ${listJoin(wd.map(weekdayPhrase))} of ${listJoin(months.map((m) => MONTH_NAMES[m - 1]!))}`
        : listJoin(months.map((m) => `${MONTH_NAMES[m - 1]} ${day}`));
      head = `${s.interval === 1 ? 'every year' : every(s.interval, 'year')} on ${on}`;
      if (months.includes(2) && day === 29 && !wd.length) head += s.overflow === 'clamp' ? ' (February 28 in other years)' : ' (leap years only)';
      break;
    }
    default: head = 'repeats';
  }
  let out = cap(head);
  if (s.times.length) out += ` at ${listJoin([...s.times].sort((a, b) => a.at.localeCompare(b.at)).map((t) => clock12(t.at)))}`;
  else if (s.untimedWindow === 'flex' && (s.windowBeforeDays || s.windowAfterDays)) out += `, give or take ${s.windowBeforeDays === s.windowAfterDays ? `${s.windowBeforeDays} days` : `${s.windowBeforeDays} days before or ${s.windowAfterDays} after`}`;
  else if (s.untimedWindow === 'week') out += ', any day that week';
  else if (s.untimedWindow === 'month') out += ', any day that month';
  const m = measurePhrase(s);
  if (m) out += ` · ${m}`;
  if (s.deadlineDays) out += ` · due ${s.deadlineDays} day${s.deadlineDays === 1 ? '' : 's'} later`;
  if (s.count) out += ` · ${s.count} time${s.count === 1 ? '' : 's'}`;
  if (s.endDate) out += ` · until ${shortDate(s.endDate)}`;
  return out;
}

export function shortDate(d: string): string {
  const { y, m, d: dd } = parts(d);
  return `${MONTH_NAMES[m - 1]!.slice(0, 3)} ${dd}, ${y}`;
}
