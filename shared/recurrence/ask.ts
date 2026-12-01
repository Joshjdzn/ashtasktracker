// The *ask* missed policy: when an occurrence's time ends undone, nothing
// happens to it; you're asked instead. Keep it (on a new day if you like),
// skip it, or, for a recurring project, keep going, finish it, or archive it.
// Also *carry each forward* with a limit: past it, you're asked about the
// oldest. Questions are worked out from your data (nothing is stored but your
// answer), so they appear on every device and go once answered.

import type { Routine, Task } from '../tasks/model';

export interface Question {
  task: Task;
  routine: Routine;
  /** ask: its time ended undone; cap: more are open than you allow */
  why: 'ask' | 'cap';
  /** cap: how many are open */
  open?: number;
}

const ended = (t: Task, now: Date) => !!t.windowEnd && Date.parse(t.windowEnd) <= now.getTime();
const answered = (t: Task) => !!t.decidedAt && (!t.windowEnd || t.decidedAt >= t.windowEnd);

/**
 * What you're being asked, oldest first. `settled` says a recurring project's
 * occurrence needs nothing (its project is done or archived).
 */
export function questions(routines: Routine[], occurrences: Task[], now: Date, settled: (t: Task) => boolean = () => false): Question[] {
  const out: Question[] = [];
  for (const r of routines) {
    if (r.deletedAt || r.status !== 'active' || (r.missedPolicy !== 'ask' && !(r.missedPolicy === 'carry_each' && r.carryCap))) continue;
    const open = occurrences.filter((t) => t.kind === 'occurrence' && String(t.routineId) === String(r.id) && !t.deletedAt && !t.completedAt && !settled(t))
      .sort((a, b) => (a.windowStart ?? '').localeCompare(b.windowStart ?? ''));
    if (r.missedPolicy === 'ask') {
      for (const t of open) if (ended(t, now) && !answered(t)) out.push({ task: t, routine: r, why: 'ask' });
    } else if (r.carryCap && open.length > r.carryCap) {
      for (const t of open.slice(0, open.length - r.carryCap)) if (!answered(t)) out.push({ task: t, routine: r, why: 'cap', open: open.length });
    }
  }
  return out.sort((a, b) => (a.task.windowEnd ?? '').localeCompare(b.task.windowEnd ?? ''));
}
