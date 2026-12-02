// Today's lanes, the filter language, rank keys and fuzzy search (shared logic,
// used on the device and the server). Today: Tuesday 12/1/2026, 10:00 ET.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { NOT_AN_OCCURRENCE, type Ref, type Task } from '../shared/tasks/model';
import { type DayContext, derive, todayModel } from '../shared/tasks/state';
import { type FilterContext, groupTasks, matchesQuery, parseQuery, sortTasks } from '../shared/tasks/filter';
import { rankBetween, ranksBetween } from '../shared/rank';
import { scorer, searchScore, similarity, textMatches } from '../shared/search/fuzzy';

const SELF = 100, MOM = 1, SAM = 2;
const ctx: DayContext = { now: new Date('2026-12-01T15:00:00Z'), today: '2026-12-01', tz: 'America/New_York', rollover: '04:00', selfId: SELF, weekStart: 1 };

let n = 0;
export function task(p: Partial<Task> & { title: string }): Task {
  n++;
  return {
    id: n, key: null, description: '', status: 'open', priority: 'normal', necessity: null, channel: null, parentId: null, projectId: null, sectionId: null, areaId: null,
    scheduledDate: null, scheduledTime: null, durationMin: null, deadlineDate: null, deadlineTime: null, availableDate: null, availableTime: null, startDate: null, endDate: null,
    estimateMin: null, waitingFor: null, waitingSince: null, expectedBy: null, firstDueDate: null, followUpDate: null, followUpEveryDays: null, trackedMin: 0, notify: null,
    tags: [], people: [], checklist: [], dependsOn: [], fields: {}, attachments: [], rank: `m${String(n).padStart(3, '0')}`, source: 'manual',
    timesPostponed: 0, completedAt: null, createdAt: '2026-11-20T12:00:00Z', updatedAt: '2026-11-20T12:00:00Z', deletedAt: null, version: 1, ...NOT_AN_OCCURRENCE, ...p,
  };
}

