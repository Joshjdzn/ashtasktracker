// Upcoming: the next two weeks, day by day, then everything later. A task
// shows on its day, on its deadline's day if that's different, and on the day
// it becomes available. Each day has its own + so planning a day is one tap;
// three or more empty days in a row fold into one line.
//
// Routines never flood it: the ones that happen every day are one line at the
// top, and each day's other occurrences (the bin, rent) fold into one line
// that opens to show them (each can be done early from there).

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarRange, ChevronDown, Plus, Repeat } from 'lucide-react';
import { describe } from '../../../shared/recurrence/describe';
import type { Routine } from '../../../shared/tasks/model';
import { addDays } from '../../../shared/time/civil';
import { TERMINAL, type Task } from '../../../shared/tasks/model';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Rows } from '../components/Lists';
import { useCaptureScope, useQuickAdd } from '../components/QuickAdd';
import { Empty, PageHead } from '../components/ui';
import { dayHeading, dayLabel, shortDay } from '../format';
import { OccRow } from '../components/Occurrences';
import { type Occ, scheduleOf, useAgenda } from '../store/routines';
import { routineList } from '../store/select';

/** A routine that happens every day (or several times a day): summarised once, not on every day. */
function everyDay(r: Routine, today: string): boolean {
  const s = scheduleOf(r, today);
  return !!s && ((s.mode === 'schedule' && s.freq === 'daily' && s.interval === 1) || (s.mode === 'goal' && s.goalPeriod === 'day'));
}

const DAYS = 14;

export function UpcomingPage() {
  const data = useData();
  const day = useDay();
  const quick = useQuickAdd();
  useCaptureScope({ defaults: { scheduledDate: addDays(day.today, 1) }, label: 'Tomorrow' });
  const occ = useAgenda(addDays(day.today, 1), addDays(day.today, DAYS));
  const { daily, occByDay } = useMemo(() => {
    const daily = routineList(data).filter((r) => r.status === 'active' && everyDay(r, day.today));
    const dailyIds = new Set(daily.map((r) => String(r.id)));
    const occByDay = new Map<string, Occ[]>();
    for (const o of occ) {
      if (dailyIds.has(String(o.routine.id)) || o.task.completedAt) continue;
      const d = o.task.occurrenceKey?.startsWith('g:') ? o.task.occurrenceKey.slice(2) : o.task.scheduledDate;
      if (!d) continue;
      occByDay.set(d, [...(occByDay.get(d) ?? []), o]);
    }
    return { daily, occByDay };
  }, [occ, data, day.today]);
  const { days, later } = useMemo(() => {
    const open = liveTasks(data).filter((t) => !TERMINAL.has(t.status) && t.status !== 'someday');
    const byDay = new Map<string, Task[]>();
    const later: Task[] = [];
    const end = addDays(day.today, DAYS);
    const put = (date: string, t: Task) => { byDay.set(date, [...(byDay.get(date) ?? []).filter((x) => x !== t), t]); };
    for (const t of open) {
      const dates = [t.scheduledDate, t.deadlineDate, t.availableDate].filter((d): d is string => !!d && d > day.today);
      if (!dates.length) continue;
      const soon = dates.filter((d) => d <= end);
      if (soon.length) for (const d of new Set(soon)) put(d, t);
      else later.push(t);
    }
    const timeOf = (t: Task) => t.scheduledTime ?? t.deadlineTime ?? '99';
    for (const list of byDay.values()) list.sort((a, b) => timeOf(a).localeCompare(timeOf(b)) || (a.rank < b.rank ? -1 : 1));
    const first = (t: Task) => [t.scheduledDate, t.deadlineDate, t.availableDate].filter((d): d is string => !!d).sort()[0]!;
    later.sort((a, b) => first(a).localeCompare(first(b)));
    const days = Array.from({ length: DAYS }, (_, i) => addDays(day.today, i + 1)).map((d) => ({ date: d, tasks: byDay.get(d) ?? [], occ: occByDay.get(d) ?? [] }));
    return { days, later };
  }, [data, day.today, occByDay]);
  const total = days.reduce((n, d) => n + d.tasks.length + d.occ.length, 0) + later.length;

  return (
    <>
      <PageHead title="Upcoming" sub="The next two weeks, then later." />
      <div className="stack s4">
        {daily.length > 0 && <EveryDay routines={daily} today={day.today} />}
        {total === 0 && <div className="panel"><Empty icon={<CalendarRange aria-hidden />} title="Nothing planned yet">Give a task a day (or a deadline) and it shows here on that day.</Empty></div>}
        {foldEmpty(days).map((run) => run.length >= 3 ? (
          <div key={run[0]!.date} className="day-block empty-day empty-run">
            <div className="day-head"><h2>{shortDay(run[0]!.date)} – {shortDay(run[run.length - 1]!.date)}</h2><span className="dim small">Nothing planned</span></div>
          </div>
        ) : run.map(({ date, tasks, occ: dayOcc }) => (
          <section key={date} className={`day-block ${tasks.length || dayOcc.length ? '' : 'empty-day'}`} aria-label={dayHeading(date, day.today)}>
            <div className="day-head">
              <h2>{dayHeading(date, day.today)}</h2>
              <button className="icon-btn sm" aria-label={`Add to ${dayLabel(date, day.today)}`} onClick={() => quick.open({ defaults: { scheduledDate: date }, label: dayLabel(date, day.today) })}><Plus aria-hidden /></button>
            </div>
            {tasks.length > 0 && <div className="panel tight"><Rows tasks={tasks} day={day} opts={{ hideDate: false }} /></div>}
            {dayOcc.length > 0 && <RoutineFold items={dayOcc} />}
          </section>
        )))}
        {later.length > 0 && (
          <section className="day-block">
            <div className="day-head"><h2>Later</h2></div>
            <div className="panel tight"><Rows tasks={later} day={day} /></div>
          </section>
        )}
      </div>
    </>
  );
}

