// Phase 7, pure: what deserves attention and why (shared/intel/focus.ts),
// scheduling help against real capacity (schedule.ts), and the suggestion
// detectors with dismissal and snoozing (detect.ts). Property tests: nothing
// you marked urgent, must or due today is ranked below what isn't; no proposal
// ever breaks a deadline, a dependency or a day's free time.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Task } from '../shared/tasks/model';
import { ORDER_RULES, recommend, whyLine } from '../shared/intel/focus';
import { deadlineRisks, earliestStart, lighten, prepGaps, projectRisks, sessionsFor, slotsFor, Taken, type SlotProposal } from '../shared/intel/schedule';
import { detect, duplicates, shown, visible, type SuggestionState } from '../shared/intel/detect';
import { addDays, minutesOf } from '../shared/time/civil';
import { civilOf, resolve } from '../shared/time/zone';
import { ME, NY, mkArea, mkBlock, mkEvent, mkLink, mkPerson, mkProject, mkRoutine, mkTask, mkWorld } from './factories';

// Wednesday 2 December 2026, 9:00 in New York
const NOW = '2026-12-02T14:00:00Z';
const TODAY = '2026-12-02';
const at = (date: string, time: string) => resolve(date, time, NY).toISOString();
const sam = mkPerson({ name: 'Sam' });
const promised = [{ personId: sam.id, role: 'promised_to' as const }];

