// Waiting On: what other people have to do or give back, and conversations to
// come back to. Derived from your tasks (nothing to keep up to date by hand):
// anything handed off, anything someone owes you, anything marked waiting.
// Follow-ups due come first. Anything past its expected date, or waiting
// unusually long, is pointed out. Each can be nudged (you record that you
// followed up, with a note if you like, and when to next: nothing is sent),
// received, or given a new follow-up date.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Check, Hourglass, TriangleAlert } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { BUCKET_LABEL, LONG_WAIT_DAYS, bucketOf, waitSignals, waitingModel } from '../../../shared/tasks/commitments';
import type { Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { useOpenTask } from '../components/TaskRow';
import { NudgeButton } from '../components/Nudge';
import { Empty, PageHead, Panel } from '../components/ui';
import { dayInline } from '../format';

export function WaitingPage() {
  const data = useData();
  const day = useDay();
  const m = useMemo(() => waitingModel(liveTasks(data), day.selfId, day.today), [data, day.selfId, day.today]);
  const total = m.due.length + m.delegated.length + m.owed.length + m.followup.length + m.things.length;
  const all = [...m.due, ...m.delegated, ...m.owed, ...m.followup, ...m.things];
  const late = all.filter((t) => waitSignals(t, day.today, day.tz, day.rollover).overdue).length;
  const long = all.filter((t) => { const s = waitSignals(t, day.today, day.tz, day.rollover); return s.long && !s.overdue; }).length;
  return (
    <>
      <PageHead title="Waiting On" sub="What others have to do or give back, and conversations to come back to." />
      <div className="stack s4">
        {(late > 0 || long > 0) && (
          <p className="wait-summary"><TriangleAlert aria-hidden />
            {[late ? `${late} past the date ${late === 1 ? 'it was' : 'they were'} expected` : '', long ? `${long} waiting more than ${LONG_WAIT_DAYS} days` : ''].filter(Boolean).join(' · ')}. Marked below.</p>
        )}
        {total === 0 && <div className="panel"><Empty icon={<Hourglass aria-hidden />} title="Nobody owes you anything">Hand a task off (“ask @Sam to book the van”), note what’s owed (“@Sam owes me $20”), or set a follow-up date, and it shows here.</Empty></div>}
        {m.due.length > 0 && <Section title="Follow up today" tone="salmon" tasks={m.due} />}
        {m.delegated.length > 0 && <Section title="You handed off" tasks={m.delegated} />}
        {m.owed.length > 0 && <Section title="Owed to you" tasks={m.owed} />}
        {m.followup.length > 0 && <Section title="Conversations to follow up" tasks={m.followup} />}
        {m.things.length > 0 && <Section title="Waiting for something" tasks={m.things} />}
      </div>
    </>
  );
}

function Section({ title, tasks, tone }: { title: string; tasks: Task[]; tone?: string }) {
  return (
    <Panel title={title} className={`tight-panel ${tone ? `tone-${tone}` : ''}`}>
      <ul className="waiting-list">{tasks.map((t) => <WaitingRow key={String(t.id)} t={t} />)}</ul>
    </Panel>
  );
}

function WaitingRow({ t }: { t: Task }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const [moving, setMoving] = useState(false);
  const others = t.people.filter((p) => !sameRef(data, p.personId, day.selfId));
  const who = others.map((p) => find(data, data.people, p.personId)).filter((p) => !!p);
  const bucket = bucketOf(t, null, day.selfId);
  const sig = waitSignals(t, day.today, day.tz, day.rollover);
  const days = sig.days;
  const due = sig.followUp;
  return (
    <li className="waiting-row">
      <div className="wr-main">
        <button className="wr-open" onClick={() => openTask(t.id)}><span className="wr-title">{t.title}</span></button>
        <span className="tmeta">
          {who.map((p) => <Link key={String(p!.id)} className="mchip lavender" to={`/people/${String(p!.id)}`}>{p!.name}</Link>)}
          {bucket && bucket !== 'together' && <span className="mchip plain">{BUCKET_LABEL[bucket]}</span>}
          <span className={`mchip ${sig.long ? 'salmon' : 'plain'}`}>{days === 0 ? 'Since today' : `Waiting ${days} ${days === 1 ? 'day' : 'days'}`}</span>
          {t.expectedBy && <span className={`mchip ${t.expectedBy < day.today ? 'red' : ''}`}>{t.expectedBy < day.today ? 'Was expected' : 'Expected'} {dayInline(t.expectedBy, day.today)}</span>}
          {t.followUpDate && <span className={`mchip ${due ? 'salmon' : 'cyan'}`}><CalendarClock aria-hidden />Follow up {dayInline(t.followUpDate, day.today)}{t.followUpEveryDays ? `, then every ${t.followUpEveryDays} days` : ''}</span>}
        </span>
      </div>
      <span className="wr-actions">
        <NudgeButton t={t} />
        <button className="btn sm ghost" onClick={() => act.complete(t)} aria-label={`Got it: ${t.title}`}><Check aria-hidden />Got it</button>
        {moving ? (
          <input className="input sm" type="date" aria-label="Follow up on" defaultValue={t.followUpDate ?? addDays(day.today, 2)} min={day.today} autoFocus
            onBlur={() => setMoving(false)} onChange={(e) => { if (e.target.value) { act.followedUp(t, day.today, e.target.value); setMoving(false); } }} />
        ) : <button className="btn sm ghost" onClick={() => setMoving(true)} aria-label={`New follow-up date for ${t.title}`}><CalendarClock aria-hidden /></button>}
      </span>
    </li>
  );
}