describe("Today's lanes", () => {
  const T = {
    overdue: task({ title: 'Pay the parking ticket', deadlineDate: '2026-11-30' }),
    dueToday: task({ title: 'Return the Amazon package', deadlineDate: '2026-12-01' }),
    deadlineSoon: task({ title: 'Submit the lease application', deadlineDate: '2026-12-01', deadlineTime: '12:00' }),
    startsNow: task({ title: 'Dentist', scheduledDate: '2026-12-01', scheduledTime: '10:15' }),
    later: task({ title: 'Gym', scheduledDate: '2026-12-01', scheduledTime: '19:00' }),
    explicitMust: task({ title: 'Call the bank', scheduledDate: '2026-12-01', necessity: 'must' }),
    carried: task({ title: 'Measure the bedroom', scheduledDate: '2026-11-28', timesPostponed: 3 }),
    promise: task({ title: 'Send Mom the recipe', scheduledDate: '2026-12-01', people: [{ personId: MOM, role: 'promised_to' }] }),
    delegated: task({ title: 'Book the venue', scheduledDate: '2026-12-01', people: [{ personId: SAM, role: 'responsible' }] }),
    waiting: task({ title: 'Deposit back from the landlord', status: 'waiting', deadlineDate: '2026-12-01' }),
    notYet: task({ title: 'Renew registration', scheduledDate: '2026-12-01', availableDate: '2026-12-02' }),
    someday: task({ title: 'Learn piano', status: 'someday', scheduledDate: '2026-12-01' }),
    inbox: task({ title: 'Something I thought of', status: 'inbox' }),
    inboxDated: task({ title: 'Pick up dry cleaning', status: 'inbox', scheduledDate: '2026-12-01' }),
    soonDeadline: task({ title: 'Cancel the old internet', deadlineDate: '2026-12-03' }),
    soonScheduled: task({ title: 'Assemble the wardrobe', scheduledDate: '2026-12-04' }),
    farAway: task({ title: 'Deep clean the oven', scheduledDate: '2026-12-10' }),
    doneToday: task({ title: 'Water the plants', status: 'done', completedAt: '2026-12-01T13:00:00Z' }),
    doneYesterday: task({ title: 'Take out recycling', status: 'done', completedAt: '2026-11-30T20:00:00Z' }),
    deleted: task({ title: 'Deleted thing', scheduledDate: '2026-12-01', deletedAt: '2026-11-30T20:00:00Z' }),
    urgent: task({ title: 'Fix the leak', scheduledDate: '2026-12-01', priority: 'urgent' }),
    waitingOnSam: task({ title: 'Get the spare key from Sam', scheduledDate: '2026-12-01', people: [{ personId: SAM, role: 'waiting_on' }] }),
    askedByMom: task({ title: 'Look at Mom’s laptop', scheduledDate: '2026-12-01', people: [{ personId: MOM, role: 'requester' }] }),
    optional: task({ title: 'Return library books', deadlineDate: '2026-12-01', necessity: 'optional' }),
    high: task({ title: 'Order curtains', scheduledDate: '2026-12-01', priority: 'high' }),
    low: task({ title: 'Sort old photos', scheduledDate: '2026-12-01', priority: 'low' }),
    canceled: task({ title: 'Old plan', status: 'canceled', scheduledDate: '2026-12-01', completedAt: '2026-12-01T12:00:00Z' }),
    tomorrowMorning: task({ title: 'Movers arrive', scheduledDate: '2026-12-02', scheduledTime: '08:00' }),
    availableTomorrow: task({ title: 'Return the cable box', availableDate: '2026-12-02' }),
    selfDoing: task({ title: 'Paint the hallway', scheduledDate: '2026-12-01', people: [{ personId: SELF, role: 'responsible' }] }),
  };
  const m = todayModel(Object.values(T), ctx);
  const titles = (xs: { task: Task }[]) => xs.map((x) => x.task.title);

  it('puts each of 30 tasks in exactly one lane, or none', () => {
    expect(Object.keys(T)).toHaveLength(30);
    expect(titles(m.now)).toEqual(['Submit the lease application', 'Dentist']);
    expect(titles(m.must).sort()).toEqual(['Call the bank', 'Fix the leak', 'Look at Mom’s laptop', 'Pay the parking ticket', 'Return the Amazon package', 'Send Mom the recipe'].sort());
    expect(titles(m.could).sort()).toEqual(['Gym', 'Measure the bedroom', 'Order curtains', 'Paint the hallway', 'Pick up dry cleaning', 'Return library books', 'Sort old photos'].sort());
    expect(titles(m.waiting).sort()).toEqual(['Book the venue', 'Deposit back from the landlord', 'Get the spare key from Sam']);
    expect(titles(m.coming)).toEqual(['Movers arrive', 'Cancel the old internet', 'Assemble the wardrobe']);
    expect(m.done.map((t) => t.title)).toEqual(['Water the plants']);
    const all = [...m.now, ...m.must, ...m.could, ...m.waiting, ...m.coming].map((x) => x.task.id);
    expect(new Set(all).size).toBe(all.length);
  });
  it('hides what isn’t for today: not yet available, someday, far away, deleted', () => {
    const shown = new Set([...m.now, ...m.must, ...m.could, ...m.waiting, ...m.coming].map((x) => x.task.title));
    const hidden = [T.notYet, T.someday, T.farAway, T.deleted, T.inbox, T.canceled, T.availableTomorrow, T.doneYesterday];
    for (const t of hidden) expect(shown.has(t.title)).toBe(false);
    // every task is accounted for: in one lane, done today, or deliberately not shown
    expect(shown.size + m.done.length + hidden.length).toBe(30);
  });
  it('a task available from tomorrow is hidden from Today but listed in All tasks', () => {
    const fctx = { ...ctx, areas: new Map(), projects: new Map(), people: new Map(), tasksById: new Map() };
    expect(matchesQuery(T.availableTomorrow, parseQuery(''), fctx)).toBe(true);
    expect(matchesQuery(T.availableTomorrow, parseQuery('is:later'), fctx)).toBe(true);
    expect(matchesQuery(T.availableTomorrow, parseQuery('is:today'), fctx)).toBe(false);
  });
  it('counts overdue, must, waiting and the inbox', () => {
    expect(m.counts).toEqual({ overdue: 1, must: 7, waiting: 3, inbox: 1, doneToday: 1 });
  });
  it('explains why each item is where it is', () => {
    const reason = (title: string) => [...m.now, ...m.must, ...m.could].find((x) => x.task.title === title)!.a.reason;
    expect(reason('Submit the lease application')).toBe('deadline in 2 h');
    expect(reason('Dentist')).toBe('scheduled 10:15 AM');
    expect(reason('Pay the parking ticket')).toMatch(/^overdue /);
    expect(reason('Send Mom the recipe')).toBe('a promise');
    expect(reason('Measure the bedroom')).toBe('carried 3×');
  });
  it('treats a scheduled date that passed as carried over, not overdue', () => {
    const d = derive(T.carried, ctx);
    expect(d.carriedOver).toBe(true);
    expect(d.overdue).toBe(false);
  });
  it('keeps Now to five, passing the rest to their lane', () => {
    // seven deadlines all within the next hour: every one qualifies for Now
    const many = Array.from({ length: 7 }, (_, i) => task({ title: `Due soon ${i}`, deadlineDate: '2026-12-01', deadlineTime: `10:${String(10 + i * 5).padStart(2, '0')}` }));
    const mm = todayModel(many, ctx);
    expect(mm.now).toHaveLength(5);
    expect(mm.must.length + mm.could.length).toBe(2);
  });
  it('knows blocked tasks and a 1 AM tick still belongs to yesterday', () => {
    const lease = task({ title: 'Sign the lease' });
    const movers = task({ title: 'Book movers', dependsOn: [lease.id] });
    expect(derive(movers, ctx, new Map<Ref, Task>([[lease.id, lease]])).blocked).toBe(true);
    const late = todayModel([task({ title: 'Late night', status: 'done', completedAt: '2026-12-02T06:00:00Z' })], { ...ctx, now: new Date('2026-12-02T06:30:00Z') });
    expect(late.done).toHaveLength(1); // 1 AM on 12/2 is still the logical 12/1
  });
});

