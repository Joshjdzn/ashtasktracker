// Communications: your check-in sessions for today (each platform ticked on
// its own, morning and evening apart), the replies and promises you owe by
// channel, and how the last week of check-ins went. A check-in and a reply are
// different things: ticking WhatsApp never completes a WhatsApp reply.

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { MessagesSquare, Plus } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { CHANNEL_LABEL, TERMINAL, type Channel, type Routine, type Task } from '../../../shared/tasks/model';
import { useData, useDay } from '../store/react';
import { CLOSED, groupOf, type Occ, occState, sessionRank, sessionsOf, useAgenda } from '../store/routines';
import { liveTasks, routineList, rowsByRoutine } from '../store/select';
import { ChannelIcon, OccRow, SessionCard } from '../components/Occurrences';
import { Rows } from '../components/Lists';
import { Empty, PageHead, Panel } from '../components/ui';
import { shortDay } from '../format';

const isComms = (r: Routine) => r.preset === 'communication' || r.channel !== null;

export function CommunicationsPage() {
  const data = useData();
  const day = useDay();
  const today = useAgenda(day.today, day.today, { owed: true });
  const comms = routineList(data).filter((r) => isComms(r) && r.status === 'active');
  const commIds = new Set(comms.map((r) => String(r.id)));
  const items = today.filter((o) => commIds.has(String(o.routine.id)));

  const { sessions, solo } = useMemo(() => {
    const byGroup = new Map<string, { name: string; items: Occ[] }>();
    const solo: Occ[] = [];
    for (const o of items) {
      const g = groupOf(data, o.routine);
      if (!g) { solo.push(o); continue; }
      if (!byGroup.has(String(g.id))) byGroup.set(String(g.id), { name: g.name, items: [] });
      byGroup.get(String(g.id))!.items.push(o);
    }
    const sessions = [...byGroup.values()].flatMap((g) => sessionsOf(g.items).map((s) => ({ name: g.name, s })));
    const closed = (s: (typeof sessions)[number]) => Number(s.s.items.every((o) => CLOSED.has(occState(o.task, day.now))));
    sessions.sort((a, b) => closed(a) - closed(b) || sessionRank(a.s, day.now) - sessionRank(b.s, day.now) || a.s.start.localeCompare(b.s.start));
    return { sessions, solo };
  }, [items, data, day.now]);

  const owed = useMemo(() => {
    const m = new Map<Channel, Task[]>();
    for (const t of liveTasks(data)) {
      if (!t.channel || TERMINAL.has(t.status) || t.status === 'someday') continue;
      m.set(t.channel, [...(m.get(t.channel) ?? []), t]);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [data]);

  const week = Array.from({ length: 7 }, (_, i) => addDays(day.today, i - 6));

  return (
    <>
      <PageHead title="Communications" sub="Your check-ins, and the replies you owe." tools={<Link className="btn" to="/routines/new?preset=communication"><Plus aria-hidden />Check-in routine</Link>} />
      <div className="comms-grid">
        <div className="stack s4">
          <Panel title="Today’s check-ins" sub="Each platform is its own tick. A session that isn’t done in its window is recorded and drops off.">
            {sessions.length + solo.length === 0 ? (
              <Empty icon={<MessagesSquare aria-hidden />} title={comms.length ? 'No check-ins today' : 'No check-in routines yet'}>
                {comms.length ? 'Nothing is scheduled for today.' : 'Make one for your messages: Texts, WhatsApp and iMessage at 10 AM and 10 PM, for example.'}
              </Empty>
            ) : (
              <div className="stack s3">
                {sessions.map(({ name, s }) => <SessionCard key={`${name}|${s.key}`} group={name} session={s} />)}
                {solo.length > 0 && <div className="trows" role="list">{solo.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div>}
              </div>
            )}
          </Panel>
          {comms.length > 0 && (
            <Panel title="The last seven days" sub="Filled: done. Faint: not done in its window. Ringed: skipped.">
              <div className="week-grid" role="table" aria-label="Check-ins over the last seven days">
                <div role="row" className="wg-row head"><span role="columnheader" />{week.map((d) => <span role="columnheader" key={d} className="dim small">{shortDay(d).slice(0, 3)}</span>)}</div>
                {comms.map((r) => <WeekRow key={String(r.id)} r={r} week={week} />)}
              </div>
            </Panel>
          )}
        </div>
        <Panel title="Replies you owe" sub="Tasks with a channel. They’re yours to finish one by one; a check-in never ticks them off.">
          {owed.length === 0 ? <p className="muted">Nothing owed. When someone needs an answer, add a task like “reply to Sam on WhatsApp”.</p> : (
            <div className="stack s4">
              {owed.map(([ch, tasks]) => (
                <section key={ch} aria-label={CHANNEL_LABEL[ch]}>
                  <div className="section-title"><ChannelIcon channel={ch} /><h3>{CHANNEL_LABEL[ch]}</h3><span className="lane-count tnum">{tasks.length}</span></div>
                  <Rows tasks={tasks} day={day} />
                </section>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}

function WeekRow({ r, week }: { r: Routine; week: string[] }) {
  const data = useData();
  const day = useDay();
  const rows = rowsByRoutine(data).get(String(r.id)) ?? [];
  return (
    <div role="row" className="wg-row">
      <span role="rowheader" className="wg-name"><ChannelIcon channel={r.channel} />{r.title}</span>
      {week.map((d) => {
        const list = rows.filter((t) => t.scheduledDate === d && !t.deletedAt && t.status !== 'canceled');
        return (
          <span role="cell" key={d} className="wg-cell" aria-label={`${shortDay(d)}: ${list.filter((t) => t.status === 'done').length} of ${list.length} done`}>
            {list.map((t) => <i key={t.occurrenceKey!} className={t.status === 'done' ? 'on' : t.status === 'skipped' ? 'skip' : occState(t, day.now) === 'now' || occState(t, day.now) === 'later' ? 'open' : ''} />)}
          </span>
        );
      })}
    </div>
  );
}