describe('what deserves attention next, and why', () => {
  it('puts each task in the first tier whose rule it meets, with every reason in words', () => {
    const overdue = mkTask({ title: 'Pay the water bill', deadlineDate: '2026-11-30' });
    const promise = mkTask({ title: 'Send Sam the photos', deadlineDate: TODAY, people: promised });
    const must = mkTask({ title: 'Book the car service', scheduledDate: TODAY, necessity: 'must' });
    const could = mkTask({ title: 'Sort the bookshelf', scheduledDate: TODAY });
    const later = mkTask({ title: 'Plan the party', scheduledDate: '2026-12-09' });
    const someday = mkTask({ title: 'Learn the cello', status: 'someday', scheduledDate: TODAY });
    const notYet = mkTask({ title: 'Renew the parking permit', scheduledDate: TODAY, availableDate: '2026-12-05' });
    const w = mkWorld({ now: NOW, tasks: [could, must, promise, overdue, later, someday, notYet], people: [sam] });
    const r = recommend(w);
    expect(r.map((x) => [x.task.title, x.tier])).toEqual([['Pay the water bill', 1], ['Send Sam the photos', 2], ['Book the car service', 3], ['Sort the bookshelf', 4]]);
    expect(r[0]!.reasons[0]).toEqual({ kind: 'overdue', text: 'Overdue 2 days' });
    expect(whyLine(r[1]!)).toBe('Due today · You promised Sam');
    expect(r[1]!.flex).toBe('hard');
    expect(r[2]!.reasons.map((x) => x.text)).toEqual(['Planned for today', 'You marked it must']);
    expect(r[2]!.flex).toBe('flexible');
    expect(r[3]!.flex).toBe('optional');
    expect(ORDER_RULES.length).toBeGreaterThan(3);
  });

  it('a blocked task never comes up; what it waits for does, saying what it unblocks', () => {
    const permit = mkTask({ title: 'Get the permit' });
    const a = mkTask({ title: 'Order the beams', scheduledDate: TODAY, dependsOn: [permit.id] });
    const b = mkTask({ title: 'Book the builder', deadlineDate: '2026-12-04', dependsOn: [permit.id] });
    const r = recommend(mkWorld({ now: NOW, tasks: [permit, a, b] }));
    expect(r.map((x) => x.task.title)).toEqual(['Get the permit']);
    expect(r[0]!.tier).toBe(3);
    expect(r[0]!.reasons[0]!.text).toBe('2 tasks wait for this, one due Fri');
  });

  it('waiting comes up only when its follow-up is due; preparation by how close the appointment is; a closing routine window', () => {
    const quote = mkTask({ title: 'Roof quote', status: 'waiting', people: [{ personId: sam.id, role: 'waiting_on' }], followUpDate: TODAY });
    const notYet = mkTask({ title: 'Deposit back', status: 'waiting', people: [{ personId: sam.id, role: 'waiting_on' }], followUpDate: '2026-12-08' });
    const dentist = mkEvent({ title: 'Dentist', startAt: at(TODAY, '11:00'), endAt: at(TODAY, '12:00') });
    const vet = mkEvent({ title: 'Vet', startAt: at('2026-12-03', '08:30'), endAt: at('2026-12-03', '09:00') });
    const forms = mkTask({ title: 'Fill in the forms' });
    const meds = mkTask({ title: 'Find the cat’s records' });
    const plants = mkTask({ title: 'Water the plants', kind: 'occurrence', routineId: 7, scheduledDate: TODAY, windowStart: at(TODAY, '07:00'), windowEnd: at(TODAY, '09:45') });
    const w = mkWorld({ now: NOW, tasks: [quote, notYet, forms, meds, plants], people: [sam], events: [dentist, vet],
      links: [mkLink({ taskId: forms.id, eventId: dentist.id }), mkLink({ taskId: meds.id, eventId: vet.id })] });
    const r = recommend(w);
    expect(r.map((x) => [x.task.title, x.tier, whyLine(x, 1)])).toEqual([
      ['Fill in the forms', 1, 'Preparation for Dentist, today 11 AM'],
      ['Roof quote', 2, 'Follow up with Sam'],
      ['Find the cat’s records', 2, 'Preparation for Vet, tomorrow 8:30 AM'],
      ['Water the plants', 2, 'Window closes 9:45 AM'],
    ]);
  });

  it('says whether what’s left of the estimate fits today, and never sizes a task without one', () => {
    const meeting = mkEvent({ title: 'Standup', startAt: at(TODAY, '09:00'), endAt: at(TODAY, '10:00') });
    const short = mkTask({ title: 'Reply to the school', scheduledDate: TODAY, estimateMin: 45 });
    const long = mkTask({ title: 'Write the report', scheduledDate: TODAY, estimateMin: 600, trackedMin: 60 });
    const none = mkTask({ title: 'Tidy the desk', scheduledDate: TODAY });
    const r = recommend(mkWorld({ now: NOW, tasks: [short, long, none], events: [meeting] }));
    const fit = (t: Task) => r.find((x) => x.task === t)!.reasons.find((x) => x.kind === 'fit')?.text;
    expect(fit(short)).toBe('~45 min; open 10 AM–10:45 AM');
    expect(fit(long)).toBe('Needs ~9 h; 7 h open left today');
    expect(fit(none)).toBeUndefined();
    expect(r.find((x) => x.task === none)!.fit).toEqual({ kind: 'unknown' });
  });

  it('changes nothing', () => {
    const tasks = [mkTask({ title: 'A', deadlineDate: '2026-11-30' }), mkTask({ title: 'B', scheduledDate: TODAY, estimateMin: 30 })];
    const before = JSON.stringify(tasks);
    recommend(mkWorld({ now: NOW, tasks }));
    expect(JSON.stringify(tasks)).toBe(before);
  });

  it('property: a task you marked urgent, must, or due today is never ranked below the same task without it', () => {
    const base = fc.record({
      scheduled: fc.constantFrom(null, TODAY, '2026-12-01', '2026-12-04'),
      time: fc.constantFrom(null, '09:15', '15:00'),
      deadline: fc.constantFrom(null, '2026-12-04', '2026-12-10'),
      priority: fc.constantFrom('high', 'normal', 'low') as fc.Arbitrary<Task['priority']>,
      necessity: fc.constantFrom(null, 'optional') as fc.Arbitrary<Task['necessity']>,
      estimate: fc.constantFrom(null, 30, 240),
      promise: fc.boolean(),
    });
    fc.assert(fc.property(base, fc.constantFrom('urgent', 'must', 'due today'), (b, what) => {
      const fields: Partial<Task> = {
        scheduledDate: b.scheduled, scheduledTime: b.scheduled ? b.time : null, deadlineDate: b.deadline, priority: b.priority, necessity: b.necessity,
        estimateMin: b.estimate, people: b.promise ? promised : [],
      };
      const plain = mkTask({ title: 'Plain', ...fields, rank: 'a' });
      // only where it makes a difference: a promise is a must already
      if (what === 'must' && b.promise) return true;
      const marked = mkTask({ title: 'Marked', ...fields, rank: 'z', ...(what === 'urgent' ? { priority: 'urgent' } : what === 'must' ? { necessity: 'must' } : { deadlineDate: TODAY }) });
      const r = recommend(mkWorld({ now: NOW, tasks: [plain, marked], people: [sam] }));
      const i = r.findIndex((x) => x.task === marked), j = r.findIndex((x) => x.task === plain);
      if (j === -1) return true; // the plain one isn't up for today at all
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(j);
      return true;
    }), { numRuns: 300 });
  });
});

