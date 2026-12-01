// Typing a schedule the way you'd say it (docs/recurrence.md §16):
//   "every day at 10am and 10pm"        "every weekday at 9"
//   "every other week on mon and thu"   "every 2nd tuesday"   "monthly on the 15th"
//   "on the last day of the month"      "every year on feb 29"
//   "3 times a week, aim for 4"         "150 min a week"      "8 glasses a day"
//   "90 days after done"                "until mar 1"         "for 10 times"
// The editor shows what was understood (and the next occurrences) before saving.

import { addDays, isRealDate, type CivilDate } from '../time/civil';
import { parseCapture } from '../capture/parse';
import { DEFAULT_SPEC, type RuleSpec, type SlotTime } from './rule';

export interface ParseCtx { today: CivilDate; now: string; weekStart: number }
export interface Parsed { spec: RuleSpec; understood: string[]; ok: boolean }

const DAY = '(mon|tue|wed|thu|fri|sat|sun)[a-z]*';
const CODE: Record<string, string> = { mon: 'MO', tue: 'TU', wed: 'WE', thu: 'TH', fri: 'FR', sat: 'SA', sun: 'SU' };
const ORD: Record<string, number> = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, last: -1 };
const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const PART: Record<string, string> = { morning: '09:00', noon: '12:00', afternoon: '14:00', evening: '19:00', night: '21:00', midnight: '00:00' };
const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?|noon|midnight';

