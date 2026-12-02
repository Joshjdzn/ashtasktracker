// A task's place on the calendar, in its detail: the appointments it's tied
// to (and how it follows each), and the time blocked for it. Loaded when a
// task has either, or when you add one.

import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, Check, Link2, Plus, Search, Timer } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { civilOf } from '../../../shared/time/zone';
import type { Task } from '../../../shared/tasks/model';
import type { CalEvent, LinkFieldsInput } from '../../../shared/calendar/model';
import { useActions } from '../store/actions';
import { canon, find } from '../store/local';
import { useData, useDay } from '../store/react';
import { blocksOfTask, liveCalendars, linksOfTask } from '../calendar/use';
import { LINK_PRESETS, linkText } from '../calendar/text';
import { minutesLabel } from '../format';
import { BlockSheet, EventSheet, LinkEditor, NewSheet, eventWhen } from './CalendarSheets';
import { Picker } from './Picker';
import { Button } from './ui';
import '../styles/intel.css';
import { useWorld } from '../intel/use';
import { sessionsFor, slotsFor, type SlotProposal } from '../../../shared/intel/schedule';
import { clockWord, dayWord, mins } from '../../../shared/intel/words';
import type { ApplyableOp } from '../../../shared/ops';

export function TaskCalendar({ task, adding }: { task: Task; adding: boolean }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [sheet, setSheet] = useState<{ kind: 'event' | 'block'; ref: CalEvent['id'] } | { kind: 'new' } | null>(null);
  const [tying, setTying] = useState(false);
  const [picked, setPicked] = useState<CalEvent | null>(null);
  const [finding, setFinding] = useState(false);
  const links = linksOfTask(data, task.id);
  const blocks = blocksOfTask(data, task.id);
  const blockedMin = blocks.reduce((n, b) => n + Math.round((Date.parse(b.endAt) - Date.parse(b.startAt)) / 60_000), 0);
  const options = useMemo(() => {
    const shown = new Set(liveCalendars(data).filter((c) => c.shown).map((c) => String(canon(data, c.id))));
    const soon = addDays(day.today, 120);
    return [...data.events.values()]
      .filter((e) => !e.deletedAt && !e.blockKey && e.status !== 'cancelled' && shown.has(String(canon(data, e.calendarId)))
        && (e.allDay ? e.endDate! > day.today && e.startDate! <= soon : civilOf(new Date(e.endAt!), day.tz).date >= day.today && civilOf(new Date(e.startAt!), day.tz).date <= soon))
      .sort((a, b) => (a.startAt ?? a.startDate ?? '').localeCompare(b.startAt ?? b.startDate ?? ''))
      .slice(0, 300)
      .map((e) => ({ id: String(e.id), label: e.title || '(No title)', hint: eventWhen(e, day.tz, day.today), group: e.isAppointment ? 'Appointments' : 'Calendar events' }));
  }, [data, day.today, day.tz]);
  const startDate = task.scheduledDate && task.scheduledDate >= day.today ? task.scheduledDate : day.today;

  return (
    <div className="detail-cal">
      <div className="fr-label">Calendar</div>
      {links.map((l) => {
        const e = find(data, data.events, l.eventId);
        if (!e) return null;
        return (
          <button key={String(l.id)} className="detail-cal-row" onClick={() => setSheet({ kind: 'event', ref: e.id })}>
            <CalendarClock aria-hidden />
            <span><b>{e.title}</b>{e.status === 'cancelled' && <span className="chip red cal-chip">Cancelled</span>}<span className="cal-meta">{eventWhen(e, day.tz, day.today)} · {linkText(l)}</span></span>
          </button>
        );
      })}
      {blocks.map((b) => (
        <button key={String(b.id)} className={`detail-cal-row ${b.doneAt ? 'done' : ''}`} onClick={() => setSheet({ kind: 'block', ref: b.id })}>
          <Timer aria-hidden />
          <span><b>{eventWhen({ allDay: false, startAt: b.startAt, endAt: b.endAt, startDate: null, endDate: null, tz: null }, day.tz, day.today)}</b>
            <span className="cal-meta">{b.doneAt ? 'Done' : 'Time block'}{b.remoteState === 'conflict' ? ' · changed here and in Google' : b.remoteState === 'failed' ? ' · not in Google Calendar yet' : ''}</span></span>
          {(b.remoteState === 'conflict' || b.remoteState === 'failed') && <AlertTriangle className="warn" aria-hidden />}
        </button>
      ))}
      {blocks.length > 0 && <p className="cal-help">{minutesLabel(blockedMin)} blocked{task.estimateMin ? ` of about ${minutesLabel(task.estimateMin)} needed` : ''}.</p>}
      {(adding || links.length > 0 || blocks.length > 0) && (
        <div className="cal-actions">
          <Button variant="sm" icon={<Plus aria-hidden />} onClick={() => setSheet({ kind: 'new' })}>Block time</Button>
          <Button variant="sm ghost" icon={<Link2 aria-hidden />} aria-expanded={tying} onClick={() => { setTying((v) => !v); setPicked(null); }}>Tie to an appointment</Button>
          <Button variant="sm ghost" icon={<Search aria-hidden />} aria-expanded={finding} onClick={() => setFinding((v) => !v)}>Find time</Button>
        </div>
      )}
      {finding && <FindTime task={task} onDone={() => setFinding(false)} />}
      {tying && !picked && (
        <div className="cal-pick">
          <Picker options={options} placeholder="Find an appointment or event" empty="Nothing in the next four months matches."
            onPick={(id) => setPicked(find(data, data.events, id) ?? null)} />
        </div>
      )}
      {tying && picked && (
        <div className="stack s2">
          <p><b>{picked.title}</b> · {eventWhen(picked, day.tz, day.today)}</p>
          <LinkEditor value={LINK_PRESETS[0]!.fields as Required<LinkFieldsInput>} submitLabel="Tie it" onCancel={() => setPicked(null)}
            onSubmit={(f) => { act.cal.tie(task.id, task.title, picked, f, true); setTying(false); setPicked(null); }} />
        </div>
      )}
      {sheet?.kind === 'event' && <EventSheet eventRef={sheet.ref} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'block' && <BlockSheet blockRef={sheet.ref} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'new' && <NewSheet date={startDate} time={task.scheduledTime ?? (startDate === day.today ? nextQuarter(day.time) : '09:00')} taskRef={task.id} onClose={() => setSheet(null)} />}
    </div>
  );
}

