// The rule model (docs/recurrence.md §3): what a routine's schedule says, as
// one flat, validated shape that maps one-to-one onto a `routine_rules` row.
// Three modes:
//   schedule          "every day at 10 and 22", "monthly on the last weekday"
//   after_completion  "90 days after it's done"
//   goal              "3 times a week", "150 minutes a week"
// and, in any mode, how an occurrence completes (the measure).

import { z } from 'zod';
import { daysBetween, isRealDate, isWallTime, type CivilDate } from '../time/civil';
import { isValidZone } from '../time/zone';

export const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const; // index = 0 Sunday … 6 Saturday
export type WeekdayCode = (typeof WEEKDAY_CODES)[number];
export const MODES = ['schedule', 'after_completion', 'goal'] as const;
export const FREQS = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export const MEASURES = ['check', 'count', 'duration', 'quantity'] as const;
export type Measure = (typeof MEASURES)[number];
/**
 * What happens when an occurrence's window (plus grace) closes undone:
 *   expire      it's recorded as missed; never piles up (message checks, habits)
 *   carry_one   keep the latest: it stays open until the next opens, then the old one is missed
 *   carry_each  carry each forward: every one stays open until done (payments)
 *   shift       shift the schedule: it stays open, nothing new opens meanwhile,
 *               and the next is counted from when you actually did it
 *   ask         it stays open, and you're asked what to do with it: keep it,
 *               skip it, or move it (a recurring project: keep going, finish
 *               it, or archive it). Nothing happens until you answer.
 */
export const POLICIES = ['expire', 'carry_one', 'carry_each', 'shift', 'ask'] as const;
export type Policy = (typeof POLICIES)[number];
export const POLICY_LABEL: Record<Policy, string> = {
  expire: 'Expire', carry_one: 'Keep the latest', carry_each: 'Carry each forward', shift: 'Shift the schedule', ask: 'Ask me',
};
export const POLICY_HELP: Record<Policy, string> = {
  expire: 'If it isn’t done in its window, it’s recorded as missed and drops off. Nothing piles up.',
  carry_one: 'It stays until done, but only the latest one: when the next is due, the older one is recorded as missed.',
  carry_each: 'Each one stays until it’s done, side by side (like bills).',
  shift: 'It stays until done, and the next one is counted from when you did it.',
  ask: 'It stays until you decide: when its window closes undone, you’re asked whether to keep it, skip it or move it.',
};
/** A recurring project: what each policy does with an unfinished one (keep the latest doesn't apply: projects aren't merged). */
export const PROJECT_POLICIES = ['ask', 'carry_each', 'shift', 'expire'] as const satisfies readonly Policy[];
export const PROJECT_POLICY_HELP: Record<(typeof PROJECT_POLICIES)[number], string> = {
  ask: 'When its period ends unfinished, you’re asked: keep going, mark it done, or archive it. The next one is made on schedule.',
  carry_each: 'An unfinished one stays open beside the next. Past the limit you set, you’re asked what to do.',
  shift: 'The next one isn’t made until this one is done; then the schedule counts from that day.',
  expire: 'When its period ends unfinished, it’s archived: kept whole, out of your lists, and restorable.',
};

