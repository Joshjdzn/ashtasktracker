// Time zones, on Intl alone (no zone library), with one rule for the hard
// cases, the same as Temporal's 'compatible' disambiguation:
//   · a wall time that doesn't exist (spring forward) moves FORWARD by the gap
//   · a wall time that happens twice (fall back) takes the EARLIER instant
//
// Specular's instantIn() resolves gaps backward in New York but forward in
// London (it depends on the sign of the UTC offset). This module checks for a
// gap explicitly instead, so the answer is the same in every zone. See
// docs/recurrence.md §6.

import { type CivilDate, type WallTime, fromParts, minutesOf, parts } from './civil';

const formatters = new Map<string, Intl.DateTimeFormat>();
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

export function isValidZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The zone's offset from UTC, in minutes, at an instant (New York in winter: -300). */
export function offsetMinutes(zone: string, at: number): number {
  const off = at >= CIVIL_SINCE ? steadyOffset(zone, Math.floor(at / DAY_MS)) : null;
  return off ?? intlOffset(zone, at);
}

/** offsetMinutes, from Intl. */
function intlOffset(zone: string, at: number): number {
  let f = offsetFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    offsetFormatters.set(zone, f);
  }
  const name = f.formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m) return 0; // "GMT" itself
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -mins : mins;
}

// civilOf is called for every date shown or counted, so it has a fast path. For each zone and UTC day it asks Intl
// for the offset at the day's start, middle and end; when they agree (every day but the few with a clock change),
// the date and time are worked out from the offset. Otherwise, and for instants before 1980 (offsets then could
// include seconds, like Monrovia's -0:44:30), Intl answers each one.
const CIVIL_SINCE = Date.UTC(1980, 0, 1);
const DAY_MS = 86_400_000;
const steadyOffsets = new Map<string, number | null>();
const two = (n: number) => (n < 10 ? `0${n}` : String(n));

/** The zone's offset through one whole UTC day, or null when it changes that day. */
function steadyOffset(zone: string, day: number): number | null {
  const key = `${zone} ${day}`;
  let off = steadyOffsets.get(key);
  if (off === undefined) {
    const t = day * DAY_MS, a = intlOffset(zone, t);
    off = a === intlOffset(zone, t + DAY_MS / 2) && a === intlOffset(zone, t + DAY_MS - 1) ? a : null;
    if (steadyOffsets.size >= 20_000) steadyOffsets.clear();
    steadyOffsets.set(key, off);
  }
  return off;
}

/** The calendar date and wall time an instant shows in a zone. */
export function civilOf(at: Date | number, zone: string): { date: CivilDate; time: WallTime } {
  const ms = typeof at === 'number' ? at : at.getTime();
  const off = ms >= CIVIL_SINCE ? steadyOffset(zone, Math.floor(ms / DAY_MS)) : null;
  if (off === null) return civilNow(ms, zone);
  const l = new Date(ms + off * 60_000);
  return { date: fromParts(l.getUTCFullYear(), l.getUTCMonth() + 1, l.getUTCDate()), time: `${two(l.getUTCHours())}:${two(l.getUTCMinutes())}` };
}

function civilNow(at: number, zone: string): { date: CivilDate; time: WallTime } {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    formatters.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: fromParts(Number(p.year), Number(p.month), Number(p.day)), time: `${p.hour}:${p.minute}` };
}

/**
 * The instant a wall-clock date and time means in a zone, with 'compatible'
 * disambiguation (gaps forward, overlaps earlier).
 */
export function resolve(date: CivilDate, time: WallTime, zone: string): Date {
  const { y, m, d } = parts(date);
  const local = Date.UTC(y, m - 1, d) + minutesOf(time) * 60_000; // the wall time, read as if it were UTC
  const DAY = 86_400_000;
  const before = offsetMinutes(zone, local - DAY);
  const after = offsetMinutes(zone, local + DAY);
  const valid: number[] = [];
  for (const off of new Set([before, after])) {
    const t = local - off * 60_000;
    if (offsetMinutes(zone, t) === off) valid.push(t);
  }
  if (valid.length) return new Date(Math.min(...valid)); // one answer, or the earlier of two (overlap)
  // a gap: read the wall time with the offset in force before the change, which lands after it
  return new Date(local - before * 60_000);
}

/** "ET", "GMT+1"… the short name a zone shows at an instant. */
export function zoneAbbr(zone: string, at: Date | number = Date.now()): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
    .formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? zone;
  return name.replace(/^E[SD]T$/, 'ET').replace(/^C[SD]T$/, 'CT').replace(/^M[SD]T$/, 'MT').replace(/^P[SD]T$/, 'PT');
}
