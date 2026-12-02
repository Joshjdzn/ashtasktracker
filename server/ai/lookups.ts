// The assistant's lookups (Phase 7, D68): a few read-only views of one
// account's records, built from the same world the rules use. They return the
// least that answers a question: titles, dates, status, project names, the
// names and roles of people on a task, appointment titles and times, free
// time. Never descriptions, notes, attachments, contact details or anything
// secret. Every id they return is remembered, so an answer can only point at
// (or propose changing) records it was actually shown.

import { z } from 'zod';
import type { World } from '../../shared/intel/world';
import type { Task } from '../../shared/tasks/model';
import { recommend } from '../../shared/intel/focus';
import { detect, shown } from '../../shared/intel/detect';
import type { SuggestionState } from '../../shared/intel/kinds';
import { projectFlags } from '../../shared/tasks/projects';
import { eventStart } from '../../shared/intel/focus';
import { addDays, daysBetween, isRealDate } from '../../shared/time/civil';
import { civilOf } from '../../shared/time/zone';
import { logicalDate } from '../../shared/time/logicalday';
import { remainingMin } from '../../shared/intel/world';
import type { AiLookup } from './provider';

export interface Seen { tasks: Set<number>; projects: Set<number>; events: Set<number> }

const FILTERS = ['today', 'overdue', 'waiting', 'promised', 'upcoming', 'all_open', 'done_recently'] as const;
const strict = (props: Record<string, unknown>) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });

export function lookups(w: World, states: Map<string, SuggestionState>): { list: AiLookup[]; seen: Seen } {
  const seen: Seen = { tasks: new Set(), projects: new Set(), events: new Set() };
  const id = (r: unknown) => (typeof r === 'number' ? r : Number(String(r)));
  const taskRow = (t: Task) => {
    seen.tasks.add(id(t.id));
    const d = w.derived(t);
    return {
      id: id(t.id), title: t.title.slice(0, 200), status: t.status, due: t.deadlineDate, dueTime: t.deadlineTime, planned: t.scheduledDate, plannedTime: t.scheduledTime,
      overdue: d.overdue, priority: t.priority, must: d.necessity === 'must', project: w.project(t.projectId)?.name ?? null, area: w.area(t.areaId)?.name ?? null,
      people: t.people.filter((p) => w.day.selfId == null || w.key(p.personId) !== w.key(w.day.selfId)).map((p) => ({ name: w.person(p.personId)?.name ?? 'someone', role: p.role })),
      expected: t.expectedBy, followUp: t.followUpDate, estimateMin: t.estimateMin, leftMin: remainingMin(w, t), completed: t.completedAt ? logicalDate(new Date(t.completedAt), w.day.tz, w.day.rollover) : null,
    };
  };
  const list: AiLookup[] = [
    {
      name: 'tasks',
      description: 'Your tasks, filtered: today (what deserves attention today, in order), overdue, waiting (on someone else), promised (promises and requests you owe), upcoming (due or planned in the next 14 days), all_open, done_recently (finished in the last 14 days). query narrows by words in the title (or null).',
      inputSchema: strict({ filter: { type: 'string', enum: [...FILTERS] }, query: { type: ['string', 'null'] }, limit: { type: 'integer' } }),
      input: z.object({ filter: z.enum(FILTERS), query: z.string().max(100).nullable(), limit: z.number().int() }),
      run: async (raw) => {
        const i = raw as { filter: (typeof FILTERS)[number]; query: string | null; limit: number };
        const today = w.day.today;
        let tasks: Task[];
        switch (i.filter) {
          case 'today': tasks = recommend(w).map((r) => r.task).filter((t) => t.kind !== 'occurrence'); break;
          case 'overdue': tasks = w.open.filter((t) => w.derived(t).overdue); break;
          case 'waiting': tasks = w.open.filter((t) => w.derived(t).waiting || w.derived(t).delegated); break;
          case 'promised': tasks = w.open.filter((t) => w.derived(t).commitment); break;
          case 'upcoming': tasks = w.open.filter((t) => [t.deadlineDate, t.scheduledDate].some((x) => x && x >= today && x <= addDays(today, 14))); break;
          case 'done_recently': tasks = w.tasks.filter((t) => t.kind !== 'occurrence' && t.status === 'done' && !t.deletedAt); break;
          default: tasks = w.open;
        }
        if (i.query) { const q = i.query.toLowerCase(); tasks = tasks.filter((t) => t.title.toLowerCase().includes(q)); }
        return tasks.slice(0, Math.max(1, Math.min(40, i.limit))).map(taskRow);
      },
    },
    {
      name: 'calendar',
      description: 'Appointments and busy events between two dates (YYYY-MM-DD, at most 14 days apart), and each day’s open time in your hours and how much is already planned.',
      inputSchema: strict({ from: { type: 'string' }, to: { type: 'string' } }),
      input: z.object({ from: z.string().refine(isRealDate), to: z.string().refine(isRealDate) }),
      run: async (raw) => {
        const i = raw as { from: string; to: string };
        const from = i.from < w.day.today ? w.day.today : i.from;
        const to = daysBetween(from, i.to) > 14 ? addDays(from, 14) : i.to;
        const appointments = w.events.filter((e) => !e.deletedAt && e.status !== 'cancelled' && !e.blockKey && (e.isAppointment || w.busyEvents.includes(e)))
          .map((e) => ({ e, at: eventStart(e, w.day.tz) })).filter((x) => x.at && civilOf(x.at, w.day.tz).date >= from && civilOf(x.at, w.day.tz).date <= to)
          // at most 60, titles shortened: a subscribed calendar full of events can't blow up what's sent (or what it costs)
          .slice(0, 60)
          .map(({ e, at }) => { seen.events.add(id(e.id)); return { id: id(e.id), title: e.title.slice(0, 120), start: e.allDay ? e.startDate : civilOf(at!, w.day.tz), allDay: e.allDay }; });
        const days = [];
        for (let d = from; d <= to; d = addDays(d, 1)) { const c = w.capacity(d); days.push({ date: d, openMin: c.availableMin, plannedMin: c.blockedMin + c.estimatedMin, freeMin: c.freeMin }); }
        return { appointments, days };
      },
    },
    {
      name: 'projects',
      description: 'Your active and planned projects: deadline, open and finished tasks, and what needs attention (late, milestone, at risk, stalled, no next step).',
      inputSchema: strict({}),
      input: z.object({}),
      run: async () => w.projects.filter((p) => !p.deletedAt && !p.archivedAt && (p.status === 'active' || p.status === 'planning')).map((p) => {
        seen.projects.add(id(p.id));
        const mine = w.tasks.filter((t) => t.projectId != null && w.key(t.projectId) === w.key(p.id) && !t.deletedAt);
        return { id: id(p.id), name: p.name, status: p.status, deadline: p.deadlineDate, open: mine.filter((t) => !t.completedAt).length, done: mine.filter((t) => t.status === 'done').length,
          needs: projectFlags(p, w.tasks, { today: w.day.today, zone: w.day.tz, rollover: w.day.rollover, selfId: w.day.selfId, health: w.health }).map((f) => f.rule) };
      }),
    },
    {
      name: 'suggestions',
      description: 'What the rules noticed that could use a decision (an overdue promise, no reply, a stalled project, too little time before a deadline…), with why.',
      inputSchema: strict({}),
      input: z.object({}),
      run: async () => shown(detect(w), states, w.day.today).slice(0, 15).map((s) => ({ kind: s.kind, title: s.title, why: s.why })),
    },
  ];
  return { list, seen };
}
