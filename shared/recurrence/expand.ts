// Expansion (docs/recurrence.md §5): which civil dates (and times) a routine's
// rule versions produce in a range, with each slot's permanent key. Civil
// dates only; zones enter in window.ts.
//
// RFC 5545 semantics for the supported subset: intervals are anchored to the
// start date's period, BY* rules expand or filter per period, BYSETPOS picks
// from each period's sorted candidates, and COUNT counts from the start
// (skipped and missed slots count). Days that don't exist (the 31st in a
// short month, 2/29) are clamped to the month's last day unless the rule says skip.

import { addDays, daysBetween, daysInMonth, fromParts, monthStartOf, monthsBetween, parts, weekStartOf, weekdayOf, type CivilDate } from '../time/civil';
import { type RuleSpec, type RuleVersion, WEEKDAY_CODES, WEEKDAY_SPEC } from './rule';

export interface Slot {
  /** the civil date (for goals: the period's first date) */
  date: CivilDate;
  /** 'HH:MM' for timed slots, else null */
  time: string | null;
  label: string | null;
  /** the permanent identity: '2026-12-01T22:00', '2026-12-01', 'g:2026-11-30', 'n:17' */
  key: string;
  version: RuleVersion;
}

export interface PauseRange { startsOn: CivilDate; endsOn: CivilDate }

/** A call covers at most this many days (three years, for yearly rules) and returns at most MAX_SLOTS. */
export const MAX_DAYS = 1100;
export const MAX_SLOTS = 2000;

export const timedKey = (date: CivilDate, time: string) => `${date}T${time}`;
export const goalKey = (periodStart: CivilDate) => `g:${periodStart}`;
export const seqKey = (n: number) => `n:${n}`;

/** The date a key refers to (for after-completion keys, null). */
export function keyDate(key: string): CivilDate | null {
  if (key.startsWith('g:')) return key.slice(2, 12);
  if (key.startsWith('n:')) return null;
  return key.slice(0, 10);
}

const codeIndex = (c: string) => WEEKDAY_CODES.indexOf(c as (typeof WEEKDAY_CODES)[number]);

function parseWeekdays(list: string[]): { n: number | null; wd: number }[] {
  return list.map((s) => {
    const m = WEEKDAY_SPEC.exec(s)!;
    return { n: m[1] ? Number(m[1]) : null, wd: codeIndex(m[2]!) };
  });
}

/** The dates in a month for monthly/yearly BYMONTHDAY / BYDAY rules (before BYSETPOS). */
function monthCandidates(s: RuleSpec, y: number, m: number, fallbackDay: number | null): CivilDate[] {
  const dim = daysInMonth(y, m);
  const out = new Set<number>();
  const hasMD = s.byMonthDay.length > 0, hasWD = s.byWeekday.length > 0;
  const dayOk = (d: number): number | null => {
    if (d >= 1 && d <= dim) return d;
    if (d > dim && s.overflow === 'clamp') return dim;
    return null;
  };
  let mdDays: number[] = [];
  if (hasMD) {
    for (const md of s.byMonthDay) {
      const d = md > 0 ? dayOk(md) : dim + md + 1 >= 1 ? dim + md + 1 : null;
      if (d !== null) mdDays.push(d);
    }
  }
  let wdDays: number[] = [];
  if (hasWD) {
    for (const { n, wd } of parseWeekdays(s.byWeekday)) {
      const all: number[] = [];
      for (let d = 1; d <= dim; d++) if (weekdayOf(fromParts(y, m, d)) === wd) all.push(d);
      if (n === null) wdDays.push(...all);
      else {
        const pick = n > 0 ? all[n - 1] : all[all.length + n];
        if (pick !== undefined) wdDays.push(pick);
      }
    }
  }
  if (hasMD && hasWD) {
    // BYDAY limits BYMONTHDAY in a monthly rule
    const allowed = new Set(wdDays);
    mdDays = mdDays.filter((d) => allowed.has(d));
    wdDays = [];
  }
  for (const d of [...mdDays, ...wdDays]) out.add(d);
  if (!hasMD && !hasWD && fallbackDay !== null) {
    const d = dayOk(fallbackDay);
    if (d !== null) out.add(d);
  }
  return [...out].sort((a, b) => a - b).map((d) => fromParts(y, m, d));
}

