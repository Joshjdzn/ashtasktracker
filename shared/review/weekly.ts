// The weekly review's content, worked out from your data: what you got done
// in the last seven days, what's unfinished or overdue, what's due in the
// next seven, how each project stands, what you're waiting on and owe, how
// your routines and weekly goals went, and which areas are due a review.
// It complements the end-of-day review (that one is about today and
// tomorrow); nothing here changes anything by itself.

import { addDays, weekStartOf } from '../time/civil';
import { logicalDate } from '../time/logicalday';
import { type Area, type Project, type ProjectHealth, type Ref, type Routine, type Task, TERMINAL } from '../tasks/model';
import { type Commitment, LONG_WAIT_DAYS, ledger, waitSignals, waitingModel } from '../tasks/commitments';
import { type ProjectFlag, type Progress, areaReviewDue, nextActions, progressOf, projectFlags, tasksOf } from '../tasks/projects';

export const STEPS = ['summary', 'done', 'inbox', 'overdue', 'deadlines', 'calendar', 'projects', 'waiting', 'promises', 'routines', 'areas', 'suggestions', 'priorities', 'mind'] as const;
export type Step = (typeof STEPS)[number];
export const STEP_TITLE: Record<Step, string> = {
  summary: 'The week in brief', done: 'What you got done', inbox: 'Your Inbox', overdue: 'Unfinished and overdue', deadlines: 'Due in the next week', calendar: 'Next week on your calendar', projects: 'Your projects',
  waiting: 'Waiting on others', promises: 'What you owe', routines: 'Routines and weekly goals', areas: 'Areas due a review', suggestions: 'Suggestions', priorities: 'Next week’s priorities',
  mind: 'Anything else on your mind?',
};

export interface WeekCtx { today: string; zone: string; rollover: string; weekStart: number; selfId: Ref | null; health?: ProjectHealth | null }
export interface RoutineWeek { routine: Routine; done: number; missed: number; skipped: number; open: number; goal: { progress: number; target: number; unit: string | null } | null }
export interface ProjectWeek { project: Project; progress: Progress; flags: ProjectFlag[]; next: Task[] }

export interface WeeklyReview {
  /** the week this review belongs to (its first day): the review resumes there on any device */
  period: string;
  /** the last seven days, today included */
  from: string;
  /** the next seven days, from tomorrow */
  next: { from: string; to: string };
  done: Task[];
  finishedProjects: Project[];
  inbox: Task[];
  overdue: Task[];
  /** planned for an earlier day and not done (not past a deadline) */
  carried: Task[];
  deadlines: Task[];
  projects: ProjectWeek[];
  waiting: { due: Task[]; long: Task[]; late: Task[] };
  promises: Commitment[];
  routines: RoutineWeek[];
  areas: Area[];
}

const live = (t: Task) => !t.deletedAt && t.kind !== 'occurrence';
const open = (t: Task) => live(t) && !TERMINAL.has(t.status);

