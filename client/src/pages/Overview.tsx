// Overview: everything across your life on one screen, without visiting each
// section. Where Today is the day's working list, Overview is the command
// centre: what needs you, what's due, how today's routines and messages are
// going, projects, what's coming, what others owe you, deadlines, this week's
// goals and what you've got done. Each widget is a summary with a way in;
// arrange them, hide the ones you don't use, and bring them back any time.
// The layout follows you to your other devices.

import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowDown, ArrowUp, CalendarClock, CalendarDays, Check, EyeOff, Flag, Hourglass, LayoutDashboard, Lightbulb, ListOrdered, MessagesSquare, Plus, Repeat, RotateCcw, Sparkles, Target, Zap,
} from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { waitingModel } from '../../../shared/tasks/commitments';
import { derive, todayModel } from '../../../shared/tasks/state';
import { CHANNEL_LABEL, DEFAULT_OVERVIEW, OVERVIEW_WIDGETS, TERMINAL, type Channel, type Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { canon } from '../store/local';
import { useData, useDay } from '../store/react';
import { civilOf } from '../../../shared/time/zone';
import { WeekLoadWidget } from '../components/DayCalendar';
import { CLOSED, groupOf, occState, sessionsOf, useAgenda } from '../store/routines';
import { activeProjects, areaList, liveTasks, tasksByProject } from '../store/select';
import { areaReviewDue, progressOf, projectFlags } from '../../../shared/tasks/projects';
import { FLAG_SHORT } from './Projects';
import { CaptureBox, type CaptureScope } from '../components/QuickAdd';
import { Rows } from '../components/Lists';
import { OccRow, progressText } from '../components/Occurrences';
import { Button, PageHead } from '../components/ui';
import { dayInline, dayLabel, dayOfInstant, minutesLabel, whenLabel } from '../format';
import { focusPath } from './Focus';
import { useSuggestions, useWorld } from '../intel/use';
import { recommend } from '../../../shared/intel/focus';
import { deadlineRisks, projectRisks } from '../../../shared/intel/schedule';
import { NextUp, SuggestionList } from '../components/Intel';

type WidgetId = (typeof OVERVIEW_WIDGETS)[number];
const TITLES: Record<WidgetId, string> = {
  capture: 'Quick capture', next: 'What’s next, and why', suggestions: 'Suggestions', attention: 'Needs you now', due: 'Due today and overdue', routines: 'Today’s routines', comms: 'Communications',
  waiting: 'Waiting on others', upcoming: 'Coming up', calendar: 'This week’s time', deadlines: 'Important deadlines', projects: 'Active projects', goals: 'This week’s goals', wins: 'Recently done',
};
const WIDE: ReadonlySet<WidgetId> = new Set(['capture']);

export function OverviewPage() {
  const data = useData();
  const act = useActions();
  const [arranging, setArranging] = useState(false);
  const prefs = data.settings.overview ?? DEFAULT_OVERVIEW;
  // widgets added since you arranged yours appear at the end
  const order = [...prefs.order.filter((w): w is WidgetId => (OVERVIEW_WIDGETS as readonly string[]).includes(w)), ...OVERVIEW_WIDGETS.filter((w) => !prefs.order.includes(w))];
  const shown = order.filter((w) => !prefs.hidden.includes(w));
  const hidden = order.filter((w) => prefs.hidden.includes(w));
  const save = (o: WidgetId[], h: WidgetId[], label: string) => act.setOverview({ order: o, hidden: h }, label);
  const move = (w: WidgetId, dir: -1 | 1) => {
    const visible = [...shown];
    const i = visible.indexOf(w), j = i + dir;
    if (j < 0 || j >= visible.length) return;
    [visible[i], visible[j]] = [visible[j]!, visible[i]!];
    save([...visible, ...hidden], prefs.hidden, `Moved ${TITLES[w]} ${dir < 0 ? 'up' : 'down'}`);
  };

  return (
    <>
      <PageHead title="Overview" sub="Everything at a glance. Today is for doing; this is for seeing."
        tools={<>
          {arranging && <Button variant="ghost" icon={<RotateCcw aria-hidden />} onClick={() => act.setOverview(null, 'Overview back to the original layout')}>Original layout</Button>}
          <Button variant={arranging ? 'primary' : ''} icon={<LayoutDashboard aria-hidden />} onClick={() => setArranging((v) => !v)} aria-pressed={arranging}>{arranging ? 'Done arranging' : 'Arrange'}</Button>
        </>} />
      <div className="overview-grid">
        {shown.map((w, i) => (
          <section key={w} className={`panel widget ${WIDE.has(w) ? 'wide' : ''} ${arranging ? 'arranging' : ''}`} aria-label={TITLES[w]}>
            {arranging && (
              <div className="widget-tools">
                <button className="icon-btn sm" onClick={() => move(w, -1)} disabled={i === 0} aria-label={`Move ${TITLES[w]} up`}><ArrowUp aria-hidden /></button>
                <button className="icon-btn sm" onClick={() => move(w, 1)} disabled={i === shown.length - 1} aria-label={`Move ${TITLES[w]} down`}><ArrowDown aria-hidden /></button>
                <button className="icon-btn sm" onClick={() => save(order, [...prefs.hidden, w], `Hid ${TITLES[w]}`)} aria-label={`Hide ${TITLES[w]}`}><EyeOff aria-hidden /></button>
              </div>
            )}
            <Widget id={w} />
          </section>
        ))}
      </div>
      {hidden.length > 0 && (
        <div className="hidden-widgets">
          <span className="dim small">Hidden:</span>
          {hidden.map((w) => <button key={w} className="pchip" onClick={() => save(order, prefs.hidden.filter((x) => x !== w), `${TITLES[w]} is back`)}><Plus aria-hidden />{TITLES[w]}</button>)}
        </div>
      )}
    </>
  );
}

function Head({ icon, title, count, to, link }: { icon: ReactNode; title: string; count?: number | string; to?: string; link?: string }) {
  return (
    <div className="widget-head">
      <span className="widget-ic" aria-hidden>{icon}</span>
      <h2>{title}</h2>
      {count !== undefined && <span className="lane-count tnum">{count}</span>}
      {to && <Link className="link small widget-link" to={to}>{link ?? 'Open'}</Link>}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) { return <p className="widget-quiet">{children}</p>; }

function Widget({ id }: { id: WidgetId }) {
  switch (id) {
    case 'capture': return <CaptureWidget />;
    case 'next': return <NextWidget />;
    case 'suggestions': return <SuggestionsWidget />;
    case 'attention': return <AttentionWidget />;
    case 'due': return <DueWidget />;
    case 'routines': return <RoutinesWidget />;
    case 'comms': return <CommsWidget />;
    case 'waiting': return <WaitingWidget />;
    case 'upcoming': return <UpcomingWidget />;
    case 'calendar': return <><Head icon={<CalendarDays />} title={TITLES.calendar} to="/calendar" link="Calendar" /><WeekLoadWidget /></>;
    case 'deadlines': return <DeadlinesWidget />;
    case 'projects': return <ProjectsWidget />;
    case 'goals': return <GoalsWidget />;
    case 'wins': return <WinsWidget />;
  }
}

function CaptureWidget() {
  const scope: CaptureScope = { defaults: {}, label: 'Inbox' };
  return <><Head icon={<Plus />} title={TITLES.capture} /><CaptureBox scope={scope} compact placeholder="Capture anything… e.g. “call the vet tomorrow 9am”" /></>;
}

/** What deserves attention next (shared/intel/focus.ts), with why; and deadlines or projects your time won't cover. */
function NextWidget() {
  const w = useWorld();
  const items = useMemo(() => recommend(w), [w]);
  const risks = useMemo(() => [...deadlineRisks(w, 7).map((r) => ({ key: r.due, why: r.why })), ...projectRisks(w).map((r) => ({ key: `p${String(r.project.id)}`, why: r.why }))].slice(0, 3), [w]);
  return (
    <>
      <Head icon={<ListOrdered />} title={TITLES.next} count={items.length} to="/" link="Today" />
      {items.length === 0 ? <Quiet>Nothing is due or planned for today.</Quiet> : <NextUp items={items.slice(0, 4)} more={Math.max(0, items.length - 4)} hideDate />}
      {risks.map((r) => <p key={r.key} className="widget-note"><AlertTriangle aria-hidden className="inline-icon" /> {r.why}</p>)}
    </>
  );
}

function SuggestionsWidget() {
  const { shown } = useSuggestions();
  return (
    <>
      <Head icon={<Lightbulb />} title={TITLES.suggestions} count={shown.length} to="/suggestions" link="All" />
      {shown.length === 0 ? <Quiet>Nothing to suggest right now.</Quiet> : <SuggestionList list={shown.slice(0, 3)} compact />}
    </>
  );
}

function AttentionWidget() {
  const data = useData();
  const day = useDay();
  const m = useMemo(() => todayModel(liveTasks(data), day), [data, day]);
  const occ = useAgenda(day.today, day.today, { owed: true }).filter((o) => o.routine.necessity === 'must' && ['now', 'overdue'].includes(occState(o.task, day.now)));
  const reasons = new Map(m.now.map((i) => [i.task, i.a.reason]));
  const total = m.now.length + occ.length;
  return (
    <>
      <Head icon={<Zap />} title={TITLES.attention} count={total} to="/" link="Today" />
      {total === 0 ? <Quiet>Nothing urgent right now.</Quiet> : (
        <>
          {m.now.length > 0 && <Rows tasks={m.now.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons} />}
          {occ.length > 0 && <div className="trows" role="list">{occ.slice(0, 4).map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div>}
          {m.now.length > 1 && <Link className="btn sm widget-cta" to={focusPath(m.now.map((i) => i.task.id))}><Zap aria-hidden />Focus on these</Link>}
        </>
      )}
    </>
  );
}

function DueWidget() {
  const data = useData();
  const day = useDay();
  const list = useMemo(() => liveTasks(data).filter((t) => !TERMINAL.has(t.status)).map((t) => ({ t, d: derive(t, day) })).filter((x) => x.d.overdue || x.d.dueToday)
    .sort((a, b) => Number(b.d.overdue) - Number(a.d.overdue) || (a.t.deadlineDate ?? '').localeCompare(b.t.deadlineDate ?? '')), [data, day]);
  const overdue = list.filter((x) => x.d.overdue).length;
  return (
    <>
      <Head icon={<Flag />} title={TITLES.due} count={list.length} to="/tasks?q=due%3Atoday" link="All" />
      {list.length === 0 ? <Quiet>Nothing due today, and nothing overdue.</Quiet> : (
        <>
          {overdue > 0 && <p className="widget-note">{overdue} overdue</p>}
          <Rows tasks={list.slice(0, 6).map((x) => x.t)} day={day} />
          {list.length > 6 && <p className="dim small">and {list.length - 6} more</p>}
        </>
      )}
    </>
  );
}

function RoutinesWidget() {
  const data = useData();
  const day = useDay();
  const items = useAgenda(day.today, day.today);
  const done = items.filter((o) => ['done', 'late'].includes(occState(o.task, day.now))).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  const groups = new Map<string, { name: string; list: typeof items }>();
  const solo: typeof items = [];
  for (const o of items) { const g = groupOf(data, o.routine); if (g) { const k = String(g.id); if (!groups.has(k)) groups.set(k, { name: g.name, list: [] }); groups.get(k)!.list.push(o); } else solo.push(o); }
  const openSolo = solo.filter((o) => !CLOSED.has(occState(o.task, day.now)));
  return (
    <>
      <Head icon={<Repeat />} title={TITLES.routines} count={items.length ? `${done}/${items.length}` : undefined} to="/routines" link="Routines" />
      {items.length === 0 ? <Quiet>No routines today.</Quiet> : (
        <>
          <div className="meter-line" role="img" aria-label={`${done} of ${items.length} done`}><i style={{ width: `${pct}%` }} /></div>
          <ul className="mini-list">
            {[...groups.values()].flatMap((g) => sessionsOf(g.list).map((s) => {
              const n = s.items.filter((o) => ['done', 'late'].includes(occState(o.task, day.now))).length;
              const closed = s.items.every((o) => CLOSED.has(occState(o.task, day.now)));
              return <li key={`${g.name}|${s.key}`}><span>{g.name} · {s.label}</span><span className={`tnum ${closed && n < s.items.length ? 'dim' : ''}`}>{n} of {s.items.length}</span></li>;
            }))}
            {openSolo.slice(0, 4).map((o) => <li key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`}><span>{o.task.title}</span><span className="dim">{progressText(o.task) || 'to do'}</span></li>)}
          </ul>
        </>
      )}
    </>
  );
}

function CommsWidget() {
  const data = useData();
  const day = useDay();
  const items = useAgenda(day.today, day.today).filter((o) => o.routine.preset === 'communication' || o.routine.channel);
  const done = items.filter((o) => ['done', 'late'].includes(occState(o.task, day.now))).length;
  const owed = new Map<Channel, number>();
  for (const t of liveTasks(data)) if (t.channel && !TERMINAL.has(t.status) && t.status !== 'someday') owed.set(t.channel, (owed.get(t.channel) ?? 0) + 1);
  const total = [...owed.values()].reduce((a, b) => a + b, 0);
  return (
    <>
      <Head icon={<MessagesSquare />} title={TITLES.comms} to="/communications" link="Communications" />
      <div className="kpis">
        <div><b className="tnum">{items.length ? `${done}/${items.length}` : '—'}</b><span>check-ins today</span></div>
        <div><b className="tnum">{total}</b><span>{total === 1 ? 'reply owed' : 'replies owed'}</span></div>
      </div>
      {total > 0 && <ul className="mini-list">{[...owed.entries()].sort((a, b) => b[1] - a[1]).map(([ch, n]) => <li key={ch}><span>{CHANNEL_LABEL[ch]}</span><span className="tnum">{n}</span></li>)}</ul>}
    </>
  );
}

function WaitingWidget() {
  const data = useData();
  const day = useDay();
  const m = useMemo(() => waitingModel(liveTasks(data), day.selfId, day.today), [data, day.selfId, day.today]);
  const list = [...m.due, ...m.delegated, ...m.owed, ...m.followup, ...m.things];
  const followUps = m.due.length;
  return (
    <>
      <Head icon={<Hourglass />} title={TITLES.waiting} count={list.length} to="/waiting" link="Waiting On" />
      {list.length === 0 ? <Quiet>Nobody owes you anything right now.</Quiet> : (
        <>
          {followUps > 0 && <p className="widget-note">{followUps} to follow up today</p>}
          <Rows tasks={list.slice(0, 5)} day={day} />
        </>
      )}
    </>
  );
}

function UpcomingWidget() {
  const data = useData();
  const day = useDay();
  const end = addDays(day.today, 7);
  const items = useMemo(() => {
    const out: { date: string; time: string | null; label: string; t: { id: Task['id'] | string; title: string } }[] = [];
    // your appointments (made here, or Google events you tied a task to or marked)
    const shown = new Set([...data.calendars.values()].filter((c) => !c.deletedAt && c.shown).map((c) => String(c.id)));
    for (const e of data.events.values()) {
      if (!e.isAppointment || e.deletedAt || e.status === 'cancelled' || !shown.has(String(e.calendarId))) continue;
      const at = e.allDay ? { date: e.startDate!, time: null } : civilOf(new Date(e.startAt!), day.tz);
      if (at.date > day.today && at.date <= end) out.push({ date: at.date, time: at.time, label: 'Appointment', t: { id: `ev:${String(e.id)}`, title: e.title } });
    }
    for (const t of liveTasks(data)) {
      if (TERMINAL.has(t.status)) continue;
      if (t.scheduledDate && t.scheduledTime && t.scheduledDate > day.today && t.scheduledDate <= end) out.push({ date: t.scheduledDate, time: t.scheduledTime, label: 'At a time', t });
      const promise = t.people.find((p) => p.role === 'promised_to' || p.role === 'requester');
      if (promise && t.deadlineDate && t.deadlineDate > day.today && t.deadlineDate <= end) out.push({ date: t.deadlineDate, time: t.deadlineTime, label: promise.role === 'promised_to' ? 'Promised' : 'Asked of you', t });
      if (t.followUpDate && t.followUpDate > day.today && t.followUpDate <= end) out.push({ date: t.followUpDate, time: null, label: 'Follow up', t });
      if (t.expectedBy && t.expectedBy > day.today && t.expectedBy <= end) out.push({ date: t.expectedBy, time: null, label: 'Expected', t });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99')).slice(0, 8);
  }, [data, day.today, day.tz, end]);
  return (
    <>
      <Head icon={<CalendarClock />} title={TITLES.upcoming} to="/upcoming" link="Upcoming" />
      {items.length === 0 ? <Quiet>No appointments or commitments in the next week.</Quiet> : (
        <ul className="mini-list dated">
          {items.map((x, i) => <li key={`${String(x.t.id)}${i}`}><span className="when">{whenLabel(x.date, x.time, day.today)}</span><span className="what">{x.t.title}</span><span className="mchip plain">{x.label}</span></li>)}
        </ul>
      )}
    </>
  );
}

function DeadlinesWidget() {
  const data = useData();
  const day = useDay();
  const list = useMemo(() => liveTasks(data).filter((t) => !TERMINAL.has(t.status) && t.deadlineDate && t.deadlineDate > day.today && t.deadlineDate <= addDays(day.today, 14)
    && (t.priority === 'urgent' || t.priority === 'high' || t.necessity === 'must' || t.people.some((p) => p.role === 'promised_to' || p.role === 'requester') || t.projectId != null))
    .sort((a, b) => a.deadlineDate!.localeCompare(b.deadlineDate!)), [data, day.today]);
  return (
    <>
      <Head icon={<Flag />} title={TITLES.deadlines} count={list.length} to="/upcoming" link="Upcoming" />
      {list.length === 0 ? <Quiet>No important deadlines in the next two weeks.</Quiet> : <Rows tasks={list.slice(0, 6)} day={day} />}
    </>
  );
}

function ProjectsWidget() {
  const data = useData();
  const day = useDay();
  const byProject = tasksByProject(data);
  const all = useMemo(() => [...byProject.values()].flat(), [byProject]);
  const list = activeProjects(data).filter((p) => p.status === 'active').slice(0, 6);
  const reviews = areaList(data).filter((a) => areaReviewDue(a, day.today, day.tz, day.rollover).due);
  return (
    <>
      <Head icon={<Target />} title={TITLES.projects} count={list.length} to="/projects" link="Projects" />
      {list.length === 0 ? <Quiet>No active projects.</Quiet> : (
        <ul className="proj-list">
          {list.map((p) => {
            const pr = progressOf(byProject.get(String(canon(data, p.id))) ?? []);
            const flags = projectFlags(p, all, { today: day.today, zone: day.tz, rollover: day.rollover, selfId: day.selfId, health: data.settings.projectHealth });
            return (
              <li key={String(p.id)}>
                <Link to={`/projects/${String(p.id)}`} className="proj-line">
                  <span className="proj-name">{p.name}</span>
                  <span className="tnum dim small">{pr.done}/{pr.total}{pr.milestones.total ? ` · ◆ ${pr.milestones.done}/${pr.milestones.total}` : ''}</span>
                  {flags.slice(0, 1).map((f) => <span key={f.rule} className="mchip salmon">{FLAG_SHORT[f.rule]}</span>)}
                  {p.deadlineDate && !flags.length && <span className="dim small">Due {dayInline(p.deadlineDate, day.today)}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {reviews.length > 0 && <p className="widget-note">Review due: {reviews.map((a, i) => <span key={String(a.id)}>{i ? ', ' : ''}<Link className="link" to={`/areas/${String(a.id)}`}>{a.name}</Link></span>)}</p>}
    </>
  );
}

function GoalsWidget() {
  const day = useDay();
  const goals = useAgenda(day.today, day.today).filter((o) => o.task.occurrenceKey?.startsWith('g:'));
  const act = useActions();
  return (
    <>
      <Head icon={<Target />} title={TITLES.goals} count={goals.length || undefined} to="/routines" link="Routines" />
      {goals.length === 0 ? <Quiet>No goals this week. A goal is a routine like “4 gym sessions a week”.</Quiet> : (
        <ul className="goal-list">
          {goals.map((o) => {
            const t = o.task;
            const pct = t.target ? Math.min(100, Math.round((t.progress / t.target) * 100)) : 0;
            return (
              <li key={`${String(o.routine.id)}|${t.occurrenceKey!}`}>
                <div className="goal-line"><b>{t.title}</b><span className="tnum">{progressText(t)}</span>
                  {!t.completedAt && <button className="icon-btn sm" aria-label={`Add one to ${t.title}`} onClick={() => act.occurrence.progress(t, t.measure === 'duration' ? 15 : 1)}><Plus aria-hidden /></button>}
                </div>
                <span className="meter-line"><i style={{ width: `${pct}%` }} /></span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function WinsWidget() {
  const data = useData();
  const day = useDay();
  const since = day.now.getTime() - 7 * 86_400_000;
  const done = useMemo(() => liveTasks(data).filter((t) => t.status === 'done' && t.completedAt && Date.parse(t.completedAt) >= since)
    .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!)), [data, since]);
  const routinesDone = [...data.tasks.values()].filter((t) => t.kind === 'occurrence' && t.status === 'done' && t.completedAt && Date.parse(t.completedAt) >= since).length;
  const minutes = done.reduce((n, t) => n + t.trackedMin, 0);
  return (
    <>
      <Head icon={<Sparkles />} title={TITLES.wins} to="/archive" link="Archive" />
      <div className="kpis">
        <div><b className="tnum">{done.length}</b><span>tasks this week</span></div>
        <div><b className="tnum">{routinesDone}</b><span>routines</span></div>
        {minutes > 0 && <div><b className="tnum">{minutesLabel(minutes)}</b><span>recorded</span></div>}
      </div>
      {done.length > 0 ? <ul className="mini-list">{done.slice(0, 5).map((t) => <li key={String(t.id)}><span><Check aria-hidden className="ic-sm ok" />{t.title}</span><span className="dim">{dayLabel(dayOfInstant(t.completedAt!, day), day.today)}</span></li>)}</ul>
        : <Quiet>What you finish shows up here.</Quiet>}
    </>
  );
}

