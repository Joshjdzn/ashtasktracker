// Waiting On: what other people have to do or give back, and conversations to
// come back to. Derived from your tasks (nothing to keep up to date by hand):
// anything handed off, anything someone owes you, anything marked waiting.
// Follow-ups due come first; each one can be marked followed up (the next comes
// round after its cadence), received, or given a new date.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Check, Hourglass, MessageCircleReply } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { BUCKET_LABEL, bucketOf, waitingModel } from '../../../shared/tasks/commitments';
import type { Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { useOpenTask } from '../components/TaskRow';
import { Empty, PageHead, Panel } from '../components/ui';
import { dayLabel } from '../format';

export function WaitingPage() {
  const data = useData();
  const day = useDay();
  const m = useMemo(() => waitingModel(liveTasks(data), day.selfId, day.today), [data, day.selfId, day.today]);
  const total = m.due.length + m.delegated.length + m.owed.length + m.followup.length + m.things.length;
  return (
    <>
      <PageHead title="Waiting On" sub="What others have to do or give back, and conversations to come back to." />
      <div className="stack s4">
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
  const since = t.waitingSince ?? t.createdAt;
  const days = Math.max(0, Math.round((day.now.getTime() - Date.parse(since)) / 86_400_000));
  const due = t.followUpDate && t.followUpDate <= day.today;
  return (
    <li className="waiting-row">
      <button className="wr-main" onClick={() => openTask(t.id)}>
        <span className="wr-title">{t.title}</span>
        <span className="tmeta">
          {who.map((p) => <Link key={String(p!.id)} className="mchip lavender" to={`/people/${String(p!.id)}`} onClick={(e) => e.stopPropagation()}>{p!.name}</Link>)}
          {bucket && bucket !== 'together' && <span className="mchip plain">{BUCKET_LABEL[bucket]}</span>}
          <span className="mchip plain">{days === 0 ? 'Since today' : `${days} ${days === 1 ? 'day' : 'days'}`}</span>
          {t.expectedBy && <span className={`mchip ${t.expectedBy < day.today ? 'red' : ''}`}>Expected {dayLabel(t.expectedBy, day.today).toLowerCase()}</span>}
          {t.followUpDate && <span className={`mchip ${due ? 'salmon' : 'cyan'}`}><CalendarClock aria-hidden />Follow up {dayLabel(t.followUpDate, day.today).toLowerCase()}{t.followUpEveryDays ? `, then every ${t.followUpEveryDays} days` : ''}</span>}
        </span>
      </button>
      <span className="wr-actions">
        <button className="btn sm" onClick={() => act.followedUp(t, day.today)}><MessageCircleReply aria-hidden />Followed up</button>
        <button className="btn sm ghost" onClick={() => act.complete(t)} aria-label={`Received: ${t.title}`}><Check aria-hidden />Got it</button>
        {moving ? (
          <input className="input sm" type="date" aria-label="Follow up on" defaultValue={t.followUpDate ?? addDays(day.today, 2)} min={day.today} autoFocus
            onBlur={() => setMoving(false)} onChange={(e) => { if (e.target.value) { act.followedUp(t, day.today, e.target.value); setMoving(false); } }} />
        ) : <button className="btn sm ghost" onClick={() => setMoving(true)} aria-label={`New follow-up date for ${t.title}`}><CalendarClock aria-hidden /></button>}
      </span>
    </li>
  );
}
