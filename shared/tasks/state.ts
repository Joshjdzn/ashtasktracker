// What a task's data means right now: overdue, carried over, not yet available,
// blocked, delegated, a commitment, must or optional. Computed, never stored,
// so it can't disagree with the data. And Today's five lanes (product.md §5).

import { addDays } from '../time/civil';
import { resolve } from '../time/zone';
import { dayBounds } from '../time/logicalday';
import { type Necessity, type Ref, type Task, TERMINAL } from './model';

export interface DayContext {
  now: Date;
  /** logical date */
  today: string;
  tz: string;
  rollover: string;
  /** the self person's id ("me"), for roles */
  selfId: Ref | null;
  weekStart: number;
}

export interface Derived {
  live: boolean;
  scheduledAt: Date | null;
  deadlineAt: Date | null;
  availableAt: Date | null;
  overdue: boolean;
  dueToday: boolean;
  scheduledToday: boolean;
  carriedOver: boolean;
  scheduledFuture: boolean;
  notYetAvailable: boolean;
  delegated: boolean;
  waiting: boolean;
  commitment: boolean;
  blocked: boolean;
  necessity: Necessity;
  inToday: boolean;
}

export function deadlineAt(t: Pick<Task, 'deadlineDate' | 'deadlineTime'>, tz: string): Date | null {
  if (!t.deadlineDate) return null;
  // an untimed deadline is the end of that calendar day ("by Friday" means Friday)
  return t.deadlineTime ? resolve(t.deadlineDate, t.deadlineTime, tz) : new Date(resolve(t.deadlineDate, '23:59', tz).getTime() + 59_000);
}
export function scheduledAt(t: Pick<Task, 'scheduledDate' | 'scheduledTime'>, tz: string): Date | null {
  return t.scheduledDate && t.scheduledTime ? resolve(t.scheduledDate, t.scheduledTime, tz) : null;
}
export function availableAt(t: Pick<Task, 'availableDate' | 'availableTime'>, tz: string, rollover: string): Date | null {
  return t.availableDate ? resolve(t.availableDate, t.availableTime ?? rollover, tz) : null;
}

export const isTerminal = (t: Pick<Task, 'status'>) => TERMINAL.has(t.status);
export const isLive = (t: Pick<Task, 'status' | 'deletedAt'>) => !t.deletedAt && !isTerminal(t);

export function derive(t: Task, ctx: DayContext, byId?: Map<Ref, Task>): Derived {
  const live = isLive(t);
  const sAt = scheduledAt(t, ctx.tz), dAt = deadlineAt(t, ctx.tz), aAt = availableAt(t, ctx.tz, ctx.rollover);
  const now = ctx.now.getTime();
  const overdue = live && !!dAt && dAt.getTime() < now;
  const dueToday = live && !overdue && t.deadlineDate !== null && t.deadlineDate <= ctx.today;
  const scheduledToday = t.scheduledDate === ctx.today;
  const carriedOver = live && t.scheduledDate !== null && t.scheduledDate < ctx.today && !overdue;
  const scheduledFuture = t.scheduledDate !== null && t.scheduledDate > ctx.today;
  const notYetAvailable = !!aAt && aAt.getTime() > now;
  const others = (role: string) => t.people.some((p) => p.role === role && p.personId !== ctx.selfId);
  const delegated = others('responsible');
  const waiting = t.status === 'waiting' || others('waiting_on');
  const commitment = !delegated && (others('requester') || others('promised_to'));
  const blocked = live && t.dependsOn.some((id) => { const d = byId?.get(id); return !!d && isLive(d); });
  const necessity: Necessity = t.necessity ?? (overdue || dueToday || commitment || t.priority === 'urgent' ? 'must' : 'optional');
  const inToday = live && t.status !== 'someday' && !notYetAvailable && (overdue || dueToday || (t.scheduledDate !== null && t.scheduledDate <= ctx.today));
  return { live, scheduledAt: sAt, deadlineAt: dAt, availableAt: aAt, overdue, dueToday, scheduledToday, carriedOver, scheduledFuture, notYetAvailable, delegated, waiting, commitment, blocked, necessity, inToday };
}

// ── attention: the explainable ranking, and the reason chip ───────────────

export interface Attention { score: number; reason: string | null }

export function attention(t: Task, d: Derived, ctx: DayContext, dependents = 0): Attention {
  const now = ctx.now.getTime();
  const signals: { w: number; why: string }[] = [];
  const hours = (ms: number) => ms / 3_600_000;
  if (d.overdue && d.deadlineAt) signals.push({ w: 100, why: `overdue ${ageText(now - d.deadlineAt.getTime())}` });
  else if (d.deadlineAt) {
    const left = d.deadlineAt.getTime() - now;
    const need = (t.estimateMin ?? 0) * 60_000 * 2;
    if (left <= Math.max(3 * 3_600_000, need)) signals.push({ w: 60, why: `deadline in ${hours(left) < 1 ? `${Math.max(1, Math.round(left / 60_000))} min` : `${Math.round(hours(left))} h`}${t.estimateMin ? ` · ~${t.estimateMin}m` : ''}` });
    else if (d.dueToday) signals.push({ w: 45, why: 'due today' });
  }
  if (d.scheduledAt && d.scheduledToday && d.scheduledAt.getTime() - now <= 30 * 60_000) signals.push({ w: 40, why: `scheduled ${clockText(t.scheduledTime!)}` });
  if (d.commitment) {
    const who = t.people.find((p) => (p.role === 'promised_to' || p.role === 'requester') && p.personId !== ctx.selfId);
    signals.push({ w: 30, why: who?.role === 'promised_to' ? 'a promise' : 'someone asked' });
  }
  if (dependents > 0) signals.push({ w: Math.min(30, dependents * 10), why: `unblocks ${dependents}` });
  if (t.priority === 'urgent') signals.push({ w: 30, why: 'urgent' });
  else if (t.priority === 'high') signals.push({ w: 15, why: 'high priority' });
  else if (t.priority === 'low') signals.push({ w: -10, why: '' });
  if (d.carriedOver && t.timesPostponed >= 3) signals.push({ w: 10, why: `carried ${t.timesPostponed}×` });
  else if (d.carriedOver) signals.push({ w: 5, why: 'carried over' });
  const score = signals.reduce((s, x) => s + x.w, 0);
  const top = signals.filter((x) => x.why).sort((a, b) => b.w - a.w)[0];
  return { score, reason: top?.why ?? null };
}

