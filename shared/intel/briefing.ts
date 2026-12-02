// The daily briefing (Today, in the morning) and the morning agenda
// notification: one short read to decide the day by. The same function makes
// both, so they always agree: your appointments, how much open time is left,
// at most three things to do first (with why) and at most three suggestions.
//
// The weekly summary (the weekly review's first step) is here too: what got
// done, what's due, which projects need you, and the week's suggestions.

import { addDays, daysBetween } from '../time/civil';
import { civilOf } from '../time/zone';
import type { CalEvent } from '../calendar/model';
import type { Project, Task } from '../tasks/model';
import { projectFlags } from '../tasks/projects';
import { eventStart, recommend, type Recommendation } from './focus';
import { detect, shown, type Suggestion } from './detect';
import type { SuggestionState } from './kinds';
import { deadlineRisks, projectRisks, type CapacityRisk, type ProjectRisk } from './schedule';
import { clockWord, dayWord, mins, plural, quoted } from './words';
import type { World } from './world';
import { logicalDate } from '../time/logicalday';

export const BRIEF_MAX = 3;

export interface Briefing {
  date: string;
  /** today's appointments still ahead (timed), and all-day ones */
  appointments: { event: CalEvent; at: Date | null; when: string }[];
  /** open time left today in your hours (after busy events and blocks), and what's planned for it */
  openMin: number;
  plannedMin: number;
  unestimated: number;
  overloaded: boolean;
  /** what to do first (at most three) */
  first: Recommendation[];
  /** how many more are up for today */
  more: number;
  /** the top suggestions you haven't set aside (at most three), and how many in all */
  suggestions: Suggestion[];
  suggestionCount: number;
  counts: { overdue: number; dueToday: number; followUps: number };
}

export function briefing(w: World, states: Map<string, SuggestionState>, all = shown(detect(w), states, w.day.today)): Briefing {
  const today = w.day.today;
  const rec = recommend(w);
  const appointments = w.events
    .filter((e) => !e.deletedAt && e.status !== 'cancelled' && e.isAppointment && !e.blockKey)
    .map((e) => ({ event: e, at: e.allDay ? null : eventStart(e, w.day.tz) }))
    .filter(({ event: e, at }) => (at ? civilOf(at, w.day.tz).date === w.nowDate && at.getTime() >= w.day.now.getTime() : !!e.startDate && e.startDate <= today && (e.endDate ?? e.startDate) > today))
    .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0))
    .map((x) => ({ ...x, when: x.at ? clockWord(civilOf(x.at, w.day.tz).time) : 'all day' }));
  const cap = w.capacity(w.nowDate);
  const openMin = cap.openSpans.reduce((n, [a, b]) => n + Math.max(0, b - Math.max(a, w.nowMin)), 0);
  const counts = { overdue: 0, dueToday: 0, followUps: 0 };
  for (const t of w.open) {
    const d = w.derived(t);
    if (d.overdue) counts.overdue++;
    else if (d.dueToday) counts.dueToday++;
    if ((d.waiting || d.delegated) && t.followUpDate && t.followUpDate <= today) counts.followUps++;
  }
  return {
    date: today, appointments, openMin, plannedMin: cap.estimatedMin + cap.blockedMin, unestimated: cap.unestimated.length, overloaded: cap.overloaded,
    first: rec.slice(0, BRIEF_MAX), more: Math.max(0, rec.length - BRIEF_MAX), suggestions: all.slice(0, BRIEF_MAX), suggestionCount: all.length, counts,
  };
}

const short = (r: Recommendation) => {
  const why = r.reasons.find((x) => x.kind !== 'fit' && x.kind !== 'priority' && x.kind !== 'must');
  return `${quoted(r.task.title, 40)}${why ? ` (${why.text.charAt(0).toLowerCase()}${why.text.slice(1)})` : ''}`;
};

