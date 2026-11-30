// The logical day: your day runs from the rollover (default 04:00) to the next,
// so ticking something at 1 AM counts toward the day you were finishing.
// See docs/recurrence.md §8.

import { type CivilDate, type WallTime, addDays } from './civil';
import { civilOf, resolve } from './zone';

export const DEFAULT_ROLLOVER: WallTime = '04:00';

/** The logical date an instant belongs to. */
export function logicalDate(at: Date | number, zone: string, rollover: WallTime = DEFAULT_ROLLOVER): CivilDate {
  const { date, time } = civilOf(at, zone);
  return time < rollover ? addDays(date, -1) : date;
}

/** The instants a logical day runs between: [start, end). */
export function dayBounds(date: CivilDate, zone: string, rollover: WallTime = DEFAULT_ROLLOVER): { start: Date; end: Date } {
  return { start: resolve(date, rollover, zone), end: resolve(addDays(date, 1), rollover, zone) };
}
