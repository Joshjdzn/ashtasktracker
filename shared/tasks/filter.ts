// The filter language, shared by search and saved views. A saved view stores
// its query as text, so it can be read and edited like a search:
//
//   area:Home due:<7d -is:done          is:waiting @Sam            #errands is:unscheduled
//   project:"Move apartment" !must      scheduled:today            due:overdue
//
// Words without a prefix search titles and descriptions, tolerating typos.
// Unless the query says is:done / is:all, only open tasks match.

import { addDays } from '../time/civil';
import { type GroupBy, type Ref, type SortBy, type Task, PRIORITIES } from './model';
import { type DayContext, type Derived, attention, derive, isTerminal } from './state';
import { textMatches } from '../search/fuzzy';

export interface Clause { neg: boolean; field: string; value: string; raw: string }
export interface Query { clauses: Clause[]; words: string[]; includeDone: boolean }

const FIELDS = new Set(['is', 'area', 'project', 'tag', 'person', 'due', 'scheduled', 'when', 'available', 'priority', 'necessity', 'channel', 'section']);
export const IS_VALUES = ['open', 'done', 'all', 'waiting', 'someday', 'inbox', 'overdue', 'today', 'scheduled', 'unscheduled', 'blocked', 'delegated', 'commitment', 'promise', 'request', 'available', 'later', 'subtask', 'urgent', 'routine'] as const;

