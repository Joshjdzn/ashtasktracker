// Measured occurrences (docs/recurrence.md §9): progress is the sum of entries
// (+1 taps, timer minutes, typed amounts, negative corrections). Reaching the
// target completes it; the stretch shows a quiet ✓✓; dropping below the
// target reopens it. Partial progress is always kept.

import type { Measure } from './rule';

export interface ProgressState {
  amount: number;
  target: number | null;
  /** at or past the target */
  done: boolean;
  /** at or past the stretch goal */
  stretched: boolean;
  /** 0…1 toward the target */
  fraction: number;
}

export function progressState(measure: Measure, amount: number, target: number | null, stretch: number | null): ProgressState {
  if (measure === 'check' || !target) return { amount, target, done: amount > 0, stretched: false, fraction: amount > 0 ? 1 : 0 };
  const a = Math.max(0, amount);
  return { amount: a, target, done: a >= target, stretched: !!stretch && a >= stretch, fraction: Math.min(1, a / target) };
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''));

/** "2 of 3", "20 of 30 min", "5 of 8 glasses" */
export function progressLabel(measure: Measure, amount: number, target: number | null, unit: string | null): string {
  if (measure === 'check' || !target) return '';
  if (measure === 'duration') return `${fmt(amount)} of ${fmt(target)} min`;
  if (measure === 'quantity') return `${fmt(amount)} of ${fmt(target)}${unit ? ` ${unit}` : ''}`;
  return `${fmt(amount)} of ${fmt(target)}`;
}

/** The step a +1 button adds for a measure. */
export const STEP: Record<Measure, number> = { check: 1, count: 1, duration: 5, quantity: 1 };