describe('the filter language', () => {
  const home = 1, errands = 2, move = 10;
  const tasks = [
    task({ title: 'Fix the leaky tap', areaId: home, deadlineDate: '2026-12-05' }),
    task({ title: 'Paint the hallway', areaId: home, deadlineDate: '2026-12-20' }),
    task({ title: 'Hang the mirror', areaId: home, deadlineDate: '2026-12-03', status: 'done', completedAt: '2026-12-01T10:00:00Z' }),
    task({ title: 'Pack books', projectId: move, tags: ['packing'] }),
    task({ title: 'Buy hooks', tags: ['errands'], areaId: errands }),
    task({ title: 'Book the venue', people: [{ personId: SAM, role: 'responsible' }] }),
    task({ title: 'Renew passport', description: 'photos and the form' }),
    task({ title: 'Send Mom the recipe', people: [{ personId: MOM, role: 'promised_to' }], necessity: 'must' }),
  ];
  const fctx: FilterContext = {
    ...ctx,
    areas: new Map<Ref, { name: string }>([[home, { name: 'Home' }], [errands, { name: 'Errands' }]]),
    projects: new Map([[move, { name: 'Move apartment', areaId: home, sections: [] }]]),
    people: new Map<Ref, { name: string }>([[MOM, { name: 'Mom' }], [SAM, { name: 'Sam' }]]),
    tasksById: new Map(tasks.map((t) => [t.id, t])),
  };
  const run = (q: string) => tasks.filter((t) => matchesQuery(t, parseQuery(q), fctx)).map((t) => t.title);

  it('parses fields, negation, symbols and plain words', () => {
    const q = parseQuery('area:Home due:<7d -is:done #packing @Sam !must "hall way" paint');
    expect(q.clauses.map((c) => [c.neg, c.field, c.value])).toEqual([
      [false, 'area', 'Home'], [false, 'due', '<7d'], [true, 'is', 'done'], [false, 'tag', 'packing'], [false, 'person', 'Sam'], [false, 'necessity', 'must'],
    ]);
    expect(q.words).toEqual(['hall way', 'paint']);
  });
  it('area:Home due:<7d -is:done', () => expect(run('area:Home due:<7d -is:done')).toEqual(['Fix the leaky tap']));
  it('includes a project’s tasks in its area', () => expect(run('area:home')).toEqual(['Fix the leaky tap', 'Paint the hallway', 'Pack books']));
  it('is:done shows completed work', () => expect(run('is:done')).toEqual(['Hang the mirror']));
  it('tags, people, roles and necessity', () => {
    expect(run('#errands')).toEqual(['Buy hooks']);
    expect(run('@sam')).toEqual(['Book the venue']);
    expect(run('is:delegated')).toEqual(['Book the venue']);
    expect(run('is:promise')).toEqual(['Send Mom the recipe']);
    expect(run('!must')).toEqual(['Send Mom the recipe']); // due Saturday isn't a must; a promise marked must is
    expect(run('!must -@mom')).toEqual([]);
    expect(run('!optional area:home')).toEqual(['Fix the leaky tap', 'Paint the hallway', 'Pack books']);
  });
  it('finds text with typos, in titles and descriptions', () => {
    expect(run('pasport')).toEqual(['Renew passport']);
    expect(run('form')).toEqual(['Renew passport']);
    expect(run('project:move')).toEqual(['Pack books']);
  });
  it('sorts by deadline and groups by area', () => {
    const open = tasks.filter((t) => matchesQuery(t, parseQuery(''), fctx));
    expect(sortTasks(open, 'due', fctx).slice(0, 2).map((t) => t.title)).toEqual(['Fix the leaky tap', 'Paint the hallway']);
    expect(groupTasks(open, 'area', fctx).map((g) => [g.label, g.tasks.length])).toEqual([['Home', 3], ['Errands', 1], ['No area', 3]]);
  });
});

