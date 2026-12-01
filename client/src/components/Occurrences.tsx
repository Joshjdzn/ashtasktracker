// Routine occurrences on screen: a row (tick it, or count toward a target), a
// group's session as one card with a tick per routine (Messages · Morning:
// Texts, WhatsApp, iMessage), and the occurrence sheet (done, skip, move just
// this one, add progress, time it). A planned occurrence works like one that
// exists: acting on it makes it.

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Ban, CalendarClock, Check, Clock3, Mail, MessageCircle, MessageSquare, MessagesSquare, Minus, Phone, Play, Plus, Repeat, SkipForward, Square, Undo2,
} from 'lucide-react';
import { CHANNEL_LABEL, TERMINAL, type Channel, type Routine, type Task } from '../../../shared/tasks/model';
import { describe, measurePhrase } from '../../../shared/recurrence/describe';
import { POLICY_LABEL } from '../../../shared/recurrence/rule';
import { STEP } from '../../../shared/recurrence/progress';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { planFor, plannedTask } from '../../../shared/recurrence/agenda';
import { CLOSED, ctxOfDay, type Occ, occState, type OccState, scheduleOf, type Session, windowText } from '../store/routines';
import { liveTasks, pauseList, rowsByRoutine } from '../store/select';
import { useOpenTask } from './TaskRow';
import { dayLabel, minutesLabel, timeLabel } from '../format';
import { Button, Dialog, Field } from './ui';

export function ChannelIcon({ channel }: { channel: Channel | null }) {
  switch (channel) {
    case 'email': return <Mail aria-hidden />;
    case 'whatsapp': return <MessageCircle aria-hidden />;
    case 'imessage': return <MessagesSquare aria-hidden />;
    case 'text': return <MessageSquare aria-hidden />;
    case 'call': return <Phone aria-hidden />;
    default: return <Repeat aria-hidden />;
  }
}

const STATE_CHIP: Record<OccState, { text: string; tone: string } | null> = {
  done: { text: 'Done', tone: 'mint' }, late: { text: 'Done late', tone: 'mint' }, skipped: { text: 'Skipped', tone: 'plain' },
  missed: { text: 'Not done in its window', tone: 'plain' }, canceled: { text: 'Cancelled', tone: 'plain' },
  overdue: { text: 'Window closed', tone: 'salmon' }, now: null, later: null,
};

export function StateChip({ t, now, zone }: { t: Task; now: Date; zone: string }) {
  const s = occState(t, now);
  const c = STATE_CHIP[s];
  if (!c) return null;
  const at = (s === 'done' || s === 'late') && t.completedAt ? ` ${new Date(t.completedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone })}` : '';
  return <span className={`mchip ${c.tone}`}>{s === 'done' || s === 'late' ? <Check aria-hidden /> : s === 'canceled' ? <Ban aria-hidden /> : null}{c.text}{at}</span>;
}

/** "1 of 3", "20 of 30 min", "5 of 8 glasses" */
export function progressText(t: Task): string {
  if (t.measure === 'check' || !t.target) return '';
  if (t.measure === 'duration') return `${minutesLabel(t.progress)} of ${minutesLabel(t.target)}`;
  return `${t.progress} of ${t.target}${t.unit ? ` ${t.unit}` : ''}`;
}

function Meter({ t }: { t: Task }) {
  if (t.measure === 'check' || !t.target) return null;
  const pct = Math.min(100, Math.round((t.progress / t.target) * 100));
  return <span className="occ-meter" aria-hidden><i style={{ width: `${pct}%` }} /></span>;
}

// ── the occurrence sheet, opened from anywhere ────────────────────────────

const OpenCtx = createContext<(t: Task) => void>(() => undefined);
export const useOpenOccurrence = () => useContext(OpenCtx);

export function OccurrenceProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ routineId: Task['routineId']; key: string } | null>(null);
  return (
    <OpenCtx.Provider value={(t) => setOpen({ routineId: t.routineId, key: t.occurrenceKey! })}>
      {children}
      {open && <OccurrenceSheet routineId={open.routineId} occKey={open.key} onClose={() => setOpen(null)} />}
    </OpenCtx.Provider>
  );
}