export function weeklyReview(d: { tasks: Task[]; projects: Project[]; areas: Area[]; routines: Routine[] }, c: WeekCtx): WeeklyReview {
  const from = addDays(c.today, -6);
  const dayOf = (iso: string) => logicalDate(new Date(iso), c.zone, c.rollover);
  const archived = new Set(d.projects.filter((p) => p.archivedAt || p.deletedAt).map((p) => String(p.id)));
  const tasks = d.tasks.filter((t) => t.projectId == null || !archived.has(String(t.projectId)));
  const next = { from: addDays(c.today, 1), to: addDays(c.today, 7) };

  const done = tasks.filter((t) => live(t) && t.status === 'done' && t.completedAt && dayOf(t.completedAt) >= from)
    .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!));
  const finishedProjects = d.projects.filter((p) => !p.deletedAt && p.status === 'done' && p.completedAt && dayOf(p.completedAt) >= from);
  const openTasks = tasks.filter(open);
  const overdue = openTasks.filter((t) => t.deadlineDate && t.deadlineDate < c.today).sort((a, b) => a.deadlineDate!.localeCompare(b.deadlineDate!));
  const carried = openTasks.filter((t) => t.scheduledDate && t.scheduledDate < c.today && !(t.deadlineDate && t.deadlineDate < c.today) && t.status !== 'someday')
    .sort((a, b) => a.scheduledDate!.localeCompare(b.scheduledDate!));
  const deadlines = openTasks.filter((t) => t.deadlineDate && t.deadlineDate >= c.today && t.deadlineDate <= next.to)
    .sort((a, b) => a.deadlineDate!.localeCompare(b.deadlineDate!) || (a.kind === 'milestone' ? -1 : 1));

  const projects: ProjectWeek[] = d.projects
    .filter((p) => !p.deletedAt && !p.archivedAt && (p.status === 'active' || p.status === 'planning'))
    .map((p) => ({ project: p, progress: progressOf(tasksOf(p, tasks)), flags: projectFlags(p, tasks, { today: c.today, zone: c.zone, rollover: c.rollover, selfId: c.selfId, health: c.health }), next: nextActions(p, tasks, c.today, c.selfId, 2) }))
    .sort((a, b) => b.flags.length - a.flags.length);

  const waitingDue: Task[] = [], long: Task[] = [], late: Task[] = [];
  const wm = waitingModel(tasks, c.selfId, c.today);
  for (const t of [...wm.due, ...wm.delegated, ...wm.owed, ...wm.followup, ...wm.things]) {
    const w = waitSignals(t, c.today, c.zone, c.rollover);
    if (w.followUp) waitingDue.push(t);
    else if (w.overdue) late.push(t);
    else if (w.long) long.push(t);
  }

  const promises = ledger(tasks, c.selfId, c.today).mine.filter((x) => x.state === 'overdue' || x.state === 'outstanding' || x.state === 'renegotiated');

  const weekStart = weekStartOf(c.today, c.weekStart);
  const routines: RoutineWeek[] = [];
  for (const r of d.routines) {
    if (r.deletedAt || r.status !== 'active' || r.prepFor != null) continue;
    const occ = d.tasks.filter((t) => t.kind === 'occurrence' && String(t.routineId) === String(r.id) && !t.deletedAt);
    const inWeek = occ.filter((t) => !t.occurrenceKey?.startsWith('g:') && t.scheduledDate && t.scheduledDate >= from && t.scheduledDate <= c.today);
    const goal = occ.find((t) => t.occurrenceKey === `g:${weekStart}`);
    if (!inWeek.length && !goal) continue;
    routines.push({
      routine: r,
      done: inWeek.filter((t) => t.status === 'done').length,
      missed: inWeek.filter((t) => t.status === 'missed').length,
      skipped: inWeek.filter((t) => t.status === 'skipped').length,
      open: inWeek.filter((t) => !t.completedAt).length,
      goal: goal && goal.target ? { progress: goal.progress, target: goal.target, unit: goal.unit } : null,
    });
  }

  const areas = d.areas.filter((a) => areaReviewDue(a, c.today, c.zone, c.rollover).due);
  return {
    period: weekStart, from, next, done, finishedProjects, inbox: tasks.filter((t) => live(t) && t.status === 'inbox'), overdue, carried, deadlines, projects,
    waiting: { due: waitingDue, long, late }, promises, routines, areas,
  };
}

/** Is there anything in a step? An empty one is skipped. */
/** `calendar`: how much next week has on the calendar (appointments, events, blocks, preparation), from the device; `suggestions`: how many are shown. */
export function hasContent(w: WeeklyReview, step: Step, questions = 0, calendar = 0, suggestions = 0): boolean {
  switch (step) {
    case 'summary': return true;
    case 'suggestions': return suggestions > 0;
    case 'done': return w.done.length + w.finishedProjects.length > 0;
    case 'inbox': return w.inbox.length > 0;
    case 'overdue': return w.overdue.length + w.carried.length + questions > 0;
    case 'deadlines': return w.deadlines.length > 0;
    case 'calendar': return calendar > 0;
    case 'projects': return w.projects.length > 0;
    case 'waiting': return w.waiting.due.length + w.waiting.long.length + w.waiting.late.length > 0;
    case 'promises': return w.promises.length > 0;
    case 'routines': return w.routines.length > 0;
    case 'areas': return w.areas.length > 0;
    case 'priorities': case 'mind': return true;
  }
}

export { LONG_WAIT_DAYS };
