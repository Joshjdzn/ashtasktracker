// The recurrence engine, against its contract (docs/recurrence.md): each edge
// case the engine owns (E-numbers from §15; the server's own are in
// test/routines.test.ts), the DST matrix across nine zones, and property tests.

import { describe as group, expect, it } from 'vitest';
import fc from 'fast-check';
import { addDays, daysBetween, weekdayOf } from '../shared/time/civil';
import { civilOf, resolve } from '../shared/time/zone';
import { type RuleSpec, type RuleVersion, RuleSpecSchema, spec, WEEKDAY_CODES } from '../shared/recurrence/rule';
import { expand, type PauseRange } from '../shared/recurrence/expand';
import type { WindowCtx } from '../shared/recurrence/window';
import { plan, planNext } from '../shared/recurrence/plan';
import { nextDue } from '../shared/recurrence/next';
import { progressLabel, progressState } from '../shared/recurrence/progress';
import { describe as say } from '../shared/recurrence/describe';
import { parseRecurrence } from '../shared/recurrence/parse';
import { agenda } from '../shared/recurrence/agenda';
import { InexpressibleRule, fromRRule, toRRule } from '../shared/recurrence/rrule';

const NY = 'America/New_York';
const ctxNY: WindowCtx = { zone: NY, rollover: '04:00', weekStart: 1 };
const base = (s: Partial<RuleSpec> & { startDate: string }, from = s.startDate, until: string | null = null): RuleVersion => ({ layer: 'base', effectiveFrom: from, effectiveUntil: until, spec: spec(s) });
const dates = (v: RuleVersion[] | RuleVersion, from: string, to: string, ws = 1, pauses: PauseRange[] = []) => expand(Array.isArray(v) ? v : [v], pauses, from, to, ws).map((s) => s.date);
const keys = (v: RuleVersion[] | RuleVersion, from: string, to: string, ws = 1, pauses: PauseRange[] = []) => expand(Array.isArray(v) ? v : [v], pauses, from, to, ws).map((s) => s.key);
const iso = (d: Date) => d.toISOString().slice(0, 16);