describe('scheduling help, against real capacity', () => {
  const standup = mkEvent({ title: 'Standup', startAt: at(TODAY, '09:00'), endAt: at(TODAY, '11:00') });

  it('finds open time before the deadline, after what it waits for and when it’s available; never without an estimate', () => {
    const report = mkTask({ title: 'Write the report', estimateMin: 60, deadlineDate: '2026-12-03' });
    const w = mkWorld({ now: NOW, tasks: [report], events: [standup] });
    const s = slotsFor(w, report) as SlotProposal[];
    expect(s.map((x) => [x.date, x.start, x.end])).toEqual([[TODAY, 660, 720], ['2026-12-03', 540, 600]]);
    expect(s[0]!.why).toBe('1 h open today 11 AM–12 PM, before its deadline tomorrow');
    expect(slotsFor(w, mkTask({ title: 'No estimate', deadlineDate: '2026-12-03' }))).toMatchObject({ reason: 'no_estimate' });

    const permit = mkTask({ title: 'Get the permit' });
    const beams = mkTask({ title: 'Order the beams', estimateMin: 30, dependsOn: [permit.id] });
    expect(slotsFor(mkWorld({ now: NOW, tasks: [permit, beams] }), beams)).toMatchObject({ reason: 'waiting', text: 'It waits for “Get the permit”, which isn’t planned yet.' });
    const planned = { ...permit, scheduledDate: '2026-12-03', scheduledTime: '14:00', estimateMin: 60 };
    const w2 = mkWorld({ now: NOW, tasks: [planned, beams] });
    expect(earliestStart(w2, beams)!.after).toBe('after “Get the permit”');
    expect((slotsFor(w2, beams) as SlotProposal[])[0]).toMatchObject({ date: '2026-12-03', start: 900, end: 930 });

    const later = mkTask({ title: 'Renew the permit', estimateMin: 30, availableDate: '2026-12-07' });
    expect((slotsFor(mkWorld({ now: NOW, tasks: [later] }), later) as SlotProposal[])[0]!.date).toBe('2026-12-07');
  });

  it('splits a long task into sessions of at most 90 minutes, one a day, before its deadline, and says when they don’t all fit', () => {
    const big = mkTask({ title: 'Do the taxes', estimateMin: 300, deadlineDate: '2026-12-08' });
    const plan = sessionsFor(mkWorld({ now: NOW, tasks: [big] }), big);
    if (!('sessions' in plan)) throw new Error(plan.text);
    expect(plan.sessions.map((s) => [s.date, s.minutes])).toEqual([[TODAY, 75], ['2026-12-03', 75], ['2026-12-04', 75], ['2026-12-07', 75]]);
    expect(plan.why).toBe('5 h as 4 sessions of up to 1 h 15, all before its deadline Tue.');
    const tight = mkTask({ title: 'Do the taxes', estimateMin: 600, deadlineDate: '2026-12-03' });
    const p2 = sessionsFor(mkWorld({ now: NOW, tasks: [tight] }), tight);
    if (!('sessions' in p2)) throw new Error(p2.text);
    expect(p2.placedMin).toBeLessThan(p2.neededMin);
    expect(p2.why).toMatch(/still needs a place/);
    expect(sessionsFor(mkWorld({ now: NOW, tasks: [mkTask({ title: 'x', estimateMin: 60 })] }), mkTask({ title: 'x', estimateMin: 60 }))).toMatchObject({ reason: 'already_planned' });
  });

  it('moves only optional work off an overloaded day: never a must, a promise, something due, past its deadline or past what waits for it', () => {
    const fill = mkTask({ title: 'Quarterly plan', scheduledDate: '2026-12-03', estimateMin: 420, necessity: 'must' });
    const opt = mkTask({ title: 'Sort the photos', scheduledDate: '2026-12-03', estimateMin: 60 });
    const opt2 = mkTask({ title: 'Clean the garage', scheduledDate: '2026-12-03', estimateMin: 90, priority: 'low' });
    const promise = mkTask({ title: 'Call Sam back', scheduledDate: '2026-12-03', estimateMin: 60, people: promised });
    const dueThen = mkTask({ title: 'Return the books', scheduledDate: '2026-12-03', deadlineDate: '2026-12-03', estimateMin: 30 });
    const needed = mkTask({ title: 'Hang the shelf', scheduledDate: '2026-12-04', dependsOn: [opt2.id] });
    const w = mkWorld({ now: NOW, tasks: [fill, opt, opt2, promise, dueThen, needed], people: [sam] });
    expect(w.capacity('2026-12-03').overloaded).toBe(true);
    const moves = lighten(w, '2026-12-03');
    // the garage waits for nothing but the shelf needs it by Friday: it can't go past Thursday, so it stays
    expect(moves.map((m) => [m.task.title, m.to])).toEqual([['Sort the photos', '2026-12-04']]);
    expect(moves[0]!.why).toBe('Tomorrow is over by 3 h; “Sort the photos” is optional (~1 h) and Fri has 8 h free.');
  });

  it('too little time before deadlines: cumulative, explained, with unestimated tasks named and not counted', () => {
    const a = mkTask({ title: 'Draft the bid', deadlineDate: '2026-12-03', estimateMin: 600 });
    const b = mkTask({ title: 'Check the numbers', deadlineDate: '2026-12-03', estimateMin: 240 });
    const c = mkTask({ title: 'Print it', deadlineDate: '2026-12-03' });
    // 8 h today (9 to 5, from 9) and 8 tomorrow: 16 h for 14 h: fits; add a busy day and it doesn't
    expect(deadlineRisks(mkWorld({ now: NOW, tasks: [a, b, c] }))).toEqual([]);
    const busy = mkEvent({ title: 'Offsite', startAt: at('2026-12-03', '09:00'), endAt: at('2026-12-03', '17:00') });
    const r2 = deadlineRisks(mkWorld({ now: NOW, tasks: [a, b, c], events: [busy] }));
    expect(r2[0]).toMatchObject({ due: '2026-12-03', demandMin: 840, supplyMin: 480, shortMin: 360 });
    expect(r2[0]!.why).toBe('2 tasks due by tomorrow need about 14 h (from their estimates); you have 8 h free in your hours until then, 6 h short. 1 more has no estimate and isn’t counted.');
  });

  it('a project that won’t fit before its deadline, counting its tasks at its date and other work due by then (R35)', () => {
    const kitchen = mkProject({ name: 'Kitchen', deadlineDate: '2026-12-04' });
    const t1 = mkTask({ title: 'Order cabinets', projectId: kitchen.id, estimateMin: 600 });
    const t2 = mkTask({ title: 'Pick tiles', projectId: kitchen.id, estimateMin: 600 });
    const t3 = mkTask({ title: 'Measure', projectId: kitchen.id });
    const other = mkTask({ title: 'Tax return', deadlineDate: '2026-12-03', estimateMin: 300 });
    const r = projectRisks(mkWorld({ now: NOW, tasks: [t1, t2, t3, other], projects: [kitchen] }));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ due: '2026-12-04', projectMin: 1200, otherMin: 300, supplyMin: 1440, shortMin: 60, projectUnestimated: 1 });
    expect(r[0]!.why).toBe('Kitchen is due Fri: its open tasks need about 20 h, and 5 h of other work is due by then; you have 24 h free in your hours until then, 1 h short. 1 of its tasks has no estimate and isn’t counted.');
    // with time to spare, nothing
    expect(projectRisks(mkWorld({ now: NOW, tasks: [t1, t3], projects: [kitchen] }))).toEqual([]);
  });

  it('preparation for an appointment in the next two days, with time set aside before it', () => {
    const dentist = mkEvent({ title: 'Dentist', startAt: at('2026-12-03', '14:00'), endAt: at('2026-12-03', '15:00') });
    const forms = mkTask({ title: 'Fill in the forms', estimateMin: 30 });
    const g = prepGaps(mkWorld({ now: NOW, tasks: [forms], events: [dentist, standup], links: [mkLink({ taskId: forms.id, eventId: dentist.id })] }));
    expect(g).toHaveLength(1);
    expect(g[0]!.slots.map((s) => [s.date, s.start, s.end])).toEqual([[TODAY, 660, 690]]);
    expect(g[0]!.why).toBe('Dentist, tomorrow 2 PM: 1 preparation task still open (“Fill in the forms”), none with time set aside.');
  });

  it('property: over generated weeks, no slot breaks a deadline, a dependency, an availability date or a day’s free time, and none overlap', () => {
    const day = fc.integer({ min: 0, max: 6 });
    const evt = fc.record({ day, start: fc.integer({ min: 16, max: 34 }), len: fc.integer({ min: 1, max: 8 }) }); // in half hours
    const tsk = fc.record({
      estimate: fc.constantFrom(null, 15, 30, 60, 120, 240), deadline: fc.option(day, { nil: null }), scheduled: fc.option(day, { nil: null }),
      available: fc.option(day, { nil: null }), dep: fc.option(fc.nat(7), { nil: null }), optional: fc.boolean(),
    });
    fc.assert(fc.property(fc.array(evt, { maxLength: 10 }), fc.array(tsk, { minLength: 1, maxLength: 8 }), fc.integer({ min: 0, max: 20 }), (evts, specs, hour) => {
      const now = at(TODAY, `${String(7 + Math.floor(hour / 2)).padStart(2, '0')}:${hour % 2 ? '30' : '00'}`);
      const d = (i: number) => addDays(TODAY, i);
      const hhmm = (half: number) => `${String(Math.floor(half / 2)).padStart(2, '0')}:${half % 2 ? '30' : '00'}`;
      const events = evts.map((e, i) => mkEvent({ title: `E${i}`, startAt: at(d(e.day), hhmm(e.start)), endAt: at(d(e.day), hhmm(Math.min(47, e.start + e.len))) }));
      const tasks: Task[] = specs.map((s, i) => mkTask({
        title: `T${i}`, estimateMin: s.estimate, deadlineDate: s.deadline == null ? null : d(s.deadline), scheduledDate: s.scheduled == null ? null : d(s.scheduled),
        availableDate: s.available == null ? null : d(s.available), necessity: s.optional ? null : 'must',
      }));
      specs.forEach((s, i) => { if (s.dep != null && s.dep < tasks.length && s.dep !== i) tasks[i] = { ...tasks[i]!, dependsOn: [tasks[s.dep]!.id] }; });
      const w = mkWorld({ now, tasks, events });
      const taken = new Taken();
      const placed: SlotProposal[] = [];
      for (const t of tasks) {
        const r = slotsFor(w, t, { taken, max: 2 });
        if (!Array.isArray(r)) { if (!t.estimateMin) expect(r.reason).toBe('no_estimate'); continue; }
        expect(t.estimateMin).toBeTruthy();
        for (const s of r) {
          const start = Date.parse(s.startAt), end = Date.parse(s.endAt);
          expect(start).toBeGreaterThanOrEqual(Date.parse(now) - 15 * 60_000 + 1);
          const dl = w.derived(t).deadlineAt;
          if (dl) expect(end).toBeLessThanOrEqual(dl.getTime());
          const av = w.derived(t).availableAt;
          if (av) expect(start).toBeGreaterThanOrEqual(av.getTime());
          for (const b of w.blockers(t)) expect(t.dependsOn.length && b.scheduledDate ? s.date >= b.scheduledDate : false).toBe(true);
          // inside the day's open time (hours less busy events), and within its free time
          const cap = w.capacity(s.date);
          expect(cap.openSpans.some(([a, b2]) => s.start >= a && s.end <= b2)).toBe(true);
          for (const e of events) expect(Date.parse(e.startAt!) >= end || Date.parse(e.endAt!) <= start).toBe(true);
          for (const p of placed) expect(Date.parse(p.startAt) >= end || Date.parse(p.endAt) <= start).toBe(true);
          placed.push(s);
        }
      }
      for (const date of new Set(placed.map((p) => p.date))) {
        const own = tasks.filter((t) => (t.scheduledDate === date || (!t.scheduledDate && t.deadlineDate === date)) && t.estimateMin).reduce((n, t) => n + t.estimateMin!, 0);
        const used = placed.filter((p) => p.date === date).reduce((n, p) => n + p.minutes, 0);
        expect(used).toBeLessThanOrEqual(w.capacity(date).freeMin + own);
      }
      // moving work off a day: optional only, never past its deadline, only to a day with room
      for (let i = 0; i < 7; i++) {
        for (const m of lighten(w, d(i))) {
          expect(w.derived(m.task).necessity).toBe('optional');
          if (m.task.deadlineDate) expect(m.to <= m.task.deadlineDate).toBe(true);
          expect(w.capacity(m.to).freeMin).toBeGreaterThanOrEqual(m.minutes);
        }
      }
      return true;
    }), { numRuns: 150 });
  });
});