/** The morning agenda notification: the briefing as a few short sentences. */
export function briefingText(b: Briefing): string {
  const parts: string[] = [];
  if (b.first.length) parts.push(`First: ${b.first.map(short).join('; ')}${b.more ? `; and ${b.more} more` : ''}.`);
  else parts.push('Nothing is due or planned for today.');
  if (b.appointments.length) {
    const a = b.appointments[0]!;
    parts.push(`${b.appointments.length === 1 ? 'An appointment' : `${b.appointments.length} appointments`}: ${a.event.title} ${a.at ? `at ${a.when}` : 'all day'}${b.appointments.length > 1 ? ' first' : ''}.`);
  }
  parts.push(b.overloaded ? `More is planned (${mins(b.plannedMin)}) than the ${mins(b.openMin)} open today.` : `${mins(b.openMin)} open today.`);
  if (b.suggestionCount) parts.push(`${plural(b.suggestionCount, 'suggestion')}: ${b.suggestions.map((s) => s.title).join('; ')}${b.suggestionCount > b.suggestions.length ? '; …' : ''}.`);
  return parts.join(' ');
}

// ── the weekly summary ─────────────────────────────────────────────────────

export interface WeeklySummary {
  from: string;
  to: string;
  /** finished in the last seven days (not routine occurrences), and of those, promises kept */
  done: Task[];
  kept: number;
  /** routine occurrences: done in their window, done late, not done in their window */
  routines: { done: number; late: number; missed: number };
  /** due in the next seven days */
  dueNext: Task[];
  /** projects that need you, with why */
  projects: { project: Project; why: string }[];
  risks: (CapacityRisk | ProjectRisk)[];
  suggestions: Suggestion[];
}

/** The week behind and the week ahead, from your own records. */
export function weeklySummary(w: World, states: Map<string, SuggestionState>): WeeklySummary {
  const today = w.day.today, from = addDays(today, -7), to = addDays(today, 7);
  const inWeek = (iso: string | null) => { if (!iso) return false; const d = logicalDate(new Date(iso), w.day.tz, w.day.rollover); return d >= from && d <= today; };
  const done = w.tasks.filter((t) => t.kind !== 'occurrence' && t.status === 'done' && inWeek(t.completedAt));
  const kept = done.filter((t) => w.derived(t).commitment || t.people.some((p) => p.role === 'promised_to' || p.role === 'requester')).length;
  const occ = w.tasks.filter((t) => t.kind === 'occurrence' && t.scheduledDate && t.scheduledDate >= from && t.scheduledDate < today);
  const late = occ.filter((t) => t.status === 'done' && t.windowEnd && t.completedAt && t.completedAt > t.windowEnd).length;
  const routines = { done: occ.filter((t) => t.status === 'done').length - late, late, missed: occ.filter((t) => t.status === 'missed').length };
  const dueNext = w.open.filter((t) => t.deadlineDate && t.deadlineDate >= today && t.deadlineDate <= to).sort((a, b) => a.deadlineDate!.localeCompare(b.deadlineDate!));
  const projects: WeeklySummary['projects'] = [];
  for (const p of w.projects) {
    const f = projectFlags(p, w.tasks, { today, zone: w.day.tz, rollover: w.day.rollover, selfId: w.day.selfId, health: w.health })[0];
    if (!f) continue;
    const why = f.rule === 'overdue' ? `past its deadline (${dayWord(f.date!, today)})` : f.rule === 'milestone' ? `milestone ${quoted(f.title ?? '', 32)} is late`
      : f.rule === 'at_risk' ? `${f.open} of ${f.total} tasks open, due ${dayWord(f.date!, today)}` : f.rule === 'stalled' ? `quiet for ${plural(f.days ?? 0, 'day')}` : 'no next step';
    projects.push({ project: p, why });
  }
  const risks = [...deadlineRisks(w, 7), ...projectRisks(w).filter((r) => daysBetween(today, r.due) <= 14)];
  return { from, to, done, kept, routines, dueNext, projects, risks, suggestions: shown(detect(w), states, today) };
}