group('edge cases the engine owns (docs/recurrence.md §15)', () => {
  const messages = base({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening' }] });

  it('E1 daily at 10:00 and 22:00: two independent occurrences, each with its own window', () => {
    const p = plan([messages], [], '2026-12-01', '2026-12-03', ctxNY);
    expect(p.map((x) => x.slot.key)).toEqual(['2026-12-01T10:00', '2026-12-01T22:00', '2026-12-02T10:00', '2026-12-02T22:00']);
    expect(p.map((x) => x.slot.label)).toEqual(['Morning', 'Evening', 'Morning', 'Evening']);
    expect(p.every((x) => x.window.end! > x.window.start)).toBe(true);
  });
  it('E2 the 10:00 window ends at 13:00; the 22:00 one is unaffected', () => {
    const [m, e] = plan([messages], [], '2026-12-01', '2026-12-02', ctxNY);
    expect([iso(m!.window.start), iso(m!.window.end!)]).toEqual(['2026-12-01T15:00', '2026-12-01T18:00']); // 10:00–13:00 EST
    expect(iso(e!.window.start)).toBe('2026-12-02T03:00'); // 22:00 EST
  });
  it('E3 the evening window runs to the 4 AM rollover, so 00:30 is on time', () => {
    const e = plan([messages], [], '2026-12-01', '2026-12-02', ctxNY)[1]!;
    expect(iso(e.window.end!)).toBe('2026-12-02T09:00'); // 04:00 EST
    expect(resolve('2026-12-02', '00:30', NY) < e.window.end!).toBe(true);
  });
  it('E5/E6 monthly on the 31st: clamped to short months, or only 31-day months', () => {
    const clamp = base({ startDate: '2027-01-31', freq: 'monthly', byMonthDay: [31] });
    expect(dates(clamp, '2027-01-01', '2027-05-01')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(dates(clamp, '2028-02-01', '2028-03-01')).toEqual(['2028-02-29']);
    const skip = base({ startDate: '2027-01-31', freq: 'monthly', byMonthDay: [31], overflow: 'skip' });
    expect(dates(skip, '2027-01-01', '2027-06-01')).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
    // the start date's own day, without BYMONTHDAY, behaves the same
    expect(dates(base({ startDate: '2027-01-31', freq: 'monthly' }), '2027-02-01', '2027-03-01')).toEqual(['2027-02-28']);
  });
  it('E7 yearly on 2/29: 2/28 in common years', () => {
    const v = base({ startDate: '2024-02-29', freq: 'yearly' });
    expect(dates(v, '2026-01-01', '2029-01-01')).toEqual(['2026-02-28', '2027-02-28', '2028-02-29']);
  });
  it('E8 the last weekday of the month', () => {
    const v = base({ startDate: '2026-01-01', freq: 'monthly', byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'], bySetPos: [-1] });
    const got = dates(v, '2026-01-01', '2026-06-01');
    expect(got).toContain('2026-01-30');
    expect(got).toContain('2026-05-29');
    expect(got).toHaveLength(5);
  });
  it('E9 the 2nd Tuesday of every month', () => {
    expect(dates(base({ startDate: '2026-12-01', freq: 'monthly', byWeekday: ['2TU'] }), '2026-12-01', '2027-03-01')).toEqual(['2026-12-08', '2027-01-12', '2027-02-09']);
  });
  it('E10 every other week Mon+Thu: parity follows the start date’s week, for either week start', () => {
    const v = base({ startDate: '2026-11-29', freq: 'weekly', interval: 2, byWeekday: ['MO', 'TH'] }); // a Sunday
    expect(dates(v, '2026-11-29', '2026-12-28', 0)).toEqual(['2026-11-30', '2026-12-03', '2026-12-14', '2026-12-17']);
    expect(dates(v, '2026-11-29', '2026-12-28', 1)).toEqual(['2026-12-07', '2026-12-10', '2026-12-21', '2026-12-24']);
  });
  it('E11/E12 daily 02:30 in New York across spring forward: 03:30 EDT that day, 02:30 EDT the next', () => {
    const p = plan([base({ startDate: '2026-03-07', freq: 'daily', times: [{ at: '02:30' }] })], [], '2026-03-07', '2026-03-10', ctxNY);
    expect(p.map((x) => civilOf(x.window.at!, NY).time)).toEqual(['02:30', '03:30', '02:30']);
    expect(p.map((x) => x.slot.key)).toEqual(['2026-03-07T02:30', '2026-03-08T02:30', '2026-03-09T02:30']);
  });
  it('E13 daily 01:30 on the fall-back night: one occurrence, at 01:30 EDT', () => {
    const p = plan([base({ startDate: '2026-11-01', freq: 'daily', times: [{ at: '01:30' }] })], [], '2026-11-01', '2026-11-02', ctxNY);
    expect(p).toHaveLength(1);
    expect(p[0]!.window.at!.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });
  it('E14 Lord Howe’s 30-minute gap: 02:15 becomes 02:45', () => {
    const LH = 'Australia/Lord_Howe';
    const p = plan([base({ startDate: '2026-10-04', freq: 'daily', times: [{ at: '02:15' }] })], [], '2026-10-04', '2026-10-05', { ...ctxNY, zone: LH });
    expect(civilOf(p[0]!.window.at!, LH).time).toBe('02:45');
  });
  it('E15 Samoa skipped 12/30/2011: no occurrence that day, and no crash', () => {
    const p = plan([base({ startDate: '2011-12-28', freq: 'daily', times: [{ at: '10:00' }] })], [], '2011-12-28', '2012-01-02', { ...ctxNY, zone: 'Pacific/Apia' });
    expect(p.map((x) => x.slot.date)).toEqual(['2011-12-28', '2011-12-29', '2011-12-31', '2012-01-01']);
  });
  it('E17 a fixed New York call shows at 15:00 for someone in London, instant unchanged', () => {
    const call = base({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00' }], tz: NY });
    const p = plan([call], [], '2026-12-01', '2026-12-02', { ...ctxNY, zone: 'Europe/London' });
    expect(civilOf(p[0]!.window.at!, 'Europe/London').time).toBe('15:00');
    // a floating one follows you
    const floating = base({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00' }] });
    expect(civilOf(plan([floating], [], '2026-12-01', '2026-12-02', { ...ctxNY, zone: 'Europe/London' })[0]!.window.at!, 'Europe/London').time).toBe('10:00');
  });
  it('E21/E22 a temporary exception wins inside its range; a pause wins over both', () => {
    const b = base({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00' }, { at: '22:00' }] });
    const o: RuleVersion = { layer: 'override', effectiveFrom: '2026-12-20', effectiveUntil: '2027-01-03', spec: spec({ startDate: '2026-12-20', freq: 'daily', times: [{ at: '12:00' }, { at: '20:00' }] }) };
    const k = keys([b, o], '2026-12-19', '2027-01-04', 1, [{ startsOn: '2026-12-24', endsOn: '2026-12-26' }]);
    expect(k.slice(0, 4)).toEqual(['2026-12-19T10:00', '2026-12-19T22:00', '2026-12-20T12:00', '2026-12-20T20:00']);
    expect(k.some((x) => x.startsWith('2026-12-24') || x.startsWith('2026-12-25') || x.startsWith('2026-12-26'))).toBe(false);
    expect(k.slice(-4)).toEqual(['2027-01-02T12:00', '2027-01-02T20:00', '2027-01-03T10:00', '2027-01-03T22:00']);
  });
  it('E26/E27 after completion, done 20 days late: from the completion, or from when it was due', () => {
    const s = spec({ startDate: '2026-01-01', mode: 'after_completion', freq: null, afterInterval: 90, afterUnit: 'day' });
    const last = { seq: 1, dueDate: '2026-01-01', doneOn: '2026-01-21' };
    expect(nextDue(s, last, '2026-01-21').date).toBe('2026-04-21');
    expect(nextDue({ ...s, afterAnchor: 'due' }, last, '2026-01-21').date).toBe('2026-04-01');
    expect(nextDue({ ...s, afterAnchor: 'due' }, last, '2026-05-01').date).toBe('2026-06-30'); // the first after today
    expect(nextDue(s, null, '2026-01-01')).toEqual({ seq: 1, key: 'n:1', date: '2026-01-01' });
    expect(planNext(base(s), last, '2026-01-21', ctxNY).window.end).toBeNull(); // open until done
  });
  it('E28/E29/E41/E42 goals and measures: done at the target, ✓✓ at the stretch, partial progress kept', () => {
    expect(progressState('count', 2, 3, 4)).toMatchObject({ done: false, fraction: 2 / 3 });
    expect(progressState('count', 3, 3, 4)).toMatchObject({ done: true, stretched: false });
    expect(progressState('count', 4, 3, 4)).toMatchObject({ done: true, stretched: true });
    expect(progressLabel('duration', 95, 150, null)).toBe('95 of 150 min');
    expect(progressState('duration', 95, 150, null).done).toBe(false);
  });
  it('E30 count = 10: the series ends at its 10th slot, even with some paused', () => {
    const v = base({ startDate: '2026-12-01', freq: 'daily', count: 10 });
    expect(dates(v, '2026-12-01', '2027-01-01')).toHaveLength(10);
    const withPause = dates(v, '2026-12-01', '2027-01-01', 1, [{ startsOn: '2026-12-03', endsOn: '2026-12-05' }]);
    expect(withPause).toHaveLength(7);
    expect(withPause[withPause.length - 1]).toBe('2026-12-10');
    // asking for just the end of the range still knows where the series stops
    expect(dates(v, '2026-12-08', '2027-01-01')).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
  });
  it('E31 an end date mid-month with BYSETPOS: the set is the whole month’s, then the end date filters', () => {
    const last = base({ startDate: '2026-01-01', endDate: '2026-01-20', freq: 'monthly', byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'], bySetPos: [-1] });
    expect(dates(last, '2026-01-01', '2026-03-01')).toEqual([]);
    const first = base({ startDate: '2026-01-01', endDate: '2026-01-20', freq: 'monthly', byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'], bySetPos: [1] });
    expect(dates(first, '2026-01-01', '2026-03-01')).toEqual(['2026-01-01']);
  });
  it('E35 a new routine starts with whatever is still open: made at 10:30, this morning’s session counts; made at 13:30, it starts tonight', () => {
    const ctx = { zone: 'America/New_York', rollover: '04:00', weekStart: 1 };
    const made = (at: string) => {
      const r = { id: 1, key: null, title: 'Texts', description: '', groupId: null, areaId: null, projectId: null, preset: 'communication' as const, status: 'active' as const,
        priority: 'normal' as const, necessity: 'must' as const, channel: null, missedPolicy: 'expire' as const, template: {}, estimateMin: null, notify: null, lastCompletedAt: null,
        lastOccurrence: null, personId: null, prepFor: null, originDate: null, creates: 'task' as const, templateId: null, carryCap: null, rank: 'm', createdAt: at, updatedAt: at, deletedAt: null, version: 1,
        rules: [{ id: 1, key: null, layer: 'base' as const, effectiveFrom: '2026-12-01', effectiveUntil: null,
          spec: spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '10:00', label: 'Morning', after: 180 }, { at: '22:00', label: 'Evening' }] }) }] };
      return agenda({ routines: [r], pauses: [], rows: new Map(), from: '2026-12-01', to: '2026-12-01', now: new Date(at), ctx }).map((o) => o.task.occurrenceKey);
    };
    expect(made('2026-12-01T15:30:00Z')).toEqual(['2026-12-01T10:00', '2026-12-01T22:00']); // 10:30 ET
    expect(made('2026-12-01T18:30:00Z')).toEqual(['2026-12-01T22:00']); // 13:30 ET: the morning window has closed
    expect(made('2026-12-02T04:00:00Z')).toEqual(['2026-12-01T22:00']); // 23:00 ET: tonight's is open until 4 AM
  });
  it('a goal week shows on every day of it: on Tuesday, this week’s (from Monday) is today’s, planned or not', () => {
    const ctx = { zone: 'America/New_York', rollover: '04:00', weekStart: 1 };
    const r = { id: 2, key: null, title: 'Gym', description: '', groupId: null, areaId: null, projectId: null, preset: 'habit' as const, status: 'active' as const,
      priority: 'normal' as const, necessity: 'optional' as const, channel: null, missedPolicy: 'expire' as const, template: {}, estimateMin: null, notify: null, lastCompletedAt: null,
      lastOccurrence: null, personId: null, prepFor: null, originDate: null, creates: 'task' as const, templateId: null, carryCap: null, rank: 'm', createdAt: '2026-11-20T12:00:00.000Z', updatedAt: '2026-11-20T12:00:00.000Z', deletedAt: null, version: 1,
      rules: [{ id: 2, key: null, layer: 'base' as const, effectiveFrom: '2026-11-20', effectiveUntil: null, spec: spec({ startDate: '2026-11-20', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 4 }) }] };
    const keys = (from: string, to: string) => agenda({ routines: [r], pauses: [], rows: new Map(), from, to, now: new Date('2026-12-01T15:00:00Z'), ctx }).map((o) => o.task.occurrenceKey);
    expect(keys('2026-12-01', '2026-12-01')).toEqual(['g:2026-11-30']);
    expect(keys('2026-12-01', '2026-12-14')).toEqual(['g:2026-11-30', 'g:2026-12-07', 'g:2026-12-14']);
  });
  it('a rule says what it needs, in plain words (moved here from docs/schema-checks.sql)', () => {
    const issue = (p: Partial<RuleSpec>) => RuleSpecSchema.safeParse(spec({ startDate: '2026-12-01', ...p })).error?.issues[0]?.message;
    expect(issue({ freq: null })).toBe('Choose how often it repeats.');
    expect(issue({ mode: 'goal', freq: null, measure: 'count', target: 3 })).toBe('Choose a day, a week or a month for the goal.');
    expect(issue({ measure: 'quantity', target: 8 })).toBe('Say what you’re counting (glasses, pages…).');
    expect(issue({ mode: 'goal', freq: null, goalPeriod: 'day', measure: 'count', target: 8, stretch: 6 })).toBe('The stretch goal is at least the target.');
    expect(issue({ mode: 'after_completion', freq: null })).toBe('Say how long after it’s done the next one is due.');
    expect(issue({ times: [{ at: '10:00' }, { at: '10:00' }] })).toBe('Each time can appear once.');
    expect(issue({ mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3, stretch: 4 })).toBeUndefined();
  });
  it('E38 a 2/29 birthday with the year unknown (stored as 1904): 2/28 in common years', () => {
    expect(dates(base({ startDate: '1904-02-29', freq: 'yearly' }), '2027-01-01', '2029-01-01')).toEqual(['2027-02-28', '2028-02-29']);
  });
  it('E39/E40 duration and quantity: 20 timer minutes + 10 typed = done; 8 glasses, +9 then −2 reopens', () => {
    expect(progressState('duration', 20 + 10, 30, null).done).toBe(true);
    expect(progressState('quantity', 9, 8, null).done).toBe(true);
    expect(progressState('quantity', 9 - 2, 8, null).done).toBe(false);
  });
  it('E45 a goal week follows your week start (Sunday here)', () => {
    const g = base({ startDate: '2026-11-25', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3 });
    expect(keys(g, '2026-11-25', '2026-12-13', 0)).toEqual(['g:2026-11-22', 'g:2026-11-29', 'g:2026-12-06']);
    expect(keys(g, '2026-11-25', '2026-12-13', 1)).toEqual(['g:2026-11-23', 'g:2026-11-30', 'g:2026-12-07']);
    const w = plan([g], [], '2026-11-29', '2026-12-06', { ...ctxNY, weekStart: 0 })[0]!.window;
    expect([civilOf(w.start, NY), civilOf(w.end!, NY)]).toEqual([{ date: '2026-11-29', time: '04:00' }, { date: '2026-12-06', time: '04:00' }]);
  });
});

group('your routines, as rules (docs/recurrence.md §17)', () => {
  it('rent on the 1st, due on the 5th; the credit card around the 15th', () => {
    const rent = plan([base({ startDate: '2026-12-01', freq: 'monthly', byMonthDay: [1], deadlineDays: 4, tz: NY })], [], '2026-12-01', '2027-02-01', ctxNY);
    expect(rent.map((r) => [r.slot.date, r.window.deadlineDate])).toEqual([['2026-12-01', '2026-12-05'], ['2027-01-01', '2027-01-05']]);
    const card = plan([base({ startDate: '2026-12-15', freq: 'monthly', byMonthDay: [15], untimedWindow: 'flex', windowBeforeDays: 5, windowAfterDays: 5 })], [], '2026-12-01', '2027-01-01', ctxNY)[0]!;
    expect([civilOf(card.window.start, NY).date, civilOf(card.window.end!, NY).date]).toEqual(['2026-12-10', '2026-12-21']);
  });
  it('reading at 9 PM for 30 minutes, water 8 glasses a day, exercise 3 times a week', () => {
    expect(say(spec({ startDate: '2026-12-01', freq: 'daily', times: [{ at: '21:00' }], measure: 'duration', target: 30 }))).toBe('Every day at 9 PM · 30 min');
    expect(say(spec({ startDate: '2026-12-01', freq: 'daily', measure: 'quantity', target: 8, unit: 'glasses' }))).toBe('Every day · 8 glasses');
    expect(say(spec({ startDate: '2026-12-01', mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: 3, stretch: 4 }))).toBe('3 times a week, aim for 4');
  });
});

group('plain English, both ways', () => {
  const ctx = { today: '2026-12-01', now: '09:00', weekStart: 1 };
  const cases: [string, string][] = [
    ['every day at 10am and 10pm', 'Every day at 10 AM and 10 PM'],
    ['every weekday at 9', 'Every weekday at 9 AM'],
    ['every other week on mon and thu', 'Every other week on Monday and Thursday'],
    ['every 2nd tuesday', 'Monthly on the second Tuesday'],
    ['the last weekday of the month', 'Monthly on the last weekday'],
    ['every month on the 15th', 'Monthly on the 15th'],
    ['on the last day of the month', 'Monthly on the last day'],
    ['every year on feb 29', 'Every year on February 29 (February 28 in other years)'],
    ['3 times a week, aim for 4', '3 times a week, aim for 4'],
    ['150 min a week', '150 minutes a week'],
    ['8 glasses a day', 'Every day · 8 glasses'],
    ['90 days after done', '90 days after it’s done'],
    ['every 3 days', 'Every 3 days'],
    ['every saturday morning', 'Every Saturday at 9 AM'],
    ['every day at 9pm for 10 times', 'Every day at 9 PM · 10 times'],
    ['every monday until dec 31', 'Every Monday · until Dec 31, 2026'],
  ];
  for (const [text, expected] of cases) {
    it(`“${text}”`, () => {
      const p = parseRecurrence(text, ctx);
      expect(p.ok).toBe(true);
      expect(RuleSpecSchema.safeParse(p.spec).success).toBe(true);
      expect(say(p.spec)).toBe(expected);
    });
  }
  it('says when it doesn’t understand', () => expect(parseRecurrence('whenever I feel like it', ctx).ok).toBe(false));
});

// ── the DST matrix ────────────────────────────────────────────────────────

const ZONES = ['America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Apia', 'America/Sao_Paulo', 'Pacific/Chatham', 'UTC'];

group('the DST matrix (nine zones, a year of daily slots at awkward times)', () => {
  for (const zone of ZONES) {
    it(zone, () => {
      const ctx: WindowCtx = { zone, rollover: '04:00', weekStart: 1 };
      const from = zone === 'Pacific/Apia' ? '2011-06-01' : '2026-01-01';
      const to = addDays(from, 366);
      for (const at of ['00:30', '01:30', '02:15', '02:30', '03:00', '10:00', '22:00']) {
        const p = plan([base({ startDate: from, freq: 'daily', times: [{ at }] })], [], from, to, ctx);
        // one occurrence per civil day that exists, keyed by the civil slot
        expect(new Set(p.map((x) => x.slot.key)).size).toBe(p.length);
        for (let i = 0; i < p.length; i++) {
          const x = p[i]!;
          const local = civilOf(x.window.at!, zone);
          // a gap moves forward (never back to an earlier time), an overlap takes the earlier instant
          expect(local.date === x.slot.date ? local.time >= at : local.date > x.slot.date).toBe(true);
          const earlier = new Date(x.window.at!.getTime() - 3_600_000);
          if (civilOf(earlier, zone).date === x.slot.date && civilOf(earlier, zone).time === at) throw new Error(`overlap not resolved earlier in ${zone} on ${x.slot.date}`);
          expect(x.window.end! > x.window.start).toBe(true);
          if (i > 0) expect(x.window.at! > p[i - 1]!.window.at!).toBe(true);
        }
      }
      // untimed day windows abut exactly, whatever the clocks do
      const days = plan([base({ startDate: from, freq: 'daily' })], [], from, to, ctx);
      for (let i = 1; i < days.length; i++) {
        if (daysBetween(days[i - 1]!.slot.date, days[i]!.slot.date) === 1) expect(days[i]!.window.start.getTime()).toBe(days[i - 1]!.window.end!.getTime());
      }
    });
  }
});

// ── properties ────────────────────────────────────────────────────────────

const codes = fc.subarray([...WEEKDAY_CODES], { minLength: 0, maxLength: 7 });
const anyDate = fc.integer({ min: 0, max: 3000 }).map((n) => addDays('2024-01-01', n));
const times = fc.uniqueArray(fc.integer({ min: 0, max: 95 }).map((q) => `${String(Math.floor(q / 4)).padStart(2, '0')}:${String((q % 4) * 15).padStart(2, '0')}`), { maxLength: 3 }).map((xs) => xs.sort().map((at) => ({ at })));
const scheduleSpec = fc.record({
  freq: fc.constantFrom('daily', 'weekly', 'monthly', 'yearly') as fc.Arbitrary<RuleSpec['freq']>,
  interval: fc.integer({ min: 1, max: 4 }),
  byWeekday: codes,
  byMonthDay: fc.uniqueArray(fc.integer({ min: -3, max: 31 }).filter((n) => n !== 0), { maxLength: 2 }),
  byMonth: fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 2 }),
  bySetPos: fc.constantFrom<number[]>([], [], [], [1], [-1]),
  startDate: anyDate,
  endLen: fc.option(fc.integer({ min: 0, max: 600 })),
  count: fc.option(fc.integer({ min: 1, max: 40 })),
  overflow: fc.constantFrom('clamp', 'skip') as fc.Arbitrary<'clamp' | 'skip'>,
  times,
}).map((r): RuleSpec => spec({
  startDate: r.startDate, freq: r.freq, interval: r.interval, byWeekday: r.byWeekday, byMonthDay: r.freq === 'weekly' ? [] : r.byMonthDay,
  byMonth: r.byMonth, bySetPos: r.bySetPos, endDate: r.endLen === null ? null : addDays(r.startDate, r.endLen), count: r.count, overflow: r.overflow, times: r.times,
}));

group('properties (fixed seed, 10,000 cases)', () => {
  const opts = { seed: 42, numRuns: 10_000 };
  it('no duplicate keys; adjacent ranges compose; COUNT, the start and the end are respected', () => {
    fc.assert(fc.property(scheduleSpec, fc.integer({ min: -100, max: 400 }), fc.integer({ min: 1, max: 90 }), fc.integer({ min: 1, max: 90 }), fc.integer({ min: 0, max: 6 }),
      (s, off, len1, len2, ws) => {
        const v = base(s);
        const a = addDays(s.startDate, off), b = addDays(a, len1), c = addDays(b, len2);
        const whole = expand([v], [], a, c, ws), left = expand([v], [], a, b, ws), right = expand([v], [], b, c, ws);
        expect(new Set(whole.map((x) => x.key)).size).toBe(whole.length);
        expect([...left, ...right].map((x) => x.key)).toEqual(whole.map((x) => x.key));
        for (const x of whole) {
          expect(x.date >= s.startDate).toBe(true);
          if (s.endDate) expect(x.date <= s.endDate).toBe(true);
          if (s.freq === 'weekly' && s.byWeekday.length) expect(s.byWeekday).toContain(WEEKDAY_CODES[weekdayOf(x.date)]);
          if (s.byMonth.length) expect(s.byMonth).toContain(Number(x.date.slice(5, 7)));
        }
        if (s.count) expect(expand([v], [], s.startDate, addDays(s.startDate, 400), ws).length).toBeLessThanOrEqual(s.count);
      }), opts);
  });
  it('windows are well formed and, by default, never overlap within a routine', () => {
    fc.assert(fc.property(scheduleSpec, fc.constantFrom(...ZONES), (s, zone) => {
      const p = plan([base(s)], [], s.startDate, addDays(s.startDate, 60), { zone, rollover: '04:00', weekStart: 1 });
      for (let i = 0; i < p.length; i++) {
        const w = p[i]!.window;
        expect(w.end!.getTime()).toBeGreaterThan(w.start.getTime());
        if (i > 0) expect(w.start.getTime()).toBeGreaterThanOrEqual(p[i - 1]!.window.end!.getTime());
      }
    }), opts);
  });
  it('an RRULE round-trips to the same occurrences (or the rule says it can’t be written as one)', () => {
    let exported = 0;
    fc.assert(fc.property(scheduleSpec.filter((s) => !s.byWeekday.some((w) => /\d/.test(w))), fc.integer({ min: 0, max: 6 }), (s, ws) => {
      let text: string;
      try { text = toRRule(s, ws); } catch (e) { expect(e).toBeInstanceOf(InexpressibleRule); return; }
      exported++;
      const back = fromRRule(text, { date: s.startDate, time: s.times[0]?.at ?? null });
      const sameTimes = s.times.length <= 1 || new Set(s.times.map((t) => t.at.slice(3))).size === 1;
      if (!sameTimes) back.times = s.times;
      const range: [string, string] = [s.startDate, addDays(s.startDate, 400)];
      expect(expand([base(back)], [], ...range, ws).map((x) => x.key)).toEqual(expand([base(s)], [], ...range, ws).map((x) => x.key));
    }), opts);
    expect(exported).toBeGreaterThan(9_000); // almost everything travels
  });
  it('a summary reads back as the same schedule', () => {
    const simple = fc.record({
      kind: fc.constantFrom('daily', 'weekdays', 'weekly', 'monthlyDay', 'ordinal', 'goal'),
      day: fc.constantFrom('MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'),
      md: fc.integer({ min: 1, max: 28 }),
      n: fc.integer({ min: 1, max: 4 }),
      target: fc.integer({ min: 1, max: 9 }),
      time: fc.option(fc.integer({ min: 1, max: 23 }).map((h) => `${String(h).padStart(2, '0')}:00`)),
    });
    fc.assert(fc.property(simple, (r) => {
      const startDate = '2026-12-01';
      const s = r.kind === 'daily' ? spec({ startDate, freq: 'daily' })
        : r.kind === 'weekdays' ? spec({ startDate, freq: 'weekly', byWeekday: ['MO', 'TU', 'WE', 'TH', 'FR'] })
          : r.kind === 'weekly' ? spec({ startDate, freq: 'weekly', byWeekday: [r.day] })
            : r.kind === 'monthlyDay' ? spec({ startDate, freq: 'monthly', byMonthDay: [r.md] })
              : r.kind === 'ordinal' ? spec({ startDate, freq: 'monthly', byWeekday: [`${r.n}${r.day}`] })
                : spec({ startDate, mode: 'goal', freq: null, goalPeriod: 'week', measure: 'count', target: r.target });
      if (r.time && s.mode === 'schedule') s.times = [{ at: r.time }];
      const back = parseRecurrence(say(s), { today: startDate, now: '00:00', weekStart: 1 });
      expect(back.ok).toBe(true);
      expect(keys(base(back.spec), startDate, '2027-06-01')).toEqual(keys(base(s), startDate, '2027-06-01'));
    }), opts);
  });
});