describe('suggestions: each fires on its case and not on a near miss', () => {
  const kinds = (tasks: Task[], extra: Parameters<typeof mkWorld>[0] = { now: NOW }) => detect(mkWorld({ ...extra, now: NOW, tasks, people: [sam, ...(extra.people ?? [])] })).map((s) => s.kind);

  it('an overdue promise; not one due today, and not your own task', () => {
    expect(kinds([mkTask({ title: 'Photos for Sam', deadlineDate: '2026-11-30', people: promised })])).toEqual(['commitment_overdue']);
    expect(kinds([mkTask({ title: 'Photos for Sam', deadlineDate: TODAY, people: promised })])).toEqual([]);
    expect(kinds([mkTask({ title: 'My own thing', deadlineDate: '2026-11-30' })])).toEqual([]);
  });

  it('no reply: long or past its expected date with no follow-up set; a follow-up to schedule after three days', () => {
    const waiting = (p: Partial<Task>) => mkTask({ title: 'Roof quote', status: 'waiting', people: [{ personId: sam.id, role: 'waiting_on' }], ...p });
    expect(kinds([waiting({ waitingSince: '2026-11-10T15:00:00Z' })])).toEqual(['no_response']);
    expect(kinds([waiting({ waitingSince: '2026-11-28T15:00:00Z', expectedBy: '2026-12-01' })])).toEqual(['no_response']);
    expect(kinds([waiting({ waitingSince: '2026-11-10T15:00:00Z', followUpDate: '2026-12-05' })])).toEqual([]);
    expect(kinds([waiting({ waitingSince: '2026-11-28T15:00:00Z' })])).toEqual(['schedule_follow_up']);
    expect(kinds([waiting({ waitingSince: '2026-12-01T15:00:00Z' })])).toEqual([]);
  });

  it('a stalled project; not a quiet one on hold or one touched lately', () => {
    const quiet = mkProject({ name: 'Garden', updatedAt: '2026-11-01T12:00:00Z' });
    const t = mkTask({ title: 'Plant bulbs', projectId: quiet.id, updatedAt: '2026-11-01T12:00:00Z', createdAt: '2026-11-01T12:00:00Z' });
    expect(kinds([t], { now: NOW, projects: [quiet] })).toEqual(['project_stalled']);
    expect(kinds([t], { now: NOW, projects: [{ ...quiet, status: 'on_hold' }] })).toEqual([]);
    expect(kinds([{ ...t, updatedAt: '2026-11-30T12:00:00Z' }], { now: NOW, projects: [quiet] })).toEqual([]);
  });

  it('preparation still open for an appointment within two days; not one next week', () => {
    const t = mkTask({ title: 'Fill in the forms', estimateMin: 30 });
    const soon = mkEvent({ title: 'Dentist', startAt: at('2026-12-03', '14:00'), endAt: at('2026-12-03', '15:00') });
    const far = mkEvent({ title: 'Dentist', startAt: at('2026-12-10', '14:00'), endAt: at('2026-12-10', '15:00') });
    const s = detect(mkWorld({ now: NOW, tasks: [t], events: [soon], links: [mkLink({ taskId: t.id, eventId: soon.id })] }));
    expect(s.map((x) => x.kind)).toEqual(['prep_unfinished']);
    expect(s[0]!.actions[0]!.ops.map((o) => o.type)).toEqual(['block.create']);
    expect(kinds([t], { now: NOW, events: [far], links: [mkLink({ taskId: t.id, eventId: far.id })] })).toEqual([]);
  });

  it('a routine often not done in its window; not one done most times', () => {
    const r = mkRoutine({ title: 'Water the plants' });
    const occ = (date: string, status: Task['status']) => mkTask({ title: 'Water the plants', kind: 'occurrence', routineId: r.id, scheduledDate: date, status, completedAt: `${date}T20:00:00Z` });
    const missed = ['2026-11-24', '2026-11-26', '2026-11-28', '2026-11-30'].map((d, i) => occ(d, i === 0 ? 'done' : 'missed'));
    const s = detect(mkWorld({ now: NOW, tasks: missed, routines: [r] }));
    expect(s.map((x) => x.kind)).toEqual(['routine_missed']);
    expect(s[0]!.title).toBe('“Water the plants” is often not done in its window');
    expect(s[0]!.why).toMatch(/^Not done in its window 3 of the last 4 times/);
    const fine = ['2026-11-24', '2026-11-26', '2026-11-28', '2026-11-30'].map((d, i) => occ(d, i === 0 ? 'missed' : 'done'));
    expect(detect(mkWorld({ now: NOW, tasks: fine, routines: [r] }))).toEqual([]);
  });

  it('an area with open work and nothing done in two weeks; not one with something done', () => {
    const home = mkArea({ name: 'Home' });
    const open = mkTask({ title: 'Fix the gutter', areaId: home.id, createdAt: '2026-11-01T12:00:00Z' });
    expect(kinds([open], { now: NOW, areas: [home] })).toEqual(['area_neglected']);
    const done = mkTask({ title: 'Change the filter', areaId: home.id, status: 'done', completedAt: '2026-11-29T15:00:00Z' });
    expect(kinds([open, done], { now: NOW, areas: [home] })).toEqual([]);
  });

  it('likely duplicates in the same place; not similar titles in different projects, or a task and its subtask', () => {
    const a = mkTask({ title: 'Renew passport', createdAt: '2026-11-01T12:00:00Z' });
    const b = mkTask({ title: 'renew the passport!', createdAt: '2026-11-20T12:00:00Z' });
    const s = detect(mkWorld({ now: NOW, tasks: [a, b] }));
    expect(s.map((x) => x.kind)).toEqual(['duplicate']);
    expect(s[0]!.actions[0]!.ops[0]).toMatchObject({ type: 'task.update', ref: b.id, changes: { status: 'canceled' }, base: { status: 'open' } });
    const p1 = mkProject({ name: 'Trip' }), p2 = mkProject({ name: 'Visa' });
    expect(duplicates(mkWorld({ now: NOW, tasks: [{ ...a, projectId: p1.id }, { ...b, projectId: p2.id }], projects: [p1, p2] }))).toEqual([]);
    expect(duplicates(mkWorld({ now: NOW, tasks: [a, { ...b, parentId: a.id }] }))).toEqual([]);
    expect(duplicates(mkWorld({ now: NOW, tasks: [a, mkTask({ title: 'Renew car insurance' })] }))).toEqual([]);
  });

  it('one task holding up several; deadlines beyond your time; an overloaded day with optional work to move; a large task to split', () => {
    const permit = mkTask({ title: 'Get the permit' });
    const waiters = [mkTask({ title: 'Beams', dependsOn: [permit.id] }), mkTask({ title: 'Builder', dependsOn: [permit.id] })];
    expect(kinds([permit, ...waiters])).toEqual(['bottleneck']);
    expect(kinds([permit, waiters[0]!])).toEqual([]);

    const busy = mkEvent({ title: 'Offsite', startAt: at('2026-12-03', '09:00'), endAt: at('2026-12-03', '17:00') });
    const bid = [mkTask({ title: 'Draft the bid', deadlineDate: '2026-12-03', estimateMin: 600 }), mkTask({ title: 'Check it', deadlineDate: '2026-12-03', estimateMin: 150 })];
    expect(kinds(bid, { now: NOW, events: [busy] })).toEqual(['deadline_capacity', 'large_task']);
    expect(kinds(bid)).toEqual(['large_task']);

    const heavy = [mkTask({ title: 'Plan', scheduledDate: '2026-12-04', estimateMin: 450, necessity: 'must' }), mkTask({ title: 'Photos', scheduledDate: '2026-12-04', estimateMin: 60 })];
    const s = detect(mkWorld({ now: NOW, tasks: heavy }));
    expect(s.map((x) => x.kind)).toEqual(['overloaded_day']);
    expect(s[0]!.title).toBe('Fri is over by 30 min');
    expect(s[0]!.actions[0]!.ops[0]).toMatchObject({ type: 'task.update', changes: { scheduledDate: '2026-12-07' } });
  });

  it('keys are stable and fingerprints change only when the facts do', () => {
    const t = mkTask({ title: 'Photos for Sam', deadlineDate: '2026-11-30', people: promised });
    const one = detect(mkWorld({ now: NOW, tasks: [t], people: [sam] }))[0]!;
    const later = detect(mkWorld({ now: '2026-12-02T20:00:00Z', tasks: [{ ...t, title: 'Photos for Sam (all of them)' }], people: [sam] }))[0]!;
    expect(later.key).toBe(one.key);
    expect(later.fingerprint).toBe(one.fingerprint);
    const moved = detect(mkWorld({ now: NOW, tasks: [{ ...t, deadlineDate: '2026-12-01' }], people: [sam] }))[0]!;
    expect(moved.key).toBe(one.key);
    expect(moved.fingerprint).not.toBe(one.fingerprint);
  });
});