/** The current version of an occurrence (a row once it exists, else as planned). */
function useOcc(routineId: Task['routineId'], key: string, planned?: Task): { task: Task | null; routine: Routine | null } {
  const data = useData();
  const routine = routineId != null ? find(data, data.routines, routineId) ?? null : null;
  const row = routine ? [...data.tasks.values()].find((t) => t.kind === 'occurrence' && t.occurrenceKey === key && sameRef(data, t.routineId, routine.id)) : undefined;
  return { task: row ?? planned ?? null, routine };
}

function OccurrenceSheet({ routineId, occKey, onClose }: { routineId: Task['routineId']; occKey: string; onClose: () => void }) {
  const act = useActions();
  const day = useDay();
  const data = useData();
  const { task: found, routine } = useOcc(routineId, occKey);
  const [moving, setMoving] = useState(false);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const fromAgenda = useAgendaLookup(routineId, occKey);
  const t = found ?? fromAgenda;
  if (!t || !routine) return <Dialog open onClose={onClose} title="That occurrence is gone"><p className="muted">Its routine was changed or deleted.</p></Dialog>;
  const s = occState(t, day.now);
  const closed = CLOSED.has(s);
  const spec = scheduleOf(routine, day.today);
  const timing = data.timer && find(data, data.tasks, data.timer.taskId) === found;
  const measured = t.measure !== 'check' && !!t.target;
  const unitWord = t.measure === 'duration' ? 'minutes' : t.unit ?? (t.measure === 'count' ? 'times' : '');

  return (
    <Dialog open onClose={onClose} title={<>{t.title}{t.slotLabel ? <span className="dim"> · {t.slotLabel}</span> : null}</>}
      sub={<>{windowText(t, day.tz, day.today) || dayLabel(t.scheduledDate ?? day.today, day.today)}{spec ? ` · ${describe(spec)}` : ''}</>}
      footer={<>{t.spawnedProjectId != null && <Link className="btn" to={`/projects/${String(t.spawnedProjectId)}`} onClick={onClose}>Open the project</Link>}<Link className="btn ghost" to={`/routines/${String(routine.id)}`} onClick={onClose}>Open the routine</Link><Button onClick={onClose}>Close</Button></>}>
      <div className="stack s3">
        <div className="tmeta"><StateChip t={t} now={day.now} zone={day.tz} />{t.missedCount > 0 && <span className="mchip plain">{t.missedCount} before this not done</span>}<span className="mchip plain">If missed: {POLICY_LABEL[routine.missedPolicy].toLowerCase()}</span></div>
        {measured && (
          <div className="occ-progress">
            <div className="occ-progress-read"><b className="tnum">{progressText(t)}</b><Meter t={t} /></div>
            <div className="row-flex">
              <Button variant="sm" icon={<Minus aria-hidden />} aria-label={`Take off ${STEP[t.measure]}`} disabled={t.progress <= 0} onClick={() => act.occurrence.progress(t, -STEP[t.measure])} />
              <Button variant="sm" icon={<Plus aria-hidden />} onClick={() => act.occurrence.progress(t, STEP[t.measure])}>{t.measure === 'duration' ? `${STEP.duration} min` : '1'}</Button>
              <form className="inline-form" onSubmit={(e) => { e.preventDefault(); const n = Number(amount); if (n) { act.occurrence.progress(t, n); setAmount(''); } }}>
                <input className="input sm" inputMode="decimal" aria-label={`Add ${unitWord}`} placeholder={`Add ${unitWord}`} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </form>
              {t.measure === 'duration' && (timing
                ? <Button variant="sm salmon" icon={<Square aria-hidden />} onClick={() => act.timer.stop('Timer stopped. The minutes count toward it.')}>Stop timer</Button>
                : <Button variant="sm" icon={<Play aria-hidden />} onClick={() => act.timer.start(t)}>Start timer</Button>)}
            </div>
          </div>
        )}
        <div className="row-flex">
          {s === 'done' || s === 'late'
            ? <Button icon={<Undo2 aria-hidden />} onClick={() => act.occurrence.reopen(t)}>Mark not done</Button>
            : <Button variant="primary" icon={<Check aria-hidden />} onClick={() => { act.occurrence.done(t); onClose(); }}>{s === 'missed' || s === 'skipped' ? 'I did do it' : 'Done'}</Button>}
          {!closed && <Button icon={<SkipForward aria-hidden />} onClick={() => { act.occurrence.skip(t); onClose(); }}>Skip this one</Button>}
          {!closed && !moving && <Button variant="ghost" icon={<CalendarClock aria-hidden />} onClick={() => { setDate(t.scheduledDate ?? day.today); setTime(t.scheduledTime ?? ''); setMoving(true); }}>Move just this one</Button>}
          {!measured && !closed && (timing
            ? <Button variant="ghost" icon={<Square aria-hidden />} onClick={() => act.timer.stop('Timer stopped.')}>Stop timer</Button>
            : <Button variant="ghost" icon={<Clock3 aria-hidden />} onClick={() => act.timer.start(t)}>Time it</Button>)}
        </div>
        {routine.channel && <RepliesOwed channel={routine.channel} onOpen={onClose} />}
        {moving && (
          <form className="stack s3" onSubmit={(e) => { e.preventDefault(); act.occurrence.edit(t, { scheduledDate: date, scheduledTime: time || null }); setMoving(false); }}>
            <div className="fields g-2">
              <Field label="Day" htmlFor="occ-date"><input id="occ-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
              <Field label="Time" htmlFor="occ-time" optional><input id="occ-time" className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            </div>
            <p className="dim small">Only this occurrence moves; the routine keeps its schedule. To change every one from now on, edit the routine.</p>
            <div className="row-flex"><Button type="submit" variant="primary">Move it</Button><Button variant="ghost" onClick={() => setMoving(false)}>Cancel</Button></div>
          </form>
        )}
      </div>
    </Dialog>
  );
}

