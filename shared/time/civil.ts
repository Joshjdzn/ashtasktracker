// Civil (calendar) dates as 'YYYY-MM-DD' strings and wall-clock times as 'HH:MM'.
// No time zones here: arithmetic on dates is done on the calendar itself, so a
// day is always a day, whatever the clocks do. Zones live in zone.ts.

export type CivilDate = string; // 'YYYY-MM-DD'
export type WallTime = string; // 'HH:MM'

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A real calendar day between 1900 and 2199 (so 2/31 and year 0 are refused). */
export function isRealDate(s: unknown): s is CivilDate {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2199 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

export function isWallTime(s: unknown): s is WallTime {
  return typeof s === 'string' && TIME_RE.test(s);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parts(date: CivilDate): { y: number; m: number; d: number } {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error(`not a date: ${date}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function fromParts(y: number, m: number, d: number): CivilDate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Days after (or before, if negative) a date, on the calendar. */
export function addDays(date: CivilDate, n: number): CivilDate {
  const { y, m, d } = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return fromParts(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: CivilDate): number {
  const { y, m, d } = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Minutes since midnight for 'HH:MM'. */
export function minutesOf(time: WallTime): number {
  const m = TIME_RE.exec(time);
  if (!m) throw new Error(`not a time: ${time}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Whole days from `a` to `b` (negative if b is earlier). */
export function daysBetween(a: CivilDate, b: CivilDate): number {
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}

/** The first day of the week containing `date`, for weeks starting on `weekStart` (0 = Sunday). */
export function weekStartOf(date: CivilDate, weekStart: number): CivilDate {
  return addDays(date, -((weekdayOf(date) - weekStart + 7) % 7));
}

/** The first day of the month containing `date`. */
export function monthStartOf(date: CivilDate): CivilDate {
  const { y, m } = parts(date);
  return fromParts(y, m, 1);
}

/** Months after a date's month (the day clamped to the month's length). */
export function addMonths(date: CivilDate, n: number): CivilDate {
  const { y, m, d } = parts(date);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  return fromParts(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** Whole months between the months of two dates. */
export function monthsBetween(a: CivilDate, b: CivilDate): number {
  const pa = parts(a), pb = parts(b);
  return (pb.y - pa.y) * 12 + (pb.m - pa.m);
}

/** 'HH:MM' plus minutes, within the day (wraps past midnight). */
export function addMinutesToTime(time: WallTime, minutes: number): WallTime {
  const t = ((minutesOf(time) + minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