/** Split a query into clauses ("area:Home", "-is:done", "#tag", "@name", "!high") and plain words. */
export function parseQuery(q: string): Query {
  const clauses: Clause[] = [];
  const words: string[] = [];
  for (const m of q.matchAll(/(-?)(?:([a-z]+):(?:"([^"]*)"|(\S+))|#("[^"]+"|\S+)|@("[^"]+"|\S+)|!(\S+)|"([^"]+)"|(\S+))/gi)) {
    const neg = m[1] === '-';
    const unq = (s: string) => s.replace(/^"|"$/g, '');
    if (m[2] && FIELDS.has(m[2].toLowerCase())) clauses.push({ neg, field: m[2].toLowerCase() === 'when' ? 'scheduled' : m[2].toLowerCase(), value: m[3] ?? m[4] ?? '', raw: m[0] });
    else if (m[5]) clauses.push({ neg, field: 'tag', value: unq(m[5]), raw: m[0] });
    else if (m[6]) clauses.push({ neg, field: 'person', value: unq(m[6]), raw: m[0] });
    else if (m[7] && ['must', 'optional'].includes(m[7].toLowerCase())) clauses.push({ neg, field: 'necessity', value: m[7], raw: m[0] });
    else if (m[7] && (PRIORITIES as readonly string[]).includes(m[7].toLowerCase())) clauses.push({ neg, field: 'priority', value: m[7], raw: m[0] });
    else words.push(m[8] ?? m[0]);
  }
  const includeDone = clauses.some((c) => c.field === 'is' && !c.neg && ['done', 'all'].includes(c.value.toLowerCase()));
  return { clauses, words, includeDone };
}

export interface FilterContext extends DayContext {
  areas: Map<Ref, { name: string }>;
  projects: Map<Ref, { name: string; areaId: Ref | null; sections: { id: Ref; name: string }[] }>;
  people: Map<Ref, { name: string }>;
  tasksById: Map<Ref, Task>;
}

export function matchesQuery(t: Task, q: Query, ctx: FilterContext, d = derive(t, ctx, ctx.tasksById)): boolean {
  if (t.deletedAt) return false;
  // routine occurrences only when asked for (is:routine): repeating things don't crowd your lists
  if (t.kind === 'occurrence' && !q.clauses.some((c) => c.field === 'is' && !c.neg && c.value.toLowerCase() === 'routine')) return false;
  if (!q.includeDone && isTerminal(t)) return false;
  for (const c of q.clauses) if (clauseMatches(t, d, c, ctx) === c.neg) return false;
  if (q.words.length) {
    const hay = `${t.title} ${t.description} ${t.checklist.map((i) => i.text).join(' ')}`;
    if (!q.words.every((w) => w.startsWith('-') ? !textMatches(hay, w.slice(1)) : textMatches(hay, w))) return false;
  }
  return true;
}

function clauseMatches(t: Task, d: Derived, c: Clause, ctx: FilterContext): boolean {
  const v = c.value.toLowerCase();
  const same = (a: string | undefined) => !!a && a.toLowerCase() === v;
  const starts = (a: string | undefined) => !!a && a.toLowerCase().startsWith(v);
  switch (c.field) {
    case 'is': return isValue(t, d, v, ctx);
    case 'area': {
      const areaId = t.areaId ?? (t.projectId != null ? ctx.projects.get(t.projectId)?.areaId ?? null : null);
      return v === 'none' ? areaId == null : areaId != null && starts(ctx.areas.get(areaId)?.name);
    }
    case 'project': return v === 'none' ? t.projectId == null : t.projectId != null && starts(ctx.projects.get(t.projectId)?.name);
    case 'section': return t.projectId != null && t.sectionId != null && starts(ctx.projects.get(t.projectId)?.sections.find((s) => s.id === t.sectionId)?.name);
    case 'tag': return v === 'none' ? t.tags.length === 0 : t.tags.some((x) => x.toLowerCase() === v);
    case 'person': return t.people.some((p) => starts(ctx.people.get(p.personId)?.name));
    case 'priority': return same(t.priority);
    case 'necessity': return d.necessity === v;
    case 'channel': return v === 'none' ? !t.channel : v === 'any' ? !!t.channel : same(t.channel ?? undefined);
    case 'due': return dateMatches(t.deadlineDate, v, ctx, d.overdue);
    case 'scheduled': return dateMatches(t.scheduledDate, v, ctx, false);
    case 'available': return dateMatches(t.availableDate, v, ctx, false);
    default: return true;
  }
}

function isValue(t: Task, d: Derived, v: string, ctx: FilterContext): boolean {
  switch (v) {
    case 'open': return d.live;
    case 'done': return t.status === 'done';
    case 'all': return true;
    case 'waiting': return d.waiting || d.delegated;
    case 'someday': return t.status === 'someday';
    case 'inbox': return t.status === 'inbox';
    case 'overdue': return d.overdue;
    case 'today': return d.inToday;
    case 'scheduled': return d.scheduledFuture;
    case 'unscheduled': return !t.scheduledDate && !t.deadlineDate;
    case 'blocked': return d.blocked;
    case 'delegated': return d.delegated;
    case 'commitment': return d.commitment;
    case 'promise': return t.people.some((p) => p.role === 'promised_to' && p.personId !== ctx.selfId);
    case 'request': return t.people.some((p) => p.role === 'requester' && p.personId !== ctx.selfId);
    case 'available': return !d.notYetAvailable;
    case 'later': return d.notYetAvailable;
    case 'subtask': return t.parentId != null;
    case 'urgent': return t.priority === 'urgent';
    case 'routine': return t.kind === 'occurrence';
    default: return false;
  }
}

/** today, tomorrow, overdue, none, any, week, <7d, >3d, YYYY-MM-DD */
function dateMatches(date: string | null, v: string, ctx: DayContext, overdue: boolean): boolean {
  if (v === 'none') return date === null;
  if (v === 'any') return date !== null;
  if (date === null) return false;
  if (v === 'overdue') return overdue || date < ctx.today;
  if (v === 'today') return date <= ctx.today;
  if (v === 'tomorrow') return date === addDays(ctx.today, 1);
  if (v === 'week') return date <= addDays(ctx.today, 6);
  const rel = /^([<>]=?)(\d{1,3})d$/.exec(v);
  if (rel) {
    const limit = addDays(ctx.today, Number(rel[2]));
    return rel[1]!.startsWith('<') ? date <= limit : date > limit;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return date === v;
  return false;
}

// ── sorting and grouping (views) ──────────────────────────────────────────

export function sortTasks(tasks: Task[], sort: SortBy, ctx: FilterContext): Task[] {
  const key = new Map(tasks.map((t) => {
    const d = derive(t, ctx, ctx.tasksById);
    return [t.id, { d, a: attention(t, d, ctx) }] as const;
  }));
  const time = (x: Date | null) => x?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const cmp: Record<SortBy, (a: Task, b: Task) => number> = {
    smart: (a, b) => key.get(b.id)!.a.score - key.get(a.id)!.a.score || time(key.get(a.id)!.d.deadlineAt) - time(key.get(b.id)!.d.deadlineAt) || (a.scheduledDate ?? '9').localeCompare(b.scheduledDate ?? '9'),
    due: (a, b) => time(key.get(a.id)!.d.deadlineAt) - time(key.get(b.id)!.d.deadlineAt),
    scheduled: (a, b) => (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999') || (a.scheduledTime ?? '99').localeCompare(b.scheduledTime ?? '99'),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    title: (a, b) => a.title.localeCompare(b.title),
    priority: (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority),
  };
  return [...tasks].sort((a, b) => cmp[sort](a, b) || (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
}

export function groupTasks(tasks: Task[], by: GroupBy, ctx: FilterContext): { key: string; label: string; tasks: Task[] }[] {
  if (by === 'none') return [{ key: 'all', label: '', tasks }];
  const groups = new Map<string, { key: string; label: string; tasks: Task[] }>();
  const add = (key: string, label: string, t: Task) => {
    if (!groups.has(key)) groups.set(key, { key, label, tasks: [] });
    groups.get(key)!.tasks.push(t);
  };
  for (const t of tasks) {
    if (by === 'area') {
      const areaId = t.areaId ?? (t.projectId != null ? ctx.projects.get(t.projectId)?.areaId ?? null : null);
      add(String(areaId ?? '~'), areaId != null ? ctx.areas.get(areaId)?.name ?? 'Area' : 'No area', t);
    } else if (by === 'project') add(String(t.projectId ?? '~'), t.projectId != null ? ctx.projects.get(t.projectId)?.name ?? 'Project' : 'No project', t);
    else if (by === 'day') add(t.scheduledDate ?? t.deadlineDate ?? '~', t.scheduledDate ?? t.deadlineDate ?? 'No date', t);
    else if (by === 'priority') add(String(PRIORITIES.indexOf(t.priority)), t.priority[0]!.toUpperCase() + t.priority.slice(1), t);
    else if (by === 'status') add(t.status, t.status.replace('_', ' '), t);
    else if (by === 'tag') for (const tag of t.tags.length ? t.tags : ['~']) add(tag.toLowerCase(), tag === '~' ? 'No tag' : `#${tag}`, t);
  }
  return [...groups.values()].sort((a, b) => (a.key === '~' ? 1 : b.key === '~' ? -1 : a.key.localeCompare(b.key, undefined, { numeric: true })));
}