describe('dismissing and snoozing', () => {
  const s = { key: 'duplicate|task:1|task:2', fingerprint: 'renew passport|renew the passport' };
  const state = (p: Partial<SuggestionState>): SuggestionState => ({ key: s.key, kind: 'duplicate', fingerprint: s.fingerprint, state: 'dismissed', until: null, feedback: null, note: '', updatedAt: NOW, ...p });

  it('dismissed (or accepted) stays away until its facts change; snoozed comes back on its day', () => {
    expect(visible(s, undefined, TODAY)).toBe(true);
    expect(visible(s, state({}), TODAY)).toBe(false);
    expect(visible(s, state({ state: 'accepted' }), TODAY)).toBe(false);
    expect(visible({ ...s, fingerprint: 'renew passport|renew passport urgently' }, state({}), TODAY)).toBe(true);
    expect(visible(s, state({ state: 'snoozed', until: '2026-12-05' }), TODAY)).toBe(false);
    expect(visible(s, state({ state: 'snoozed', until: '2026-12-05' }), '2026-12-05')).toBe(true);
    expect(visible(s, state({ state: 'open' }), TODAY)).toBe(true);
  });

  it('a stale suggestion (its facts gone) simply isn’t made any more', () => {
    const t = mkTask({ title: 'Photos for Sam', deadlineDate: '2026-11-30', people: promised });
    const states = new Map<string, SuggestionState>();
    expect(shown(detect(mkWorld({ now: NOW, tasks: [t], people: [sam] })), states, TODAY)).toHaveLength(1);
    expect(shown(detect(mkWorld({ now: NOW, tasks: [{ ...t, status: 'done', completedAt: NOW }], people: [sam] })), states, TODAY)).toHaveLength(0);
  });
});

// keep unused helpers honest
void ME; void mkBlock; void civilOf; void minutesOf;
