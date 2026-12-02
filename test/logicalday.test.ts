// R44: what you did is dated by your day, wherever it's compared with today. Your day
// runs from your rollover (04:00 unless you change it) to the next, so something done
// at 1:30 AM belongs to the day you were finishing. These cases are chosen so the
// calendar date of the moment would give a different answer: a waiting task's days, a
// project's quiet days, an area's next review, Insights' weeks; with other rollovers,
// in other time zones and across both daylight-saving changes. Calendar dates stay
// where they're right (appointments, routine windows, scheduled and due dates): nothing
// here reads those.

import { describe, expect, it } from 'vitest';
import { logicalDate } from '../shared/time/logicalday';
import { resolve } from '../shared/time/zone';
import { waitSignals } from '../shared/tasks/commitments';
import { areaReviewDue, projectFlags } from '../shared/tasks/projects';
import { insights } from '../shared/intel/insights';
import { weeklySummary } from '../shared/intel/briefing';
import { NY, mkArea, mkProject, mkTask, mkWorld } from './factories';

const KOLKATA = 'Asia/Kolkata', AUCKLAND = 'Pacific/Auckland', LONDON = 'Europe/London';
/** a wall-clock time where you are, as the instant it was recorded at */
const at = (date: string, time: string, zone = NY) => resolve(date, time, zone).toISOString();

describe('the logical day of a moment', () => {
  it('between midnight and the rollover it is the day before; from the rollover on, the calendar day', () => {
    expect(logicalDate(new Date(at('2026-12-02', '01:30')), NY, '04:00')).toBe('2026-12-01');
    expect(logicalDate(new Date(at('2026-12-02', '03:59')), NY, '04:00')).toBe('2026-12-01');
    expect(logicalDate(new Date(at('2026-12-02', '04:00')), NY, '04:00')).toBe('2026-12-02');
  });

  it('follows the rollover you choose', () => {
    const half = new Date(at('2026-12-02', '05:30'));
    expect(logicalDate(half, NY, '06:00')).toBe('2026-12-01');
    expect(logicalDate(half, NY, '04:00')).toBe('2026-12-02');
    // midnight: your day is the calendar day
    expect(logicalDate(new Date(at('2026-12-02', '00:30')), NY, '00:00')).toBe('2026-12-02');
  });

  it('is worked out where you are', () => {
    const instant = new Date('2026-12-02T07:30:00Z'); // 02:30 in New York, 13:00 in Kolkata, 20:30 in Auckland
    expect(logicalDate(instant, NY, '04:00')).toBe('2026-12-01');
    expect(logicalDate(instant, KOLKATA, '04:00')).toBe('2026-12-02');
    expect(logicalDate(instant, AUCKLAND, '04:00')).toBe('2026-12-02');
    // 02:30 on the 2nd in Auckland (UTC+13 in December) is still the 1st's day there
    expect(logicalDate(new Date('2026-12-01T13:30:00Z'), AUCKLAND, '04:00')).toBe('2026-12-01');
  });

  it('springing forward: the skipped hour, and a rollover inside it', () => {
    // New York, 14 March 2027: 2:00 becomes 3:00
    expect(logicalDate(new Date(at('2027-03-14', '01:30')), NY, '04:00')).toBe('2027-03-13');
    expect(logicalDate(new Date(at('2027-03-14', '03:30')), NY, '04:00')).toBe('2027-03-13');
    expect(logicalDate(new Date(at('2027-03-14', '04:00')), NY, '04:00')).toBe('2027-03-14');
    // a 02:30 rollover never happens that night: the day starts when the clock passes it (at 3:00)
    expect(logicalDate(new Date('2027-03-14T06:59:00Z'), NY, '02:30')).toBe('2027-03-13'); // 01:59 EST
    expect(logicalDate(new Date('2027-03-14T07:00:00Z'), NY, '02:30')).toBe('2027-03-14'); // 03:00 EDT
    // London, 28 March 2027: 1:00 becomes 2:00
    expect(logicalDate(new Date('2027-03-28T00:30:00Z'), LONDON, '04:00')).toBe('2027-03-27');
    expect(logicalDate(new Date('2027-03-28T03:00:00Z'), LONDON, '04:00')).toBe('2027-03-28'); // 04:00 BST
  });

  it('falling back: 1:30 happens twice, and both belong to the same day', () => {
    // New York, 1 November 2026: 2:00 becomes 1:00
    const first = new Date('2026-11-01T05:30:00Z'), second = new Date('2026-11-01T06:30:00Z'); // 01:30 EDT, 01:30 EST
    expect([logicalDate(first, NY, '04:00'), logicalDate(second, NY, '04:00')]).toEqual(['2026-10-31', '2026-10-31']);
    expect([logicalDate(first, NY, '01:00'), logicalDate(second, NY, '01:00')]).toEqual(['2026-11-01', '2026-11-01']);
    expect(logicalDate(new Date('2026-11-01T04:30:00Z'), NY, '01:00')).toBe('2026-10-31'); // 00:30 EDT
  });
});