function applySetPos(cands: CivilDate[], setPos: number[]): CivilDate[] {
  if (!setPos.length) return cands;
  const out = new Set<CivilDate>();
  for (const p of setPos) {
    const c = p > 0 ? cands[p - 1] : cands[cands.length + p];
    if (c) out.add(c);
  }
  return [...out].sort();
}

/**
 * The dates a schedule rule matches in [from, to), ignoring COUNT, within its
 * own start and end. Period by period, so BYSETPOS sees whole periods.
 */
export function scheduleDates(s: RuleSpec, from: CivilDate, to: CivilDate, weekStart: number): CivilDate[] {
  const lo = from > s.startDate ? from : s.startDate;
  const hiExcl = s.endDate && addDays(s.endDate, 1) < to ? addDays(s.endDate, 1) : to;
  if (lo >= hiExcl) return [];
  const out: CivilDate[] = [];
  const keep = (d: CivilDate) => { if (d >= lo && d < hiExcl) out.push(d); };
  const monthOk = (d: CivilDate) => !s.byMonth.length || s.byMonth.includes(parts(d).m);
  const plainWd = parseWeekdays(s.byWeekday).filter((w) => w.n === null).map((w) => w.wd);
  const start = parts(s.startDate);

  switch (s.freq) {
    case 'daily': {
      const off = daysBetween(s.startDate, lo);
      let d = addDays(lo, (s.interval - (off % s.interval)) % s.interval);
      for (; d < hiExcl; d = addDays(d, s.interval)) {
        if (plainWd.length && !plainWd.includes(weekdayOf(d))) continue;
        if (!monthOk(d)) continue;
        if (s.byMonthDay.length) {
          const { y, m, d: dd } = parts(d);
          const dim = daysInMonth(y, m);
          if (!s.byMonthDay.some((md) => (md > 0 ? md === dd : dim + md + 1 === dd))) continue;
        }
        keep(d);
      }
      break;
    }
    case 'weekly': {
      const anchor = weekStartOf(s.startDate, weekStart);
      let p = weekStartOf(lo, weekStart);
      const weeks = Math.round(daysBetween(anchor, p) / 7);
      p = addDays(p, ((s.interval - (weeks % s.interval)) % s.interval) * 7);
      const wds = plainWd.length ? plainWd : [weekdayOf(s.startDate)];
      for (; p < hiExcl; p = addDays(p, 7 * s.interval)) {
        let cands: CivilDate[] = [];
        for (let i = 0; i < 7; i++) {
          const d = addDays(p, i);
          if (wds.includes(weekdayOf(d)) && monthOk(d)) cands.push(d);
        }
        cands = applySetPos(cands, s.bySetPos);
        cands.forEach(keep);
      }
      break;
    }
    case 'monthly': {
      const anchor = monthStartOf(s.startDate);
      let p = monthStartOf(lo);
      const months = monthsBetween(anchor, p);
      const steps = (s.interval - (months % s.interval)) % s.interval;
      for (let k = 0; k < steps; k++) p = monthStartOf(addDays(p, 32));
      for (; p < hiExcl;) {
        const { y, m } = parts(p);
        if (monthOk(p)) applySetPos(monthCandidates(s, y, m, start.d), s.bySetPos).forEach(keep);
        for (let k = 0; k < s.interval; k++) p = monthStartOf(addDays(p, 32));
      }
      break;
    }
    case 'yearly': {
      const firstYear = parts(lo).y, lastYear = parts(addDays(hiExcl, -1)).y;
      for (let y = firstYear; y <= lastYear; y++) {
        if ((y - start.y) % s.interval !== 0 || y < start.y) continue;
        let cands: CivilDate[] = [];
        const ordinalNoMonth = !s.byMonth.length && s.byWeekday.some((w) => /\d/.test(w));
        if (ordinalNoMonth) {
          // "the 20th Monday of the year"
          for (const { n, wd } of parseWeekdays(s.byWeekday)) {
            const all: CivilDate[] = [];
            for (let d = fromParts(y, 1, 1); d < fromParts(y + 1, 1, 1); d = addDays(d, 1)) if (weekdayOf(d) === wd) all.push(d);
            const pick = n === null ? all : [n > 0 ? all[n - 1] : all[all.length + n]].filter((x): x is CivilDate => !!x);
            cands.push(...pick);
          }
        } else {
          const months = s.byMonth.length ? s.byMonth : s.byMonthDay.length || s.byWeekday.length ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [start.m];
          for (const m of months) cands.push(...monthCandidates(s, y, m, s.byMonthDay.length || s.byWeekday.length ? null : start.d));
        }
        cands = applySetPos([...new Set(cands)].sort(), s.bySetPos);
        cands.forEach(keep);
      }
      break;
    }
    default:
      break;
  }
  return out;
}