describe('rank keys', () => {
  it('always fall strictly between their neighbours, and stay short', () => {
    fc.assert(fc.property(fc.array(fc.nat(1000), { minLength: 1, maxLength: 60 }), (inserts) => {
      const keys: string[] = [];
      for (const at of inserts) {
        const i = at % (keys.length + 1);
        const k = rankBetween(keys[i - 1] ?? null, keys[i] ?? null);
        if (i > 0 && !(keys[i - 1]! < k)) return false;
        if (i < keys.length && !(k < keys[i]!)) return false;
        keys.splice(i, 0, k);
      }
      return true;
    }), { numRuns: 500, seed: 7 });
  });
  it('spread 200 bulk items with short keys', () => {
    const keys = ranksBetween('m', null, 200);
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(200);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(4);
  });
});

describe('fuzzy search', () => {
  it('matches like pg_trgm', () => {
    expect(similarity('Renew passport', 'renew pasport')).toBeGreaterThan(0.6);
    expect(textMatches('Renew passport', 'pasport')).toBe(true);
    expect(textMatches('Renew passport', 'piano')).toBe(false);
    expect(searchScore('Pack books', 'pack')).toBeGreaterThan(searchScore('Unpack books', 'pack'));
  });

  it('scores many texts with the needle worked out once, exactly as one at a time did', () => {
    // the original, one text at a time (before the caches in shared/search/fuzzy.ts), as the reference
    const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    const grams = (s: string) => { const out = new Set<string>(); for (const w of norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)) { const p = `  ${w} `; for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3)); } return out; };
    const wordSim = (needle: string, hay: string) => {
      const tn = grams(needle); if (!tn.size) return 0;
      const words = norm(hay).split(/[^\p{L}\p{N}]+/u).filter(Boolean), n = norm(needle).split(/[^\p{L}\p{N}]+/u).filter(Boolean).length || 1;
      let best = 0;
      for (let i = 0; i < words.length; i++) { const tw = grams(words.slice(i, i + n).join(' ')); let shared = 0; for (const t of tn) if (tw.has(t)) shared++; best = Math.max(best, shared / tn.size); }
      return best;
    };
    const reference = (hay: string, needle: string) => {
      const h = norm(hay), n = norm(needle).trim();
      if (!n) return 0; if (h === n) return 1; if (h.startsWith(n)) return 0.9;
      if (new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(h)) return 0.8;
      if (h.includes(n)) return 0.7;
      const s = wordSim(n, h); return s >= 0.5 ? 0.6 * s : 0;
    };
    const texts = ['Renew passport', 'Call the dentist about the crown', 'Crème brûlée for Sam’s birthday', 'İstanbul trip', 'dry-cleaning (pick up)', '', 'a', 'The Dentist!',
      'Boiler service, then pay the plumber', 'Notes: the boiler servicing went fine; next one in March.', 'x'.repeat(300), 'C++ and (regex) [chars] *stars*'];
    const needles = ['d', 'den', 'dentist', 'dentst', 'boiler service', 'boiler servce', 'creme', 'brûlée', 'İstanbul', 'pasport', 'dry clean', '  spaced  out ', '(regex)', 'c++', '*', 'x'];
    fc.assert(fc.property(fc.constantFrom(...needles, 'zz'), fc.array(fc.constantFrom(...texts, 'Pack books', 'Unpack books'), { minLength: 1, maxLength: 6 }), (needle, list) => {
      const score = scorer(needle);
      for (const t of [...list, ...list]) expect(score(t)).toBe(reference(t, needle));
    }));
    for (const n of needles) for (const t of texts) expect(searchScore(t, n)).toBe(reference(t, n));
  });
});