const ageText = (ms: number) => {
  const h = ms / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 24) return `${Math.round(h)} h`;
  const days = Math.round(h / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
};
export const clockText = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

// ── Today's lanes ─────────────────────────────────────────────────────────

export type Lane = 'now' | 'must' | 'could' | 'waiting' | 'coming';
export interface LaneItem { task: Task; d: Derived; a: Attention }
export interface TodayModel {
  now: LaneItem[]; must: LaneItem[]; could: LaneItem[]; waiting: LaneItem[]; coming: LaneItem[];
  done: Task[];
  counts: { overdue: number; must: number; waiting: number; inbox: number; doneToday: number };
}

export const NOW_LIMIT = 5;
const COMING_DAYS = 3;

export function todayModel(tasks: Task[], ctx: DayContext): TodayModel {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const dependents = new Map<Ref, number>();
  for (const t of tasks) if (isLive(t)) for (const dep of t.dependsOn) dependents.set(dep, (dependents.get(dep) ?? 0) + 1);
  const { start: dayStart, end: dayEnd } = dayBounds(ctx.today, ctx.tz, ctx.rollover);
  const horizon = addDays(ctx.today, COMING_DAYS);
  const m: TodayModel = { now: [], must: [], could: [], waiting: [], coming: [], done: [], counts: { overdue: 0, must: 0, waiting: 0, inbox: 0, doneToday: 0 } };
  const nowCandidates: LaneItem[] = [];

  for (const t of tasks) {
    if (t.deletedAt) continue;
    if (t.status === 'done' && t.completedAt && Date.parse(t.completedAt) >= dayStart.getTime() && Date.parse(t.completedAt) < dayEnd.getTime()) { m.done.push(t); continue; }
    if (!isLive(t)) continue;
    if (t.status === 'inbox' && !t.scheduledDate && !t.deadlineDate) { m.counts.inbox++; continue; }
    const d = derive(t, ctx, byId);
    const item: LaneItem = { task: t, d, a: attention(t, d, ctx, dependents.get(t.id) ?? 0) };
    if (d.overdue) m.counts.overdue++;
    if (!d.inToday) {
      const soon = (t.deadlineDate !== null && t.deadlineDate > ctx.today && t.deadlineDate <= horizon) || (t.scheduledDate !== null && t.scheduledDate > ctx.today && t.scheduledDate <= horizon);
      if (soon && !d.notYetAvailable && t.status !== 'someday') m.coming.push(item);
      continue;
    }
    if (d.delegated || d.waiting) { m.waiting.push(item); continue; }
    const nowMs = ctx.now.getTime();
    const isNow = (d.scheduledAt && d.scheduledToday && d.scheduledAt.getTime() - nowMs <= 30 * 60_000)
      || (d.deadlineAt && !d.overdue && d.deadlineAt.getTime() - nowMs <= Math.max(3 * 3_600_000, (t.estimateMin ?? 0) * 120_000));
    if (isNow) nowCandidates.push(item);
    else if (d.necessity === 'must') m.must.push(item);
    else m.could.push(item);
  }
  const byScore = (a: LaneItem, b: LaneItem) => b.a.score - a.a.score || when(a) - when(b) || (a.task.rank < b.task.rank ? -1 : 1);
  nowCandidates.sort(byScore);
  m.now = nowCandidates.slice(0, NOW_LIMIT);
  for (const extra of nowCandidates.slice(NOW_LIMIT)) (extra.d.necessity === 'must' ? m.must : m.could).push(extra);
  m.must.sort(byScore);
  m.could.sort(byScore);
  m.waiting.sort(byScore);
  m.coming.sort((a, b) => (dateOf(a) < dateOf(b) ? -1 : dateOf(a) > dateOf(b) ? 1 : byScore(a, b)));
  m.done.sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!));
  m.counts.must = m.must.length + m.now.filter((x) => x.d.necessity === 'must').length;
  m.counts.waiting = m.waiting.length;
  m.counts.doneToday = m.done.length;
  return m;
}

const when = (x: LaneItem) => (x.d.scheduledAt ?? x.d.deadlineAt)?.getTime() ?? Number.MAX_SAFE_INTEGER;
const dateOf = (x: LaneItem) => [x.task.deadlineDate, x.task.scheduledDate].filter((v): v is string => !!v).sort()[0] ?? '9999';
