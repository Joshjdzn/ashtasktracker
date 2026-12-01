// After-completion rules (docs/recurrence.md §3, E26/E27): "90 days after it's
// done". There are no fixed dates: each occurrence's due date comes from the
// one before it, and only one is ever open.

import { addDays, addMonths, type CivilDate } from '../time/civil';
import type { RuleSpec } from './rule';

export const seqKeyOf = (n: number) => `n:${n}`;

export function addUnits(date: CivilDate, n: number, unit: 'day' | 'week' | 'month' | 'year'): CivilDate {
  switch (unit) {
    case 'day': return addDays(date, n);
    case 'week': return addDays(date, 7 * n);
    case 'month': return addMonths(date, n);
    case 'year': return addMonths(date, 12 * n);
  }
}

export interface LastOccurrence {
  seq: number;
  dueDate: CivilDate;
  /** the logical date it was done (or skipped), null if it was missed */
  doneOn: CivilDate | null;
}

/**
 * The next occurrence: the first is due on the start date. After that,
 * "completion" counts from the day it was done; "due" counts from when it was
 * due, moved forward by whole intervals until it's not in the past.
 */
export function nextDue(s: RuleSpec, last: LastOccurrence | null, today: CivilDate): { seq: number; key: string; date: CivilDate } {
  if (!last) return { seq: 1, key: seqKeyOf(1), date: s.startDate };
  const n = s.afterInterval ?? 1, unit = s.afterUnit ?? 'day';
  let date: CivilDate;
  if (s.afterAnchor === 'completion' && last.doneOn) date = addUnits(last.doneOn, n, unit);
  else {
    date = addUnits(last.dueDate, n, unit);
    for (let guard = 0; date < today && guard < 1000; guard++) date = addUnits(date, n, unit);
  }
  return { seq: last.seq + 1, key: seqKeyOf(last.seq + 1), date };
}
