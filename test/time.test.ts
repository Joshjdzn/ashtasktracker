import { describe, expect, it } from 'vitest';
import { addDays, isRealDate, weekdayOf } from '../shared/time/civil';
import { civilOf, offsetMinutes, resolve } from '../shared/time/zone';
import { dayBounds, logicalDate } from '../shared/time/logicalday';

describe('civil dates', () => {
  it('accepts only real days', () => {
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2028-02-29')).toBe(true);
    expect(isRealDate('2026-02-29')).toBe(false);
    expect(isRealDate('2026-02-31')).toBe(false);
    expect(isRealDate('0000-01-01')).toBe(false);
    expect(isRealDate('2026-1-1')).toBe(false);
  });
  it('adds days on the calendar, across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(weekdayOf('2026-12-01')).toBe(2); // Tuesday
  });
});

describe('zones: compatible disambiguation (docs/recurrence.md §6)', () => {
  const at = (date: string, time: string, zone: string) => {
    const d = resolve(date, time, zone);
    return { iso: d.toISOString(), local: civilOf(d, zone) };
  };
  it('resolves an ordinary time', () => {
    expect(at('2026-12-01', '10:00', 'America/New_York').iso).toBe('2026-12-01T15:00:00.000Z');
  });
  it('moves a time inside a spring-forward gap FORWARD, in every zone', () => {
    expect(at('2026-03-08', '02:30', 'America/New_York').local).toEqual({ date: '2026-03-08', time: '03:30' });
    expect(at('2026-03-29', '01:30', 'Europe/London').local).toEqual({ date: '2026-03-29', time: '02:30' });
    expect(at('2026-10-04', '02:15', 'Australia/Lord_Howe').local).toEqual({ date: '2026-10-04', time: '02:45' }); // 30-minute gap
  });
  it('takes the EARLIER instant when a time happens twice', () => {
    const r = at('2026-11-01', '01:30', 'America/New_York');
    expect(r.iso).toBe('2026-11-01T05:30:00.000Z'); // 01:30 EDT, not EST
    expect(offsetMinutes('America/New_York', Date.parse(r.iso))).toBe(-240);
  });
  it('copes with zones without DST and with odd offsets', () => {
    expect(at('2026-06-01', '09:00', 'Asia/Kolkata').iso).toBe('2026-06-01T03:30:00.000Z');
    expect(at('2026-06-01', '09:00', 'Pacific/Chatham').iso).toBe('2026-05-31T20:15:00.000Z');
  });
  it("doesn't crash on a day that never existed (Apia skipped 12/30/2011)", () => {
    expect(() => resolve('2011-12-30', '10:00', 'Pacific/Apia')).not.toThrow();
  });
});

describe('the logical day', () => {
  it('counts 1 AM toward the day being finished, with a 4 AM rollover', () => {
    expect(logicalDate(new Date('2026-12-02T06:30:00Z'), 'America/New_York', '04:00')).toBe('2026-12-01'); // 1:30 AM ET
    expect(logicalDate(new Date('2026-12-02T09:30:00Z'), 'America/New_York', '04:00')).toBe('2026-12-02'); // 4:30 AM ET
  });
  it('bounds a logical day from rollover to rollover, across DST', () => {
    // clocks spring forward at 2 AM on 3/8, inside the logical day that starts 3/7 at 4 AM EST
    const b = dayBounds('2026-03-07', 'America/New_York', '04:00');
    expect(b.start.toISOString()).toBe('2026-03-07T09:00:00.000Z'); // 4 AM EST
    expect(b.end.toISOString()).toBe('2026-03-08T08:00:00.000Z'); // 4 AM EDT
    expect(b.end.getTime() - b.start.getTime()).toBe(23 * 3_600_000);
  });
});