/** What you owe on this check-in's channel: shown so you can answer them, never ticked off by the check-in. */
function RepliesOwed({ channel, onOpen }: { channel: Channel; onOpen: () => void }) {
  const data = useData();
  const openTask = useOpenTask();
  const owed = liveTasks(data).filter((t) => t.channel === channel && !TERMINAL.has(t.status) && t.status !== 'someday');
  if (!owed.length) return <p className="dim small">No {CHANNEL_LABEL[channel]} replies owed.</p>;
  return (
    <div className="owed">
      <div className="small muted">{owed.length} {CHANNEL_LABEL[channel]} {owed.length === 1 ? 'reply' : 'replies'} owed. Ticking this check-in doesn’t complete {owed.length === 1 ? 'it' : 'them'}.</div>
      <ul className="plain-list">
        {owed.slice(0, 6).map((t) => <li key={String(t.id)}><button className="link" onClick={() => { onOpen(); openTask(t.id); }}>{t.title}</button></li>)}
      </ul>
    </div>
  );
}

/** A planned occurrence isn't in the store: work it out from the schedule, as the agenda did. */
function useAgendaLookup(routineId: Task['routineId'], key: string): Task | null {
  const data = useData();
  const day = useDay();
  return useMemo(() => {
    const routine = routineId != null ? find(data, data.routines, routineId) : undefined;
    if (!routine) return null;
    const ctx = ctxOfDay(day);
    const p = planFor(routine, pauseList(data), rowsByRoutine(data).get(String(routine.id)) ?? [], key, day.now, ctx);
    return p ? plannedTask(routine, p, ctx.zone) : null;
  }, [routineId, key, data, day]);
}

// ── a row ─────────────────────────────────────────────────────────────────