/**
 * Open time for this task from your calendar and hours (shared/intel/schedule.ts): a few options, or, for a long one, work
 * sessions before its deadline. Only with an estimate; nothing is blocked until you choose.
 */
function FindTime({ task, onDone }: { task: Task; onDone: () => void }) {
  const w = useWorld();
  const act = useActions();
  const day = useDay();
  const t = w.task(task.id) ?? task;
  const plan = useMemo(() => sessionsFor(w, t), [w, t]);
  const slots = useMemo(() => ('sessions' in plan ? null : slotsFor(w, t, { max: 3 })), [w, t, plan]);
  const blockOps = (list: SlotProposal[]): ApplyableOp[] => list.map((x) => ({ id: crypto.randomUUID(), type: 'block.create', key: crypto.randomUUID(), taskRef: task.id, fields: { startAt: x.startAt, endAt: x.endAt } }));
  const when = (x: SlotProposal) => `${dayWord(x.date, day.today).replace(/^./, (c) => c.toUpperCase())} ${clockWord(x.start)}–${clockWord(x.end)}`;
  if ('sessions' in plan) {
    return (
      <div className="find-time">
        <p className="cal-help">{plan.why}</p>
        {plan.sessions.length > 0 && (
          <>
            <ul className="plain-list">{plan.sessions.map((x) => <li key={x.startAt} className="find-row"><span>{when(x)}</span><span className="dim">{mins(x.minutes)}</span></li>)}</ul>
            <Button variant="sm" icon={<Check aria-hidden />} onClick={() => { act.intel.apply('schedule', `Blocked ${plan.sessions.length} sessions for ${task.title}`, blockOps(plan.sessions)); onDone(); }}>Block these sessions</Button>
          </>
        )}
      </div>
    );
  }
  if (!slots || !Array.isArray(slots)) return <div className="find-time"><p className="cal-help">{slots && 'text' in slots ? slots.text : ('text' in plan ? plan.text : '')}</p></div>;
  return (
    <div className="find-time">
      <p className="cal-help">Open time for about {mins(slots[0]!.minutes)}, from your hours and calendar{t.deadlineDate ? `, before its deadline ${dayWord(t.deadlineDate, day.today)}` : ''}.</p>
      <ul className="plain-list">
        {slots.map((x) => (
          <li key={x.startAt} className="find-row">
            <span>{when(x)}</span>
            <Button variant="sm ghost" onClick={() => { act.intel.apply('schedule', `Blocked ${when(x)} for ${task.title}`, blockOps([x])); onDone(); }}>Block it</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const nextQuarter = (time: string) => {
  const m = Math.min(23 * 60 + 45, Math.ceil((Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + 1) / 15) * 15);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
