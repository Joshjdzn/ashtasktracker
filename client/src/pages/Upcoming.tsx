// Upcoming: the next two weeks, day by day, then everything later. A task
// shows on its day, on its deadline's day if that's different, and on the day
// it becomes available. Each day has its own + so planning a day is one tap;
// three or more empty days in a row fold into one line.

import { useMemo } from 'react';
import { CalendarRange, Plus } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { TERMINAL, type Task } from '../../../shared/tasks/model';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Rows } from '../components/Lists';
import { useCaptureScope, useQuickAdd } from '../components/QuickAdd';
import { Empty, PageHead } from '../components/ui';
import { dayHeading, dayLabel } from '../format';

const DAYS = 14;

export function UpcomingPage() {
  const data = useData();
  const day = useDay();
  const quick = useQuickAdd();
  useCaptureScope({ defaults: { scheduledDate: addDays(day.today, 1) }, label: 'Tomorrow' });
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
    const days = Array.from({ length: DAYS }, (_, i) => addDays(day.today, i + 1)).map((d) => ({ date: d, tasks: byDay.get(d) ?? [] }));
    return { days, later };
  }, [data, day.today]);
  const total = days.reduce((n, d) => n + d.tasks.length, 0) + later.length;

  return (
    <>
      <PageHead title="Upcoming" sub="The next two weeks, then later." />
      <div className="stack s4">
        {total === 0 && <div className="panel"><Empty icon={<CalendarRange aria-hidden />} title="Nothing planned yet">Give a task a day (or a deadline) and it shows here on that day.</Empty></div>}
        {foldEmpty(days).map((run) => run.length >= 3 ? (
          <div key={run[0]!.date} className="day-block empty-day empty-run">
            <div className="day-head"><h2>{dayHeading(run[0]!.date, day.today)} – {dayHeading(run[run.length - 1]!.date, day.today)}</h2><span className="dim small">Nothing planned</span></div>
          </div>
        ) : run.map(({ date, tasks }) => (
          <section key={date} className={`day-block ${tasks.length ? '' : 'empty-day'}`} aria-label={dayHeading(date, day.today)}>
            <div className="day-head">
              <h2>{dayHeading(date, day.today)}</h2>
              <button className="icon-btn sm" aria-label={`Add to ${dayLabel(date, day.today)}`} onClick={() => quick.open({ defaults: { scheduledDate: date }, label: dayLabel(date, day.today) })}><Plus aria-hidden /></button>
            </div>
            {tasks.length > 0 && <div className="panel tight"><Rows tasks={tasks} day={day} opts={{ hideDate: false }} /></div>}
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
function foldEmpty<T extends { tasks: unknown[] }>(days: T[]): T[][] {
  const out: T[][] = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (!d.tasks.length && last && !last[0]!.tasks.length) last.push(d);
    else out.push([d]);
  }
  // a short run of empty days stays as separate days (each keeps its +)
  return out.flatMap((run) => (!run[0]!.tasks.length && run.length < 3 ? run.map((d) => [d]) : [run]));
}