export function OccRow({ o, showDay }: { o: Occ; showDay?: boolean }) {
  const act = useActions();
  const day = useDay();
  const openOcc = useOpenOccurrence();
  const t = o.task;
  const s = occState(t, day.now);
  const closed = CLOSED.has(s);
  const done = s === 'done' || s === 'late';
  const measured = t.measure !== 'check' && !!t.target;
  const when = windowText(t, day.tz, day.today);
  return (
    <div className={`trow occ ${closed ? 'closed' : ''} ${s === 'later' ? 'later' : ''}`} role="listitem" tabIndex={0} aria-label={`${t.title}${t.slotLabel ? `, ${t.slotLabel}` : ''}`}
      onClick={() => openOcc(t)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openOcc(t); } if (e.target === e.currentTarget && e.key === 'd') { e.preventDefault(); act.occurrence.toggle(t); } }}>
      {measured && !closed ? (
        <button className="tcheck plus" aria-label={`Add ${t.measure === 'duration' ? `${STEP.duration} minutes` : 'one'} to ${t.title}`} onClick={(e) => { e.stopPropagation(); act.occurrence.progress(t, STEP[t.measure]); }}>
          <span className="ring"><Plus aria-hidden /></span>
        </button>
      ) : (
        <button className={`tcheck ${done ? 'on' : ''} ${t.necessity === 'must' && !closed ? 'must' : ''}`} aria-pressed={done}
          aria-label={done ? `Mark not done: ${t.title}` : `Mark done: ${t.title}`} onClick={(e) => { e.stopPropagation(); act.occurrence.toggle(t); }}>
          <span className="ring">{done && <Check aria-hidden />}</span>
        </button>
      )}
      <div className="tmain">
        <div className="ttitle">{t.title}</div>
        <div className="tmeta">
          {t.slotLabel && <span className="mchip plain">{t.slotLabel}</span>}
          {when && !closed && <span className={`mchip ${s === 'now' ? 'cyan' : s === 'overdue' ? 'salmon' : ''}`}><Clock3 aria-hidden />{t.occurrenceKey?.startsWith('g:') ? (s === 'now' ? when : `Week of ${dayLabel(t.occurrenceKey.slice(2), day.today)}`) : showDay && t.scheduledDate && !t.scheduledTime ? dayLabel(t.scheduledDate, day.today) : when}</span>}
          {measured && <span className="mchip plain tnum"><Meter t={t} />{progressText(t)}</span>}
          {t.missedCount > 0 && !closed && <span className="mchip salmon">{t.missedCount} earlier not done</span>}
          <StateChip t={t} now={day.now} zone={day.tz} />
          {t.channel && <span className="mchip pink"><ChannelIcon channel={t.channel} />{CHANNEL_LABEL[t.channel]}</span>}
        </div>
      </div>
      <div className="tside"><Repeat className="mnote" aria-label="Repeats" /></div>
    </div>
  );
}

// ── a group's session ─────────────────────────────────────────────────────

/** One card for a group's slot: a tick per routine, each done on its own. */
export function SessionCard({ group, session, compact }: { group: string; session: Session; compact?: boolean }) {
  const act = useActions();
  const day = useDay();
  const openOcc = useOpenOccurrence();
  const states = session.items.map((o) => occState(o.task, day.now));
  const done = states.filter((s) => s === 'done' || s === 'late').length;
  const first = session.items[0]!.task;
  const allClosed = states.every((s) => CLOSED.has(s));
  const live = states.some((s) => s === 'now');
  const when = windowText(first, day.tz, day.today);
  return (
    <section className={`session ${allClosed ? 'closed' : ''} ${live ? 'live' : ''}`} aria-label={`${group}, ${session.label}`}>
      <div className="session-head">
        <h3>{group}<span className="dim"> · {session.label}</span></h3>
        <span className="session-meta">{when && when !== session.label ? <span>{when}</span> : null}<b className="tnum">{done} of {session.items.length}</b></span>
      </div>
      <div className={`session-items ${compact ? 'compact' : ''}`} role="list">
        {session.items.map((o, i) => {
          const s = states[i]!;
          const on = s === 'done' || s === 'late';
          const t = o.task;
          if (t.measure !== 'check' && t.target) {
            return <button key={o.routine.id + t.occurrenceKey!} role="listitem" className="tick-chip measured" onClick={() => openOcc(t)}><ChannelIcon channel={o.routine.channel} /><span>{t.title}</span><b className="tnum">{progressText(t)}</b></button>;
          }
          return (
            <button key={String(o.routine.id) + t.occurrenceKey!} role="listitem" className={`tick-chip ${on ? 'on' : ''} ${s === 'missed' ? 'missed' : ''} ${s === 'skipped' || s === 'canceled' ? 'skipped' : ''}`}
              aria-pressed={on} aria-label={`${t.title}, ${session.label}: ${on ? 'done' : s === 'missed' ? 'not done in its window' : 'not done yet'}`}
              onClick={() => act.occurrence.toggle(t)} onContextMenu={(e) => { e.preventDefault(); openOcc(t); }}>
              <span className="tick">{on ? <Check aria-hidden /> : <ChannelIcon channel={o.routine.channel} />}</span>
              <span>{t.title}</span>
            </button>
          );
        })}
      </div>
      {!compact && <div className="session-foot dim small">{allClosed && done < session.items.length ? 'This session’s window has closed. It’s kept in each routine’s history.' : null} <button className="link" onClick={() => openOcc(first)}>Details{first.channel ? ' and replies owed' : ''}</button></div>}
    </section>
  );
}

export const timeOf = (t: Task) => (t.scheduledTime ? timeLabel(t.scheduledTime) : '');
export const measureOf = (t: Pick<Task, 'measure' | 'target' | 'unit' | 'stretch'>) => measurePhrase(t);
