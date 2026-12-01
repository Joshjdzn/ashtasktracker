// RFC 5545 at the edges (Google Calendar, ICS): a schedule rule as an RRULE
// and back. Only what the rule model can say travels; times go in DTSTART (or
// BYHOUR/BYMINUTE when every time shares its minute). "Clamp" months, which
// RFC 5545 doesn't have, are written as BYMONTHDAY=28,…,N;BYSETPOS=-1, and
// the 31st as BYMONTHDAY=-1, so other calendars show the same days.

import { parts, type CivilDate } from '../time/civil';
import { DEFAULT_SPEC, type RuleSpec, WEEKDAY_CODES } from './rule';

const compact = (d: CivilDate) => d.replace(/-/g, '');

/** A rule RFC 5545 can't say the same way (it would mean different days elsewhere). */
export class InexpressibleRule extends Error {}

export function toRRule(s: RuleSpec, weekStart: number): string {
  if (s.mode !== 'schedule' || !s.freq) throw new Error('only schedule rules have an RRULE');
  const p: string[] = [`FREQ=${s.freq.toUpperCase()}`];
  if (s.interval !== 1) p.push(`INTERVAL=${s.interval}`);
  if (s.count) p.push(`COUNT=${s.count}`);
  if (s.endDate) p.push(`UNTIL=${compact(s.endDate)}`);
  if (s.byMonth.length) p.push(`BYMONTH=${s.byMonth.join(',')}`);
  let monthDays = s.byMonthDay;
  let setPos = s.bySetPos;
  const monthlyish = s.freq === 'monthly' || s.freq === 'yearly';
  const start = parts(s.startDate);
  // a rule on the start date's own day: say the day, so late days are explicit
  if (monthlyish && !monthDays.length && !s.byWeekday.length && start.d > 28) {
    monthDays = [start.d];
    if (s.freq === 'yearly' && !s.byMonth.length) p.push(`BYMONTH=${start.m}`);
  }
  const late = monthlyish && monthDays.some((d) => d > 28);
  if (late && s.overflow === 'clamp') {
    if (monthDays.length !== 1 || s.byWeekday.length || setPos.length) throw new InexpressibleRule('“or the last day of shorter months” only travels for a single day of the month');
    const d = monthDays[0]!;
    if (d === 31) monthDays = [-1];
    else { monthDays = Array.from({ length: d - 27 }, (_, i) => 28 + i); setPos = [-1]; }
  }
  if (monthDays.length) p.push(`BYMONTHDAY=${monthDays.join(',')}`);
  if (s.byWeekday.length) p.push(`BYDAY=${s.byWeekday.join(',')}`);
  if (setPos.length) p.push(`BYSETPOS=${setPos.join(',')}`);
  const mins = new Set(s.times.map((t) => t.at.slice(3)));
  if (s.times.length > 1 && mins.size === 1) {
    p.push(`BYHOUR=${s.times.map((t) => Number(t.at.slice(0, 2))).join(',')}`, `BYMINUTE=${Number([...mins][0])}`);
  }
  if (s.freq === 'weekly' && s.interval > 1) p.push(`WKST=${WEEKDAY_CODES[weekStart]}`);
  return p.join(';');
}

/** An RRULE (and its DTSTART date/time) as a rule; throws on what the model can't say. */
export function fromRRule(rrule: string, start: { date: CivilDate; time: string | null }): RuleSpec {
  const kv = Object.fromEntries(rrule.replace(/^RRULE:/i, '').split(';').filter(Boolean).map((x) => x.split('=') as [string, string]).map(([k, v]) => [k.toUpperCase(), v]));
  const freq = kv.FREQ?.toLowerCase();
  if (freq !== 'daily' && freq !== 'weekly' && freq !== 'monthly' && freq !== 'yearly') throw new Error(`unsupported FREQ ${kv.FREQ}`);
  const nums = (v: string | undefined) => (v ? v.split(',').map(Number) : []);
  const s: RuleSpec = { ...DEFAULT_SPEC, startDate: start.date, freq, interval: kv.INTERVAL ? Number(kv.INTERVAL) : 1 };
  s.count = kv.COUNT ? Number(kv.COUNT) : null;
  if (kv.UNTIL) { const u = kv.UNTIL.slice(0, 8); s.endDate = `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`; }
  s.byMonth = nums(kv.BYMONTH);
  s.byMonthDay = nums(kv.BYMONTHDAY);
  s.byWeekday = kv.BYDAY ? kv.BYDAY.split(',') : [];
  s.bySetPos = nums(kv.BYSETPOS);
  // undo the clamp encoding
  const md = s.byMonthDay;
  if (s.bySetPos.length === 1 && s.bySetPos[0] === -1 && md.length > 1 && md[0] === 28 && md.every((d, i) => d === 28 + i) && !s.byWeekday.length) {
    s.byMonthDay = [md[md.length - 1]!]; s.bySetPos = []; s.overflow = 'clamp';
  } else if (md.length === 1 && md[0] === -1 && (freq === 'monthly' || freq === 'yearly') && parts(start.date).d === 31) {
    s.byMonthDay = [31]; s.overflow = 'clamp';
  } else if (md.some((d) => d > 28)) {
    s.overflow = 'skip'; // RFC 5545: a month without that day has none
  } else if (!md.length && !s.byWeekday.length && (freq === 'monthly' || freq === 'yearly') && parts(start.date).d > 28) {
    s.overflow = 'skip'; // RFC 5545 skips months without the start date's day
  }
  const hours = nums(kv.BYHOUR), minute = kv.BYMINUTE ? Number(kv.BYMINUTE.split(',')[0]) : 0;
  if (hours.length) s.times = hours.map((h) => ({ at: `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }));
  else if (start.time) s.times = [{ at: start.time }];
  return s;
}
