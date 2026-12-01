// Important dates (a birthday, an anniversary, any date that matters about
// someone) are routines: yearly on the date, on the person, with the same
// engine, Today, Upcoming and notifications as everything else. There's no
// second scheduler.
//
//   the date itself   yearly on the day ("Mom’s birthday"), reminders at 9 AM
//                     on the day and, if you like, some days before
//   its prep (optional) "Buy a gift for Mom": yearly on the same date, open
//                     from N days before until the day (a flex window), with a
//                     reminder when it opens; if it isn't done by then it's
//                     recorded as not done in its window, and next year's is
//                     a fresh one (never a backlog)
//
// The year can be unknown: it's stored as 1904 (a leap year, so 2/29 fits),
// and a 2/29 date falls on 2/28 in other years (docs/recurrence.md E38).

import { type Reminder, dayOffset } from '../notify';
import { type RuleSpec, spec } from '../recurrence/rule';
import { isRealDate } from '../time/civil';

export const UNKNOWN_YEAR = 1904;
export const DATE_KINDS = ['birthday', 'anniversary', 'other'] as const;
export type DateKind = (typeof DATE_KINDS)[number];
/** reminders go out at this time of day */
export const REMIND_AT = '09:00';

/** The stored date for a month and day, with a year if you know it. */
export function originDate(month: number, day: number, year: number | null): string | null {
  const d = `${String(year ?? UNKNOWN_YEAR).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isRealDate(d) ? d : null;
}

/** Yearly on the date, from the original date (the engine starts the first one from when it's made). */
export const dateRule = (origin: string): RuleSpec => spec({ startDate: origin, freq: 'yearly', overflow: 'clamp' });

/** The prep: yearly on the same date, open from `daysBefore` days before until the day. */
export const prepRule = (origin: string, daysBefore: number): RuleSpec =>
  spec({ startDate: origin, freq: 'yearly', overflow: 'clamp', untimedWindow: 'flex', windowBeforeDays: daysBefore, windowAfterDays: 0 });

/** The date's reminders: on the day, and each number of days before you choose (all at 9 AM). */
export const dateReminders = (daysBefore: number[]): Reminder[] =>
  [...new Set([0, ...daysBefore.filter((d) => d > 0 && d <= 30)])].sort((a, b) => b - a).map((d) => ({ anchor: 'day', offsetMin: dayOffset(d, REMIND_AT) }));

/** The prep's reminder: when it opens. */
export const prepReminders = (daysBefore: number): Reminder[] => [{ anchor: 'day', offsetMin: dayOffset(daysBefore, REMIND_AT) }];

export function dateTitle(kind: DateKind, name: string, label: string): string {
  if (kind === 'birthday') return `${name}’s birthday`;
  if (kind === 'anniversary') return label.trim() || `${name}’s anniversary`;
  return label.trim() || `${name}’s date`;
}

/** "turns 61" / "10 years", when the year is known; null otherwise. */
export function yearsText(kind: DateKind | null, origin: string | null, onDate: string): string | null {
  if (!origin) return null;
  const y = Number(origin.slice(0, 4));
  if (y === UNKNOWN_YEAR) return null;
  const n = Number(onDate.slice(0, 4)) - y;
  if (n <= 0) return null;
  return kind === 'birthday' ? `turns ${n}` : `${n} ${n === 1 ? 'year' : 'years'}`;
}

/** Which kind a date's routine is, from its title (only birthdays need telling apart). */
export const kindOf = (title: string): DateKind => (/birthday/i.test(title) ? 'birthday' : /anniversary/i.test(title) ? 'anniversary' : 'other');
