// Today: your day in brief (what to do first and why, appointments, open time,
// suggestions), then what needs you now, what you must do, what you could do,
// what you're waiting on, and what's coming (docs/product.md §5). Each task says why it's
// here ("overdue 2 days", "deadline in 3 h", "a promise"). Adding from here
// puts it on today.

import { lazy, Suspense, useMemo, useState } from 'react';
import { addDays, weekStartOf } from '../../../shared/time/civil';
import { Link } from 'react-router-dom';
import { CalendarCheck, CalendarCheck2, ChevronDown, Crosshair, Inbox, Moon, Star, Sun } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { find } from '../store/local';
import { focusPath } from './Focus';
import type { Ref, Task } from '../../../shared/tasks/model';
import type { RoutineGroup } from '../../../shared/tasks/model';
import { Button } from '../components/ui';
import { todayModel, type LaneItem } from '../../../shared/tasks/state';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Lane, Rows } from '../components/Lists';
import { CaptureBox, useCaptureScope, type CaptureScope } from '../components/QuickAdd';
import { useBoot } from '../components/Shell';
import { Empty, PageHead } from '../components/ui';
import { clock, longDate } from '../format';
import { OccRow, SessionCard } from '../components/Occurrences';
import { CLOSED, groupOf, type Occ, occState, sessionRank, sessionsOf, useAgenda } from '../store/routines';

// today's appointments, blocks, capacity and preparation (Phase 6): loaded on its own, after the page
const TodayCalendar = lazy(() => import('../components/DayCalendar').then((m) => ({ default: m.TodayCalendar })));
// your day in brief (Phase 7): what to do first and why, suggestions; loaded on its own, after the page
const BriefingPanel = lazy(() => import('../components/Briefing').then((m) => ({ default: m.BriefingPanel })));

