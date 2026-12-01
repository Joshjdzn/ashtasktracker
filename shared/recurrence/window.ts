// Windows (docs/recurrence.md §7): the instants during which an occurrence is on
// time. Minutes are elapsed time; boundaries (the next slot, the end of the
// logical day, the week) are civil, each resolved with the compatible rule
// (gaps forward, overlaps earlier), so DST never makes a window vanish or double.

import { addDays, addMonths, monthStartOf, weekStartOf, type CivilDate } from '../time/civil';
import { dayBounds, logicalDate } from '../time/logicalday';
import { resolve } from '../time/zone';
import type { Slot } from './expand';
import type { RuleSpec } from './rule';

export interface WindowCtx {
  /** your current zone (floating rules follow it) */
  zone: string;
  rollover: string;
  weekStart: number;
}

export interface Window {
  start: Date;
  /** null: open-ended (after-completion rules stay open until done) */
  end: Date | null;
  /** the instant the slot names (timed slots), else null */
  at: Date | null;
  /** a separate deadline (bills: the date + N days), as a civil date */
  deadlineDate: CivilDate | null;
  /** the zone it was resolved in */
  zone: string;
}

export const zoneOf = (s: RuleSpec, ctx: WindowCtx) => s.tz ?? ctx.zone;

/** The logical bounds of the period containing `date`. */
export function periodBounds(period: 'day' | 'week' | 'month', date: CivilDate, zone: string, ctx: WindowCtx): { start: Date; end: Date } {
  if (period === 'day') return dayBounds(date, zone, ctx.rollover);
  if (period === 'week') {
    const ws = weekStartOf(date, ctx.weekStart);
    return { start: dayBounds(ws, zone, ctx.rollover).start, end: dayBounds(addDays(ws, 7), zone, ctx.rollover).start };
  }
  const ms = monthStartOf(date);
  return { start: dayBounds(ms, zone, ctx.rollover).start, end: dayBounds(addMonths(ms, 1), zone, ctx.rollover).start };
}

export function windowOf(slot: Slot, ctx: WindowCtx): Window {
  const s = slot.version.spec;
  const zone = zoneOf(s, ctx);
  const deadlineDate = s.deadlineDays !== null && s.mode === 'schedule' ? addDays(slot.date, s.deadlineDays) : null;
  if (s.mode === 'goal') {
    const b = periodBounds(s.goalPeriod ?? 'day', slot.date, zone, ctx);
    return { start: b.start, end: b.end, at: null, deadlineDate: null, zone };
  }
  if (slot.time) {
    const at = resolve(slot.date, slot.time, zone);
    const times = [...s.times].sort((a, b) => a.at.localeCompare(b.at));
    const i = times.findIndex((t) => t.at === slot.time);
    const t = times[i];
    const start = new Date(at.getTime() - (t?.before ?? 0) * 60_000);
    let end: Date;
    if (t?.after !== undefined) end = new Date(at.getTime() + t.after * 60_000);
    else if (times[i + 1]) end = resolve(slot.date, times[i + 1]!.at, zone);
    else {
      // the end of the logical day, or the next day's first slot if that comes sooner (a slot at 00:30)
      end = dayBounds(logicalDate(at, zone, ctx.rollover), zone, ctx.rollover).end;
      const next = resolve(addDays(slot.date, 1), times[0]!.at, zone);
      if (next > at && next < end) end = next;
    }
    if (end <= start) end = new Date(start.getTime() + 60_000);
    return { start, end, at, deadlineDate, zone };
  }
  switch (s.untimedWindow) {
    case 'week': case 'month': {
      const b = periodBounds(s.untimedWindow, slot.date, zone, ctx);
      return { start: b.start, end: b.end, at: null, deadlineDate, zone };
    }
    case 'flex':
      return {
        start: dayBounds(addDays(slot.date, -(s.windowBeforeDays ?? 0)), zone, ctx.rollover).start,
        end: dayBounds(addDays(slot.date, s.windowAfterDays ?? 0), zone, ctx.rollover).end,
        at: null, deadlineDate, zone,
      };
    default: {
      const b = dayBounds(slot.date, zone, ctx.rollover);
      return { start: b.start, end: b.end, at: null, deadlineDate, zone };
    }
  }
}

/** An after-completion occurrence's window: from its due date (or time), open until done. */
export function afterWindow(s: RuleSpec, due: CivilDate, ctx: WindowCtx): Window {
  const zone = zoneOf(s, ctx);
  const at = s.afterAt ? resolve(due, s.afterAt, zone) : null;
  return { start: at ?? dayBounds(due, zone, ctx.rollover).start, end: null, at, deadlineDate: null, zone };
}