/** Goal periods (their first dates) overlapping [from, to). */
export function goalPeriods(s: RuleSpec, from: CivilDate, to: CivilDate, weekStart: number): CivilDate[] {
  const periodOf = (d: CivilDate) => (s.goalPeriod === 'week' ? weekStartOf(d, weekStart) : s.goalPeriod === 'month' ? monthStartOf(d) : d);
  const next = (d: CivilDate) => (s.goalPeriod === 'week' ? addDays(d, 7) : s.goalPeriod === 'month' ? monthStartOf(addDays(d, 32)) : addDays(d, 1));
  const out: CivilDate[] = [];
  const first = periodOf(from > s.startDate ? from : s.startDate);
  for (let p = first; p < to; p = next(p)) {
    if (s.endDate && p > s.endDate) break;
    if (next(p) <= s.startDate) continue;
    out.push(p);
  }
  return out;
}

function slotsOf(v: RuleVersion, dates: CivilDate[]): Slot[] {
  const s = v.spec;
  if (!s.times.length) return dates.map((date) => ({ date, time: null, label: null, key: date, version: v }));
  const times = [...s.times].sort((a, b) => a.at.localeCompare(b.at));
  return dates.flatMap((date) => times.map((t) => ({ date, time: t.at, label: t.label ?? null, key: timedKey(date, t.at), version: v })));
}

/** The version that governs a date: an override covering it (the newest), else the base covering it. */
export function versionFor(versions: RuleVersion[], date: CivilDate): RuleVersion | null {
  const covers = (v: RuleVersion) => v.effectiveFrom <= date && (v.effectiveUntil === null || date < v.effectiveUntil);
  const pick = (layer: 'base' | 'override') => versions.filter((v) => v.layer === layer && covers(v)).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
  return pick('override') ?? pick('base') ?? null;
}

const paused = (pauses: PauseRange[], d: CivilDate) => pauses.some((p) => p.startsOn <= d && d <= p.endsOn);

/**
 * Every slot the versions produce in [from, to), minus paused dates. Schedule
 * and goal modes only (after-completion rules have no fixed dates: see next.ts).
 */
export function expand(versions: RuleVersion[], pauses: PauseRange[], from: CivilDate, to: CivilDate, weekStart: number): Slot[] {
  if (daysBetween(from, to) > MAX_DAYS) to = addDays(from, MAX_DAYS);
  const out: Slot[] = [];
  for (const v of versions) {
    const s = v.spec;
    const lo = v.effectiveFrom > from ? v.effectiveFrom : from;
    const hi = v.effectiveUntil && v.effectiveUntil < to ? v.effectiveUntil : to;
    if (lo >= hi) continue;
    let slots: Slot[];
    if (s.mode === 'goal') {
      slots = goalPeriods(s, lo, hi, weekStart).map((p) => ({ date: p, time: null, label: null, key: goalKey(p), version: v }));
      // a goal period belongs to the version governing its first day inside this version
      out.push(...slots.filter((sl) => versionFor(versions, sl.date < v.effectiveFrom ? v.effectiveFrom : sl.date) === v && !paused(pauses, sl.date)));
      continue;
    }
    if (s.mode !== 'schedule') continue;
    if (s.count) {
      // COUNT counts from the start, so the series is walked from there (bounded by the count)
      const all = slotsOf(v, scheduleDates(s, s.startDate, hi, weekStart)).slice(0, s.count);
      slots = all.filter((sl) => sl.date >= lo);
    } else {
      slots = slotsOf(v, scheduleDates(s, lo, hi, weekStart));
    }
    out.push(...slots.filter((sl) => versionFor(versions, sl.date) === v && !paused(pauses, sl.date)));
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time ?? '') < (b.time ?? '') ? -1 : 1));
  return out.slice(0, MAX_SLOTS);
}

/** The slot a key names, if the versions produce it (used to act on an occurrence before it's materialised). */
export function slotForKey(versions: RuleVersion[], pauses: PauseRange[], key: string, weekStart: number): Slot | null {
  const d = keyDate(key);
  if (!d) return null;
  // a goal key is its period's first date; look a little either side so the version is found
  return expand(versions, pauses, addDays(d, -1), addDays(d, 2), weekStart).find((s) => s.key === key) ?? null;
}
