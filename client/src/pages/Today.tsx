// Today: what needs you now, what you must do, what you could do, what you're
// waiting on, and what's coming (docs/product.md §5). Each task says why it's
// here ("overdue 2 days", "deadline in 3 h", "a promise"). Adding from here
// puts it on today.

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck2, Inbox, Sun } from 'lucide-react';
import { todayModel, type LaneItem } from '../../../shared/tasks/state';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Lane, Rows } from '../components/Lists';
import { CaptureBox, useCaptureScope, type CaptureScope } from '../components/QuickAdd';
import { useBoot } from '../components/Shell';
import { Empty, PageHead } from '../components/ui';
import { clock, longDate } from '../format';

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

  return (
    <>
      <PageHead
        title="Today"
        tools={<div className="today-date"><div>{longDate(day.today)}</div><div className="dim">{clock(day.now, me.currentTz)}{stillYesterday ? ` · still yesterday’s list until ${me.dayRollover}` : ''}</div></div>}
      />
      <div className="cards4 today-cards">
        <button className={`stat-card ${m.counts.overdue ? 'salmon' : ''}`} onClick={() => scrollTo('lane-must')}><span className="n tnum">{m.counts.overdue}</span><span className="cap">Overdue</span></button>
        <button className="stat-card yellow" onClick={() => scrollTo('lane-must')}><span className="n tnum">{m.counts.must}</span><span className="cap">Must do</span></button>
        <button className="stat-card" onClick={() => scrollTo('lane-waiting')}><span className="n tnum">{m.counts.waiting}</span><span className="cap">Waiting on others</span></button>
        <button className="stat-card elev" onClick={() => scrollTo('lane-done')}><span className="n tnum">{m.counts.doneToday}</span><span className="cap">Done today</span></button>
      </div>

      <div className="stack s4">
        <div className="panel capture-panel"><CaptureBox scope={scope} compact placeholder="Add to today… e.g. “call the movers 3pm”" /></div>
        {m.counts.inbox > 0 && (
          <Link to="/inbox" className="nudge"><Inbox aria-hidden />{m.counts.inbox} in your Inbox, waiting for a day or a place.<span className="link">Sort them</span></Link>
        )}
        {m.now.length > 0 && (
          <Lane title="Now" tone="salmon" count={m.now.length} sub="Starting soon, or a deadline is close.">
            <Rows tasks={m.now.map((i) => i.task)} day={day} opts={{ hideDate: true }} reasons={reasons(m.now)} />
          </Lane>
        )}
        <div id="lane-must">
          {m.must.length > 0 && (
            <Lane title="Must do" tone="yellow" count={m.must.length}>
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