/** 'MO', or with an ordinal for monthly and yearly rules: '2TU' (2nd Tuesday), '-1FR' (last Friday). */
export const WEEKDAY_SPEC = /^(-?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/;

export interface SlotTime {
  at: string;          // 'HH:MM'
  label?: string;      // "Morning", "Evening"
  before?: number;     // window opens this many minutes before (0)
  after?: number;      // window closes this many minutes after (default: the next slot that day, else the end of the day)
}

export interface RuleSpec {
  mode: 'schedule' | 'after_completion' | 'goal';
  // schedule (an RFC 5545 subset)
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly' | null;
  interval: number;
  byWeekday: string[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  startDate: CivilDate;
  endDate: CivilDate | null;
  count: number | null;
  overflow: 'clamp' | 'skip';
  times: SlotTime[];                       // [] = untimed
  untimedWindow: 'day' | 'week' | 'month' | 'flex';
  windowBeforeDays: number | null;
  windowAfterDays: number | null;
  deadlineDays: number | null;
  // after completion
  afterInterval: number | null;
  afterUnit: 'day' | 'week' | 'month' | 'year' | null;
  afterAnchor: 'completion' | 'due';
  afterAt: string | null;                  // a time of day for the next one, if any
  // goal
  goalPeriod: 'day' | 'week' | 'month' | null;
  preferredDays: WeekdayCode[];
  // how it completes
  measure: Measure;
  target: number | null;
  stretch: number | null;
  unit: string | null;
  // time zone: null = floating (follows you); an IANA zone pins it
  tz: string | null;
  /** minutes after the window closes before the missed policy applies (done then counts as late) */
  graceMin: number;
}

export interface RuleVersion {
  id?: number | string;
  layer: 'base' | 'override';
  effectiveFrom: CivilDate;
  effectiveUntil: CivilDate | null;        // exclusive
  spec: RuleSpec;
}

export const DEFAULT_SPEC: Omit<RuleSpec, 'startDate'> = {
  mode: 'schedule', freq: 'daily', interval: 1, byWeekday: [], byMonthDay: [], byMonth: [], bySetPos: [],
  endDate: null, count: null, overflow: 'clamp', times: [], untimedWindow: 'day', windowBeforeDays: null, windowAfterDays: null,
  deadlineDays: null, afterInterval: null, afterUnit: null, afterAnchor: 'completion', afterAt: null, goalPeriod: null,
  preferredDays: [], measure: 'check', target: null, stretch: null, unit: null, tz: null, graceMin: 0,
};

export const spec = (s: Partial<RuleSpec> & { startDate: CivilDate }): RuleSpec => ({ ...DEFAULT_SPEC, ...s });

const date = z.string().refine(isRealDate, 'Use a real date.');
const time = z.string().refine(isWallTime, 'Use a time like 10:00.');
const code = z.enum(WEEKDAY_CODES);

export const SlotTimeSchema = z.object({
  at: time,
  label: z.string().trim().max(60).optional(),
  before: z.number().int().min(0).max(1440).optional(),
  after: z.number().int().min(1).max(10080).optional(),
});

export const RuleSpecSchema = z.object({
  mode: z.enum(MODES),
  freq: z.enum(FREQS).nullable(),
  interval: z.number().int().min(1).max(1000),
  byWeekday: z.array(z.string().regex(WEEKDAY_SPEC, 'Use weekday codes like MO or 2TU.')).max(35),
  byMonthDay: z.array(z.number().int().min(-31).max(31).refine((n) => n !== 0, 'There is no day 0.')).max(31),
  byMonth: z.array(z.number().int().min(1).max(12)).max(12),
  bySetPos: z.array(z.number().int().min(-366).max(366).refine((n) => n !== 0)).max(10),
  startDate: date,
  endDate: date.nullable(),
  count: z.number().int().min(1).max(10000).nullable(),
  overflow: z.enum(['clamp', 'skip']),
  times: z.array(SlotTimeSchema).max(24),
  untimedWindow: z.enum(['day', 'week', 'month', 'flex']),
  windowBeforeDays: z.number().int().min(0).max(366).nullable(),
  windowAfterDays: z.number().int().min(0).max(366).nullable(),
  deadlineDays: z.number().int().min(0).max(366).nullable(),
  afterInterval: z.number().int().min(1).max(1000).nullable(),
  afterUnit: z.enum(['day', 'week', 'month', 'year']).nullable(),
  afterAnchor: z.enum(['completion', 'due']),
  afterAt: time.nullable(),
  goalPeriod: z.enum(['day', 'week', 'month']).nullable(),
  preferredDays: z.array(code).max(7),
  measure: z.enum(MEASURES),
  target: z.number().positive().max(100000).nullable(),
  stretch: z.number().positive().max(100000).nullable(),
  unit: z.string().trim().min(1).max(30).nullable(),
  tz: z.string().refine(isValidZone, 'Choose a time zone from the list.').nullable(),
  graceMin: z.number().int().min(0).max(10080),
}).superRefine((s, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (s.mode === 'schedule' && !s.freq) bad('freq', 'Choose how often it repeats.');
  if (s.mode === 'after_completion' && (!s.afterInterval || !s.afterUnit)) bad('afterInterval', 'Say how long after it’s done the next one is due.');
  if (s.mode === 'goal' && !s.goalPeriod) bad('goalPeriod', 'Choose a day, a week or a month for the goal.');
  if (s.mode === 'goal' && s.measure === 'check') bad('measure', 'A goal counts something: times, minutes or an amount.');
  if (s.measure !== 'check' && !s.target) bad('target', 'Set a target.');
  if (s.measure === 'quantity' && !s.unit) bad('unit', 'Say what you’re counting (glasses, pages…).');
  if (s.stretch !== null && s.target !== null && s.stretch < s.target) bad('stretch', 'The stretch goal is at least the target.');
  if (s.untimedWindow === 'flex' && (s.windowBeforeDays === null || s.windowAfterDays === null)) bad('windowBeforeDays', 'Say how many days before and after.');
  if (s.endDate && daysBetween(s.startDate, s.endDate) < 0) bad('endDate', 'The end is before the start.');
  const ats = s.times.map((t) => t.at);
  if (new Set(ats).size !== ats.length) bad('times', 'Each time can appear once.');
  if (s.freq !== 'monthly' && s.freq !== 'yearly' && s.byWeekday.some((w) => /\d/.test(w))) bad('byWeekday', 'Ordinal weekdays (2nd Tuesday) are for monthly or yearly rules.');
});

/** Times in order, so windows and keys are predictable. */
export function normalizeSpec(s: RuleSpec): RuleSpec {
  return {
    ...s,
    times: [...s.times].sort((a, b) => a.at.localeCompare(b.at)),
    byWeekday: [...new Set(s.byWeekday)],
    byMonthDay: [...new Set(s.byMonthDay)].sort((a, b) => a - b),
    byMonth: [...new Set(s.byMonth)].sort((a, b) => a - b),
    bySetPos: [...new Set(s.bySetPos)].sort((a, b) => a - b),
    preferredDays: [...new Set(s.preferredDays)],
  };
}