describe('Waiting On: how long it has been waiting', () => {
  const handedOff = (since: string) => mkTask({ title: 'Quote for the fence', status: 'waiting', waitingSince: since, createdAt: since });

  it('handed off at 12:30 AM: none at 1 AM, one day the next morning (by the calendar it was none, and -1 in Ask)', () => {
    const t = handedOff(at('2026-12-02', '00:30'));
    expect(waitSignals(t, '2026-12-01', NY, '04:00').days).toBe(0); // 1 AM on the 2nd: still the 1st
    expect(waitSignals(t, '2026-12-02', NY, '04:00').days).toBe(1); // 10 AM on the 2nd
    expect(waitSignals(t, '2026-12-02', NY, '00:00').days).toBe(0); // a midnight rollover: the calendar day
  });

  it('across springing forward: handed off at 3:30 AM on the short night is the day before', () => {
    const t = handedOff(at('2027-03-14', '03:30'));
    expect(waitSignals(t, '2027-03-14', NY, '04:00').days).toBe(1);
  });

  it('where you are: the same moment is a different day in Kolkata', () => {
    const t = handedOff('2026-12-01T21:00:00Z'); // 02:30 on the 2nd in Kolkata, 16:00 on the 1st in New York
    expect(waitSignals(t, '2026-12-02', KOLKATA, '04:00').days).toBe(1);
    expect(waitSignals(t, '2026-12-02', NY, '04:00').days).toBe(1);
    expect(waitSignals(t, '2026-12-02', KOLKATA, '02:00').days).toBe(0); // with a 2 AM rollover it's the 2nd there
  });
});

describe('a project going quiet', () => {
  const quietSince = (iso: string) => mkProject({ name: 'Garden shed', updatedAt: iso, health: { stallDays: 15 } });
  const stalled = (p: ReturnType<typeof quietSince>, rollover: string, zone = NY) =>
    projectFlags(p, [mkTask({ title: 'Order the timber', projectId: p.id, updatedAt: p.updatedAt, createdAt: p.updatedAt })], { today: '2026-12-16', zone, rollover, selfId: null })
      .filter((f) => f.rule === 'stalled');

  it('last touched at 1:30 AM counts from the day before: 15 quiet days, not 14', () => {
    expect(stalled(quietSince(at('2026-12-02', '01:30')), '04:00')).toEqual([{ rule: 'stalled', days: 15 }]);
    expect(stalled(quietSince(at('2026-12-02', '01:30')), '00:00')).toEqual([]);
    expect(stalled(quietSince(at('2026-12-02', '04:30')), '04:00')).toEqual([]);
  });

  it('falling back: touched at the second 1:30, still the day before', () => {
    const p = mkProject({ name: 'Garden shed', updatedAt: '2026-11-01T06:30:00Z', health: { stallDays: 15 } }); // 01:30 EST
    const flags = projectFlags(p, [mkTask({ title: 'Order the timber', projectId: p.id, updatedAt: p.updatedAt, createdAt: p.updatedAt })],
      { today: '2026-11-15', zone: NY, rollover: '04:00', selfId: null }).filter((f) => f.rule === 'stalled');
    expect(flags).toEqual([{ rule: 'stalled', days: 15 }]); // from 31 October
  });
});

describe('an area review', () => {
  const reviewed = (iso: string) => mkArea({ name: 'Home', reviewEveryDays: 7, lastReviewedAt: iso });

  it('reviewed at 1:30 AM: the next is due a week from the day you were finishing', () => {
    const a = reviewed(at('2026-12-02', '01:30'));
    expect(areaReviewDue(a, '2026-12-08', NY, '04:00')).toEqual({ due: true, nextOn: '2026-12-08' });
    expect(areaReviewDue(a, '2026-12-08', NY, '00:00')).toEqual({ due: false, nextOn: '2026-12-09' });
  });

  it('in Auckland, by Auckland’s day', () => {
    const a = reviewed('2026-12-01T13:30:00Z'); // 02:30 on the 2nd in Auckland (UTC+13)
    expect(areaReviewDue(a, '2026-12-08', AUCKLAND, '04:00').nextOn).toBe('2026-12-08');
    expect(areaReviewDue(a, '2026-12-08', AUCKLAND, '02:00').nextOn).toBe('2026-12-09');
  });
});

describe('Insights: the week something was finished in', () => {
  // weeks start on Monday; Monday 30 November at 1:30 AM is still Sunday's day, so last week's
  const finished = (completedAt: string) => mkTask({ title: 'File the receipts', status: 'done', completedAt, createdAt: '2026-11-20T15:00:00Z' });
  const weekly = (rollover: string, tasks = [finished(at('2026-11-30', '01:30'))]) => {
    const s = insights({ today: '2026-12-02', zone: NY, rollover, weekStart: 1, weeks: 2, selfId: null, health: null,
      tasks, timeEntries: [], projects: [], areas: [], routines: [] }).find((x) => x.id === 'completed')!;
    return s.table.rows.map((r) => [r[0], r[1]]);
  };

  it('finished at 1:30 AM on Monday counts in the week before', () => {
    expect(weekly('04:00')).toEqual([['2026-11-23', 1], ['2026-11-30', 0]]);
    expect(weekly('00:00')).toEqual([['2026-11-23', 0], ['2026-11-30', 1]]);
    expect(weekly('04:00', [finished(at('2026-11-30', '04:30'))])).toEqual([['2026-11-23', 0], ['2026-11-30', 1]]);
  });
});

describe('the weekly summary: what you finished this week', () => {
  const done = (completedAt: string) => mkTask({ title: 'File the receipts', status: 'done', completedAt, createdAt: '2026-11-20T15:00:00Z' });

  it('at 1 AM, something finished at 12:30 AM is in (by the calendar it was "tomorrow" and left out)', () => {
    const w = mkWorld({ now: at('2026-12-02', '01:00'), tasks: [done(at('2026-12-02', '00:30'))] });
    expect(w.day.today).toBe('2026-12-01');
    expect(weeklySummary(w, new Map()).done.map((t) => t.title)).toEqual(['File the receipts']);
  });

  it('a week on, finished at 1:30 AM on the first day is the day before the week, so out', () => {
    const w = mkWorld({ now: at('2026-12-09', '10:00'), tasks: [done(at('2026-12-02', '01:30')), done(at('2026-12-02', '04:30'))] });
    expect(weeklySummary(w, new Map()).done.map((t) => t.completedAt)).toEqual([at('2026-12-02', '04:30')]);
  });
});