export function TodayPage() {
  const { me } = useBoot();
  const day = useDay();
  const data = useData();
  const m = useMemo(() => todayModel(liveTasks(data), day), [data, day]);
  const scope: CaptureScope = { defaults: { scheduledDate: day.today }, label: 'Today', icon: <Sun aria-hidden /> };
  useCaptureScope(scope);
  const calendarToday = day.now.toLocaleDateString('en-CA', { timeZone: me.currentTz });
  const stillYesterday = day.today < calendarToday;
  const reasons = (items: LaneItem[]) => new Map(items.map((i) => [i.task, i.a.reason]));
  const nothing = !m.now.length && !m.must.length && !m.could.length && !m.waiting.length;
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const navigate = useNavigate();
  const focusOn = (items: LaneItem[]) => <Button variant="sm ghost" icon={<Crosshair aria-hidden />} onClick={() => { void navigate(focusPath(items.map((i) => i.task.id))); }}>Focus</Button>;
  // the priorities you picked last night (or earlier today), done ones included so you see them through
  const priorities = data.settings.priorities?.date === day.today
    ? data.settings.priorities.refs.map((r: Ref) => find(data, data.tasks, r)).filter((t): t is Task => !!t && !t.deletedAt) : [];
  const evening = day.time >= '18:00' || day.today < calendarToday;
  const reviewed = data.settings.reviewedOn === day.today;
  // the week: its priorities (from the weekly review), and a nudge on its first and last day if it isn't reviewed yet
  const weekOf = weekStartOf(day.today, day.weekStart);
  const week = data.reviews.get(`weekly:${weekOf}`);
  const weekPriorities = (week?.progress.priorities ?? []).map((r) => find(data, data.tasks, r)).filter((t): t is Task => !!t && !t.deletedAt);
  const turnOfWeek = day.today === weekOf || addDays(day.today, 1) === addDays(weekOf, 7);

  return (
    <>
      <PageHead
        title="Today"
        tools={<><Link className="btn sm ghost" to="/review"><Moon aria-hidden />Review the day</Link>{<div className="today-date"><div>{longDate(day.today)}</div><div className="dim">{clock(day.now, me.currentTz)}{stillYesterday ? ` · still yesterday’s list until ${me.dayRollover}` : ''}</div></div>}</>}
      />
      <div className="cards4 today-cards">
        <button className={`stat-card ${m.counts.overdue ? 'salmon' : ''}`} onClick={() => scrollTo('lane-must')}><span className="n tnum">{m.counts.overdue}</span><span className="cap">Overdue</span></button>
        <button className="stat-card yellow" onClick={() => scrollTo('lane-must')}><span className="n tnum">{m.counts.must}</span><span className="cap">Must do</span></button>
        <button className="stat-card" onClick={() => scrollTo('lane-waiting')}><span className="n tnum">{m.counts.waiting}</span><span className="cap">Waiting on others</span></button>
        <button className="stat-card elev" onClick={() => scrollTo('lane-done')}><span className="n tnum">{m.counts.doneToday}</span><span className="cap">Done today</span></button>
      </div>

      <div className="stack s4">
        <div className="panel capture-panel"><CaptureBox scope={scope} compact placeholder="Add to today… e.g. “call the movers 3pm”" /></div>
        <Suspense fallback={null}><BriefingPanel /></Suspense>
        {evening && !reviewed && (m.must.length + m.could.length + m.now.length > 0) && (
          <Link to="/review" className="nudge"><Moon aria-hidden />Wrapping up? A two-minute look back, and pick tomorrow’s priorities.<span className="link">Review the day</span></Link>
        )}
        {turnOfWeek && !week?.completedAt && (
          <Link to="/review/week" className="nudge"><CalendarCheck aria-hidden />A new week. Fifteen minutes to look back and plan it.<span className="link">Weekly review</span></Link>
        )}
        {weekPriorities.some((t) => !t.completedAt) && (
          <Lane title="This week" tone="lavender" count={weekPriorities.filter((t) => !t.completedAt).length} sub="Your priorities from the weekly review." collapsible defaultOpen={false}>
            <Rows tasks={weekPriorities} day={day} />
          </Lane>
        )}
        {priorities.length > 0 && (
          <Lane title="Your priorities" tone="yellow" count={priorities.filter((t) => !t.completedAt).length} sub="The ones you picked for today."
            tools={priorities.some((t) => !t.completedAt) ? <Button variant="sm ghost" icon={<Star aria-hidden />} onClick={() => { void navigate(focusPath(priorities.filter((t) => !t.completedAt).map((t) => t.id))); }}>Focus</Button> : undefined}>
            <Rows tasks={priorities} day={day} />
          </Lane>
        )}
        {m.counts.inbox > 0 && (
          <Link to="/inbox" className="nudge"><Inbox aria-hidden />{m.counts.inbox} in your Inbox, waiting for a day or a place.<span className="link">Sort them</span></Link>
        )}
        {m.now.length > 0 && (
          <Lane title="Now" tone="salmon" count={m.now.length} sub="Starting soon, or a deadline is close." tools={focusOn(m.now)}>
            <Rows tasks={m.now.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons(m.now)} />
          </Lane>
        )}
        <Suspense fallback={null}><TodayCalendar /></Suspense>
        <TodayRoutines />
        <div id="lane-must">
          {m.must.length > 0 && (
            <Lane title="Must do" tone="yellow" count={m.must.length} tools={m.must.length > 1 ? focusOn(m.must) : undefined}>
              <Rows tasks={m.must.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons(m.must)} />
            </Lane>
          )}
        </div>
        {m.could.length > 0 && (
          <Lane title="Could do" count={m.could.length} sub={m.must.length ? 'If there’s time after the must-dos.' : undefined}>
            <Rows tasks={m.could.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons(m.could)} />
          </Lane>
        )}
        {nothing && (
          <div className="panel">
            <Empty icon={<CalendarCheck2 aria-hidden />} title={m.done.length ? 'That’s everything for today' : 'Nothing planned for today'}>
              {m.done.length ? 'Nice work. Anything else can wait for its day.' : 'Add something above, or give a task from your Inbox or Upcoming a day.'}
            </Empty>
          </div>
        )}
        <div id="lane-waiting">
          {m.waiting.length > 0 && (
            <Lane title="Waiting on others" tone="lavender" count={m.waiting.length} sub="Nudge them if it’s holding you up.">
              <Rows tasks={m.waiting.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons(m.waiting)} />
            </Lane>
          )}
        </div>
        {m.coming.length > 0 && (
          <Lane title="Coming up" tone="cyan" count={m.coming.length} sub="The next three days." collapsible>
            <Rows tasks={m.coming.map((i) => i.task)} day={day} />
          </Lane>
        )}
        <div id="lane-done">
          {m.done.length > 0 && (
            <Lane title="Done today" tone="mint" count={m.done.length} collapsible defaultOpen={false}>
              <Rows tasks={m.done} day={day} opts={{ hideDate: true }} />
            </Lane>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Your routines today, kept to one lane: a group's routines as session cards
 * (Messages · Morning, with a tick each), others as rows. What's open now and
 * what's still to come today are shown; sessions that are finished (all done,
 * or their window has closed) fold into one line. Anything still owed from
 * before today comes first.
 */
function TodayRoutines() {
  const day = useDay();
  const data = useData();
  const items = useAgenda(day.today, day.today, { owed: true });
  const [showClosed, setShowClosed] = useState(false);
  const model = useMemo(() => {
    const groups = new Map<string, { group: RoutineGroup; items: Occ[] }>();
    const solo: Occ[] = [];
    for (const o of items) {
      const g = groupOf(data, o.routine);
      if (g) { if (!groups.has(String(g.id))) groups.set(String(g.id), { group: g, items: [] }); groups.get(String(g.id))!.items.push(o); }
      else solo.push(o);
    }
    const isClosed = (o: Occ) => CLOSED.has(occState(o.task, day.now));
    const sessions = [...groups.values()].flatMap(({ group, items: list }) => sessionsOf(list).map((s) => ({ group, s, closed: s.items.every(isClosed) })));
    const openSessions = sessions.filter((x) => !x.closed).sort((a, b) => sessionRank(a.s, day.now) - sessionRank(b.s, day.now) || a.s.start.localeCompare(b.s.start));
    const closedSessions = sessions.filter((x) => x.closed);
    const openSolo = solo.filter((o) => !isClosed(o));
    const closedSolo = solo.filter(isClosed);
    const done = items.filter((o) => ['done', 'late'].includes(occState(o.task, day.now))).length;
    return { openSessions, closedSessions, openSolo, closedSolo, done, total: items.length, left: items.filter((o) => !isClosed(o)).length };
  }, [items, data, day.now]);
  if (!model.total) return null;
  const closedCount = model.closedSessions.length + model.closedSolo.length;
  return (
    <Lane title="Routines" tone="pink" count={model.left} id="lane-routines"
      sub={`${model.done} of ${model.total} done today. Tap each one when you’ve done it; anything not done in its window is kept in its history.`}
      tools={<Link className="link small" to="/routines">All routines</Link>}>
      <div className="stack s3">
        {model.openSessions.map(({ group, s }) => <SessionCard key={`${String(group.id)}|${s.key}`} group={group.name} session={s} />)}
        {model.openSolo.length > 0 && <div className="trows" role="list">{model.openSolo.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div>}
        {closedCount > 0 && (
          <div className="closed-fold">
            <button className="lane-toggle fold-btn" aria-expanded={showClosed} onClick={() => setShowClosed((v) => !v)}>
              <span>Finished today · {closedCount}</span><ChevronDown className={`chev ${showClosed ? 'up' : ''}`} aria-hidden />
            </button>
            {showClosed && (
              <div className="stack s3">
                {model.closedSessions.map(({ group, s }) => <SessionCard key={`${String(group.id)}|${s.key}`} group={group.name} session={s} compact />)}
                {model.closedSolo.length > 0 && <div className="trows" role="list">{model.closedSolo.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </Lane>
  );
}