/** Days in runs: each day with tasks on its own, and empty days grouped. */
function foldEmpty<T extends { tasks: unknown[]; occ: unknown[] }>(days: T[]): T[][] {
  const out: T[][] = [];
  const empty = (d: T) => !d.tasks.length && !d.occ.length;
  for (const d of days) {
    const last = out[out.length - 1];
    if (empty(d) && last && empty(last[0]!)) last.push(d);
    else out.push([d]);
  }
  // a short run of empty days stays as separate days (each keeps its +)
  return out.flatMap((run) => (empty(run[0]!) && run.length < 3 ? run.map((d) => [d]) : [run]));
}

/** One line for a day's routines; open it to see (and do early) each one. */
function RoutineFold({ items }: { items: Occ[] }) {
  const [open, setOpen] = useState(false);
  const names = [...new Set(items.map((o) => o.task.title))];
  return (
    <div className="routine-fold">
      <button className="fold-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Repeat aria-hidden /><span className="fold-text"><b>{items.length} {items.length === 1 ? 'routine' : 'routines'}</b> · {names.slice(0, 3).join(', ')}{names.length > 3 ? ` and ${names.length - 3} more` : ''}</span>
        <ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden />
      </button>
      {open && <div className="trows" role="list">{items.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div>}
    </div>
  );
}

/** The routines that happen every day, once, rather than on all fourteen days. */
function EveryDay({ routines, today }: { routines: Routine[]; today: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="routine-fold every-day">
      <button className="fold-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Repeat aria-hidden /><span className="fold-text"><b>Every day</b> · {routines.slice(0, 4).map((r) => r.title).join(', ')}{routines.length > 4 ? ` and ${routines.length - 4} more` : ''}</span>
        <ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden />
      </button>
      {open && (
        <ul className="every-list">
          {routines.map((r) => { const s = scheduleOf(r, today); return <li key={String(r.id)}><Link to={`/routines/${String(r.id)}`}>{r.title}</Link><span className="dim small">{s ? describe(s) : ''}</span></li>; })}
        </ul>
      )}
    </div>
  );
}