function toTime(h: string, m: string | undefined, ap: string | undefined): string | null {
  let hh = Number(h);
  const mm = m ? Number(m) : 0;
  if (hh > 23 || mm > 59) return null;
  const p = ap?.replace(/\./g, '');
  if (p === 'pm' && hh < 12) hh += 12;
  if (p === 'am' && hh === 12) hh = 0;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function timesIn(fragment: string): string[] {
  const out: string[] = [];
  for (const m of fragment.matchAll(new RegExp(TIME, 'g'))) {
    if (m[0] === 'noon') out.push('12:00');
    else if (m[0] === 'midnight') out.push('00:00');
    else if (m[1]) { const t = toTime(m[1], m[2], m[3]); if (t) out.push(t); }
  }
  return out;
}

function dateIn(fragment: string, ctx: ParseCtx): CivilDate | null {
  const iso = /\d{4}-\d{2}-\d{2}/.exec(fragment);
  if (iso && isRealDate(iso[0])) return iso[0];
  const p = parseCapture(`on ${fragment}`, { today: ctx.today, now: ctx.now, weekStart: ctx.weekStart, projects: [], areas: [], people: [] });
  return p.scheduled?.date ?? p.deadline?.date ?? p.available?.date ?? null;
}

export function parseRecurrence(input: string, ctx: ParseCtx, base: Partial<RuleSpec> = {}): Parsed {
  let t = ` ${input.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim()} `;
  const s: RuleSpec = { ...DEFAULT_SPEC, startDate: ctx.today, ...base };
  const understood: string[] = [];
  let schedule = false;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(t);
    if (!m) return false;
    fn(m);
    understood.push(m[0].trim());
    t = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length);
    return true;
  };

  // bounds first, so their dates aren't read as the schedule
  take(/\b(?:until|through|till|ending)\s+([a-z0-9/ -]+?)(?=\s+(?:at|from|starting|for)\b|$|\s*,)/, (m) => { s.endDate = dateIn(m[1]!, ctx); });
  take(/\b(?:from|starting(?: on)?|beginning)\s+([a-z0-9/ -]+?)(?=\s+(?:at|until|for)\b|$|\s*,)/, (m) => { const d = dateIn(m[1]!, ctx); if (d) s.startDate = d; });
  take(/\bfor\s+(\d+)\s+times\b|\b(\d+)\s+times\s+(?:total|in all)\b/, (m) => { s.count = Number(m[1] ?? m[2]); });

  // after completion
  if (take(/\b(\d+|a|an|one)\s+(day|week|month|year)s?\s+after\s+(?:its\s+|it is\s+|it was\s+)?(?:done|completion|completed|finished|the last one)\b/, (m) => {
    s.mode = 'after_completion'; s.afterInterval = /^\d+$/.test(m[1]!) ? Number(m[1]) : 1; s.afterUnit = m[2] as RuleSpec['afterUnit']; s.freq = null;
  })) schedule = true;

  // goals and measures
  take(/\b(\d+)\s*(?:x|times?)\s+(?:a|per|each)\s+(day|week|month)\b(?:,?\s*(?:aim(?:ing)? for|ideally|up to)\s+(\d+))?/, (m) => {
    if (m[2] === 'day') { s.mode = 'schedule'; s.freq ??= 'daily'; } else { s.mode = 'goal'; s.goalPeriod = m[2] as 'week' | 'month'; s.freq = null; }
    s.measure = 'count'; s.target = Number(m[1]); s.stretch = m[3] ? Number(m[3]) : null; schedule = true;
  });
  take(/\b(\d+(?:\.\d+)?)\s*(min|mins|minutes|hours?|hrs?|h)\s+(?:a|per|each)\s+(day|week|month)\b(?:,?\s*aim for\s+(\d+))?/, (m) => {
    const mins = /^h/.test(m[2]!) ? Math.round(Number(m[1]) * 60) : Math.round(Number(m[1]));
    if (m[3] === 'day') { s.mode = 'schedule'; s.freq ??= 'daily'; } else { s.mode = 'goal'; s.goalPeriod = m[3] as 'week' | 'month'; s.freq = null; }
    s.measure = 'duration'; s.target = mins; s.stretch = m[4] ? Number(m[4]) : null; schedule = true;
  });
  take(/\b(\d+(?:\.\d+)?)\s+([a-z]+)\s+(?:a|per|each)\s+(day|week|month)\b/, (m) => {
    if (m[3] === 'day') { s.mode = 'schedule'; s.freq ??= 'daily'; } else { s.mode = 'goal'; s.goalPeriod = m[3] as 'week' | 'month'; s.freq = null; }
    s.measure = 'quantity'; s.target = Number(m[1]); s.unit = m[2]!; schedule = true;
  });

  // the schedule
  const weekdays = (list: string) => [...list.matchAll(new RegExp(DAY, 'g'))].map((x) => CODE[x[1]!]!);
  if (!take(/\b(?:every|each)\s+weekdays?\b|\bweekdays\b|\bmonday (?:to|through|-) friday\b/, () => { s.freq = 'weekly'; s.byWeekday = ['MO', 'TU', 'WE', 'TH', 'FR']; schedule = true; })
    && !take(/\b(?:every|each)\s+weekends?\b|\bweekends\b/, () => { s.freq = 'weekly'; s.byWeekday = ['SA', 'SU']; schedule = true; })) {
    take(new RegExp(`\\b(?:every|each|on the|the)\\s+(${Object.keys(ORD).join('|')})\\s+(weekday|${DAY})(?:\\s+of\\s+(?:the|every|each)\\s+month)?\\b`), (m) => {
      s.freq = 'monthly'; schedule = true;
      const n = ORD[m[1]!]!;
      if (m[2] === 'weekday') { s.byWeekday = ['MO', 'TU', 'WE', 'TH', 'FR']; s.bySetPos = [n]; } else s.byWeekday = [`${n}${CODE[m[3]!]}`];
    });
    take(/\b(?:on\s+)?the\s+last\s+day\s+of\s+(?:the|every|each)\s+month\b/, () => { s.freq = 'monthly'; s.byMonthDay = [-1]; schedule = true; });
    take(/\b(?:every\s+month|monthly|each\s+month)\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+and\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?)?\b/, (m) => {
      s.freq = 'monthly'; s.byMonthDay = [Number(m[1]), ...(m[2] ? [Number(m[2])] : [])]; schedule = true;
    });
    take(new RegExp(`\\b(?:every\\s+year|yearly|annually|each\\s+year)\\s+on\\s+(${Object.keys(MONTH).join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`), (m) => {
      s.freq = 'yearly'; s.byMonth = [MONTH[m[1]!]!]; s.byMonthDay = [Number(m[2])]; schedule = true;
    });
    take(/\bevery\s+(other\s+|\d+\s+)?(day|week|month|year)s?\b/, (m) => {
      s.freq = m[2] === 'day' ? 'daily' : m[2] === 'week' ? 'weekly' : m[2] === 'month' ? 'monthly' : 'yearly';
      s.interval = !m[1] ? 1 : /other/.test(m[1]) ? 2 : Number(m[1].trim());
      schedule = true;
    });
    take(new RegExp(`\\b(?:every|each|on)\\s+(other\\s+)?(${DAY}(?:\\s*(?:,|and|&|\\+)\\s*${DAY})*)`), (m) => {
      if (s.freq !== 'monthly' && s.freq !== 'yearly') s.freq = 'weekly';
      if (m[1]) s.interval = 2;
      s.byWeekday = weekdays(m[2]!);
      schedule = true;
    });
    take(/\b(?:daily|every day|each day|everyday)\b/, () => { s.freq ??= 'daily'; schedule = true; });
    take(/\b(?:weekly|every week)\b/, () => { s.freq = 'weekly'; schedule = true; });
    take(/\b(?:monthly|every month)\b/, () => { s.freq = 'monthly'; schedule = true; });
    take(/\b(?:yearly|annually|every year)\b/, () => { s.freq = 'yearly'; schedule = true; });
    take(/\bevery\s+(morning|afternoon|evening|night)\b/, (m) => { s.freq ??= 'daily'; s.times = [{ at: PART[m[1]!]! }]; schedule = true; });
  }

  // times
  take(new RegExp(`\\bat\\s+((?:${TIME})(?:\\s*(?:,|and|&)\\s*(?:${TIME}))*)`), (m) => {
    s.times = [...new Set(timesIn(m[1]!))].sort().map((at): SlotTime => ({ at }));
  });
  take(/\b(?:in the\s+)?(morning|afternoon|evening|night)s?\b/, (m) => { if (!s.times.length) s.times = [{ at: PART[m[1]!]! }]; });

  if (s.mode === 'schedule' && !s.freq) s.freq = schedule ? 'daily' : null;
  const ok = schedule && (s.mode !== 'schedule' || !!s.freq);
  return { spec: s, understood, ok };
}

/** Tomorrow, if every slot today has already passed (a routine made at 23:00 for "daily at 22:00"). */
export function firstUsefulStart(s: RuleSpec, today: CivilDate, now: string): CivilDate {
  if (s.mode !== 'schedule' || !s.times.length || s.startDate !== today) return s.startDate;
  return s.times.every((x) => x.at <= now) ? addDays(today, 1) : today;
}
