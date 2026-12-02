// The calendar's sheets and panels: an appointment (or event) with the tasks
// tied to it, a time block, making a block or an appointment at a time, the
// questions about appointments that moved or were cancelled, and a day's
// capacity. Everything here changes your plan only when you press a button;
// suggestions are offers, never applied by themselves.

import '../styles/calendar.css';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, Clock, ExternalLink, Link2, MapPin, Plus, RefreshCw, Trash2, Unlink } from 'lucide-react';
import { addDays, type CivilDate, isRealDate, isWallTime } from '../../../shared/time/civil';
import { civilOf, resolve, zoneAbbr } from '../../../shared/time/zone';
import { TERMINAL, type Ref, type Task } from '../../../shared/tasks/model';
import type { CalEvent, EventFieldsInput, LinkFieldsInput, LinkOffset, TaskLink, TimeBlock } from '../../../shared/calendar/model';
import { LINK_DATES, LINK_RELATIONS, ON_CANCEL, ON_MOVE } from '../../../shared/calendar/model';
import { type DayCapacity, findSlot, suggestMoves, tasksForDay } from '../../../shared/calendar/capacity';
import { type LinkQuestion, linkState } from '../../../shared/calendar/links';
import { useActions } from '../store/actions';
import { canon, find } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { blockOf, blocksOfTask, capacityFor, eventOf, linksOfEvent, useLinkQuestions } from '../calendar/use';
import { LINK_PRESETS, ON_CANCEL_LABEL, ON_MOVE_LABEL, RELATION_LABEL, linkText, offsetText } from '../calendar/text';
import { clock, dayInline, dayLabel, minutesLabel, timeLabel } from '../format';
import { Picker } from './Picker';
import { useOpenTask } from './TaskRow';
import { Button, Dialog, Field, FormError, fieldProps, useFieldId } from './ui';

const quote = (s: string) => `“${s}”`;
const local = (iso: string, zone: string) => civilOf(new Date(iso), zone);
const at = (date: CivilDate, time: string, zone: string) => resolve(date, time, zone).toISOString();
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** When an event is, where you are (and where it is, when that's somewhere else). */
export function eventWhen(e: Pick<CalEvent, 'allDay' | 'startAt' | 'endAt' | 'startDate' | 'endDate' | 'tz'>, zone: string, today: CivilDate): string {
  if (e.allDay) {
    const last = addDays(e.endDate!, -1);
    return last === e.startDate ? `${dayLabel(e.startDate!, today)}, all day` : `${dayLabel(e.startDate!, today)} – ${dayLabel(last, today)}, all day`;
  }
  const s = local(e.startAt!, zone), en = local(e.endAt!, zone);
  const abbr = zoneAbbr(zone, new Date(e.startAt!));
  const span = en.date === s.date ? `${timeLabel(s.time)} – ${timeLabel(en.time)} ${abbr}` : `${timeLabel(s.time)} – ${dayLabel(en.date, today)} ${timeLabel(en.time)} ${abbr}`;
  const there = e.tz && e.tz !== zone ? ` (${clock(e.startAt!, e.tz)} there)` : '';
  return `${dayLabel(s.date, today)}, ${span}${there}`;
}

// ── an appointment, or an event from your calendar ──

export function EventSheet({ eventRef, onClose }: { eventRef: Ref; onClose: () => void }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const e = eventOf(data, eventRef);
  const [editing, setEditing] = useState(false);
  if (!e) return null;
  const cal = find(data, data.calendars, e.calendarId);
  const mine = cal?.source === 'local';
  const links = linksOfEvent(data, e.id);
  const cancelled = e.status === 'cancelled';
  const open = (ref: Ref) => { onClose(); openTask(ref); };

  return (
    <Dialog open onClose={onClose} title={e.title || '(No title)'} sub={<>{eventWhen(e, day.tz, day.today)}{cancelled && <span className="chip red cal-chip">Cancelled</span>}</>}
      footer={<Button onClick={onClose}>Close</Button>}>
      {editing && mine ? (
        <AppointmentForm initial={e} submitLabel="Save" onCancel={() => setEditing(false)} onSubmit={(f) => { act.cal.updateAppointment(e, f); setEditing(false); }} />
      ) : (
        <div className="cal-sheet">
          <div className="cal-facts">
            {e.location && <p><MapPin aria-hidden /><span>{e.location}</span></p>}
            <p><CalendarClock aria-hidden /><span>{mine ? 'Your appointment (made here)' : `${cal?.name ?? 'A calendar'} in Google Calendar`}</span></p>
            {e.description && <p className="cal-notes">{e.description.slice(0, 2000)}</p>}
          </div>
          <div className="cal-actions">
            {mine && !cancelled && <Button variant="sm" onClick={() => setEditing(true)}>Edit</Button>}
            {mine && <Button variant="sm ghost danger" icon={<Trash2 aria-hidden />} onClick={() => { act.cal.removeAppointment(e); onClose(); }}>Delete</Button>}
            {!mine && e.htmlLink?.startsWith('https://') && <a className="btn sm ghost" href={e.htmlLink} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open in Google Calendar</a>}
            {!mine && !links.length && (
              <label className="check"><input type="checkbox" checked={e.isAppointment} onChange={(x) => act.cal.markAppointment(e, x.target.checked)} />One of your appointments (reminders, and it stands out)</label>
            )}
          </div>
          {!mine && <p className="cal-help">Change it in Google Calendar; it updates here. Ash Tasks never changes your other calendars.</p>}

          <h3 className="cal-h">Tasks for this</h3>
          {links.length === 0 && <p className="cal-help">Nothing yet. Add what you need to do before or after it, and it’s dated from it.</p>}
          <ul className="cal-links">
            {links.map((l) => <LinkRow key={String(l.id)} l={l} e={e} openTask={open} />)}
          </ul>
          {!cancelled && <AddForEvent e={e} />}
        </div>
      )}
    </Dialog>
  );
}

function LinkRow({ l, e, openTask }: { l: TaskLink; e: CalEvent; openTask: (ref: Ref) => void }) {
  const data = useData();
  const act = useActions();
  const [edit, setEdit] = useState(false);
  const t = find(data, data.tasks, l.taskId);
  if (!t) return null;
  const state = linkState(l, e);
  return (
    <li className={`cal-link ${t.status === 'done' ? 'done' : ''}`}>
      <div className="cal-link-main">
        <button className="link" onClick={() => openTask(t.id)}>{t.title}</button>
        <span className="cal-meta">{RELATION_LABEL[l.relation]} · {linkText(l)}{l.pinnedAt ? ' · you set its date yourself, so it stays put' : ''}</span>
        <span className="cal-meta">If it moves: {ON_MOVE_LABEL[l.onMove].toLowerCase()} · If it’s cancelled: {ON_CANCEL_LABEL[l.onCancel].toLowerCase()}</span>
        {state !== 'current' && !l.pinnedAt && !TERMINAL.has(t.status) && <span className="chip yellow cal-chip">{state === 'moved' ? 'The appointment moved' : 'The appointment was cancelled'}</span>}
      </div>
      <div className="cal-actions">
        <Button variant="sm ghost" onClick={() => setEdit((v) => !v)} aria-expanded={edit}>Timing</Button>
        <Button variant="sm ghost" icon={<Unlink aria-hidden />} onClick={() => act.cal.untie(l, t.title)}>Untie</Button>
      </div>
      {edit && (
        <LinkEditor value={l} submitLabel="Save" onCancel={() => setEdit(false)}
          onSubmit={(f) => { act.cal.retie(l, f, true, `Saved how ${quote(t.title)} follows ${quote(e.title)}`); setEdit(false); }} />
      )}
    </li>
  );
}

function AddForEvent({ e }: { e: CalEvent }) {
  const data = useData();
  const act = useActions();
  const id = useFieldId('linktitle');
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState<string>(LINK_PRESETS[0]!.id);
  const [custom, setCustom] = useState<LinkFieldsInput | null>(null);
  const [existing, setExisting] = useState(false);
  const chosen = custom ?? LINK_PRESETS.find((p) => p.id === preset)!.fields;
  const options = useMemo(() => {
    const tied = new Set(linksOfEvent(data, e.id).map((l) => String(canon(data, l.taskId))));
    return liveTasks(data).filter((t) => !TERMINAL.has(t.status) && !tied.has(String(canon(data, t.id)))).slice(0, 400).map((t) => ({ id: String(t.id), label: t.title }));
  }, [data, e.id]);
  const add = (x: FormEvent) => {
    x.preventDefault();
    const name = title.trim() || LINK_PRESETS.find((p) => p.id === preset)?.example || '';
    if (!name) return;
    act.cal.addFor(e, name, chosen);
    setTitle('');
  };
  return (
    <div className="cal-add">
      <form onSubmit={add} className="stack s2">
        <Field label="Add a task for it" htmlFor={id}>
          <input {...fieldProps(id)} className="input" value={title} maxLength={500} onChange={(x) => setTitle(x.target.value)}
            placeholder={LINK_PRESETS.find((p) => p.id === preset)?.example ?? 'What to do'} />
        </Field>
        <div className="seg wrap" role="radiogroup" aria-label="When">
          {LINK_PRESETS.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={!custom && preset === p.id} className={!custom && preset === p.id ? 'on' : ''} onClick={() => { setPreset(p.id); setCustom(null); }}>{p.label}</button>
          ))}
          <button type="button" role="radio" aria-checked={!!custom} className={custom ? 'on' : ''} onClick={() => setCustom(custom ?? { ...LINK_PRESETS[0]!.fields })}>Other…</button>
        </div>
        {custom && <LinkEditor value={custom} onChange={setCustom} />}
        <p className="cal-help">{linkText({ offset: chosen.offset!, anchor: chosen.anchor ?? 'start', moves: chosen.moves ?? ['scheduled'] })}. If the appointment moves, you’re asked first{chosen.onMove === 'auto' ? ' (or it moves too, as you chose)' : ''}.</p>
        <div className="cal-actions">
          <Button type="submit" variant="primary sm" icon={<Plus aria-hidden />}>Add</Button>
          <Button variant="sm ghost" icon={<Link2 aria-hidden />} onClick={() => setExisting((v) => !v)} aria-expanded={existing}>Tie a task you have</Button>
        </div>
      </form>
      {existing && (
        <div className="cal-pick">
          <Picker options={options} placeholder="Find a task" onPick={(tid) => {
            const t = find(data, data.tasks, tid);
            if (t) act.cal.tie(t.id, t.title, e, chosen, true);
            setExisting(false);
          }} />
        </div>
      )}
    </div>
  );
}

/** How a task follows its appointment: before or after, by how much, which of its dates, and what happens when it moves or is cancelled. */
export function LinkEditor({ value, onChange, onSubmit, onCancel, submitLabel }: {
  value: Pick<TaskLink, 'relation' | 'anchor' | 'offset' | 'moves' | 'onMove' | 'onCancel'> | LinkFieldsInput;
  onChange?: (v: LinkFieldsInput) => void; onSubmit?: (v: LinkFieldsInput) => void; onCancel?: () => void; submitLabel?: string;
}) {
  const [v, setV] = useState<LinkFieldsInput>({ relation: value.relation ?? 'prep', anchor: value.anchor ?? 'start', offset: value.offset ?? { kind: 'none' }, moves: value.moves ?? ['scheduled'], onMove: value.onMove ?? 'ask', onCancel: value.onCancel ?? 'ask' });
  const set = (p: Partial<LinkFieldsInput>) => { const n = { ...v, ...p }; setV(n); onChange?.(n); };
  const o = v.offset!;
  const unit: 'min' | 'h' | 'day' = o.kind === 'local' ? 'day' : o.kind === 'elapsed' && Math.abs(o.minutes) % 60 === 0 && o.minutes !== 0 ? 'h' : 'min';
  const amount = o.kind === 'local' ? Math.abs(o.days) : o.kind === 'elapsed' ? Math.abs(o.minutes) / (unit === 'h' ? 60 : 1) : 0;
  const side: 'before' | 'after' = (o.kind === 'local' ? o.days : o.kind === 'elapsed' ? o.minutes : -1) < 0 ? 'before' : 'after';
  const offset = (n: number, u: typeof unit, s: typeof side, time: string | null): LinkOffset => {
    const sign = s === 'before' ? -1 : 1;
    if (u === 'day') return { kind: 'local', days: sign * Math.min(366, Math.max(0, Math.round(n))), time };
    return { kind: 'elapsed', minutes: sign * Math.min(525600, Math.max(0, Math.round(n * (u === 'h' ? 60 : 1)))) };
  };
  const time = o.kind === 'local' ? o.time : null;
  const body = (
    <div className="cal-editor">
      <div className="cal-editor-row">
        <label className="cal-lbl">This task is
          <select className="select" value={v.relation} onChange={(x) => set({ relation: x.target.value as TaskLink['relation'], anchor: x.target.value === 'followup' ? 'end' : 'start' })}>
            {LINK_RELATIONS.map((r) => <option key={r} value={r}>{RELATION_LABEL[r].toLowerCase()}</option>)}
          </select>
        </label>
        <label className="cal-lbl">Timed
          <select className="select" value={o.kind === 'none' ? 'none' : 'timed'} onChange={(x) => set({ offset: x.target.value === 'none' ? { kind: 'none' } : offset(1, 'day', 'before', null) })}>
            <option value="timed">from the appointment</option>
            <option value="none">by you (not from it)</option>
          </select>
        </label>
      </div>
      {o.kind !== 'none' && (
        <>
          <div className="cal-editor-row">
            <input className="input sm num" type="number" min={0} max={unit === 'day' ? 366 : 9999} aria-label="How much" value={amount}
              onChange={(x) => set({ offset: offset(Number(x.target.value), unit, side, time) })} />
            <select className="select sm" aria-label="Unit" value={unit} onChange={(x) => set({ offset: offset(amount, x.target.value as typeof unit, side, x.target.value === 'day' ? time : null) })}>
              <option value="min">minutes</option><option value="h">hours</option><option value="day">days</option>
            </select>
            <select className="select sm" aria-label="Before or after" value={side} onChange={(x) => set({ offset: offset(amount, unit, x.target.value as typeof side, time) })}>
              <option value="before">before</option><option value="after">after</option>
            </select>
            <select className="select sm" aria-label="The start or the end" value={v.anchor} onChange={(x) => set({ anchor: x.target.value as 'start' | 'end' })}>
              <option value="start">it starts</option><option value="end">it ends</option>
            </select>
            {unit === 'day' && (
              <input className="input sm" type="time" aria-label="At (optional)" value={time ?? ''} onChange={(x) => set({ offset: offset(amount, unit, side, x.target.value || null) })} />
            )}
          </div>
          <fieldset className="cal-moves">
            <legend>Which date it sets</legend>
            {LINK_DATES.map((d) => (
              <label key={d} className="check"><input type="checkbox" checked={v.moves!.includes(d)}
                onChange={(x) => set({ moves: x.target.checked ? [...v.moves!, d] : v.moves!.filter((m) => m !== d) })} />{d === 'scheduled' ? 'The day you’ll do it' : d === 'deadline' ? 'Its deadline' : 'Available from'}</label>
            ))}
          </fieldset>
          <p className="cal-help">{linkText({ offset: o, anchor: v.anchor!, moves: v.moves! })} ({offsetText(o, v.anchor!)}).</p>
        </>
      )}
      <div className="cal-editor-row">
        <label className="cal-lbl">If the appointment moves
          <select className="select" value={v.onMove} onChange={(x) => set({ onMove: x.target.value as TaskLink['onMove'] })}>
            {ON_MOVE.map((m) => <option key={m} value={m}>{ON_MOVE_LABEL[m]}</option>)}
          </select>
        </label>
        <label className="cal-lbl">If it’s cancelled
          <select className="select" value={v.onCancel} onChange={(x) => set({ onCancel: x.target.value as TaskLink['onCancel'] })}>
            {ON_CANCEL.map((m) => <option key={m} value={m}>{ON_CANCEL_LABEL[m]}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
  if (!onSubmit) return body;
  return (
    <form className="stack s2" onSubmit={(x) => { x.preventDefault(); onSubmit(v); }}>
      {body}
      <div className="cal-actions"><Button type="submit" variant="primary sm">{submitLabel ?? 'Save'}</Button>{onCancel && <Button variant="sm ghost" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}

// ── an appointment made here ──

export function AppointmentForm({ initial, start, submitLabel, onSubmit, onCancel }: {
  initial?: CalEvent; start?: { date: CivilDate; time: string | null; endTime?: string | null };
  submitLabel: string; onSubmit: (f: EventFieldsInput) => void; onCancel?: () => void;
}) {
  const day = useDay();
  const ids = { title: useFieldId('ap-title'), date: useFieldId('ap-date'), from: useFieldId('ap-from'), to: useFieldId('ap-to'), last: useFieldId('ap-last'), where: useFieldId('ap-where'), notes: useFieldId('ap-notes') };
  const s0 = initial && !initial.allDay ? local(initial.startAt!, day.tz) : null;
  const e0 = initial && !initial.allDay ? local(initial.endAt!, day.tz) : null;
  const [title, setTitle] = useState(initial?.title ?? '');
  const [allDay, setAllDay] = useState(initial?.allDay ?? (start ? start.time === null : false));
  const [date, setDate] = useState(initial?.allDay ? initial.startDate! : s0?.date ?? start?.date ?? day.today);
  const [from, setFrom] = useState(s0?.time ?? start?.time ?? '09:00');
  const [to, setTo] = useState(e0?.time ?? start?.endTime ?? addMinutes(start?.time ?? '09:00', 60));
  const [last, setLast] = useState(initial?.allDay ? addDays(initial.endDate!, -1) : start?.date ?? day.today);
  const [where, setWhere] = useState(initial?.location ?? '');
  const [notes, setNotes] = useState(initial?.description ?? '');
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const submit = (x: FormEvent) => {
    x.preventDefault();
    if (!title.trim()) return setError({ field: 'title', message: 'An appointment needs a title.' });
    if (!isRealDate(date)) return setError({ field: 'date', message: 'Choose a day.' });
    if (allDay) {
      if (!isRealDate(last) || last < date) return setError({ field: 'last', message: 'The last day can’t be before the first.' });
      onSubmit({ title: title.trim(), allDay: true, startDate: date, endDate: addDays(last, 1), startAt: null, endAt: null, tz: day.tz, location: where, description: notes });
      return;
    }
    if (!isWallTime(from) || !isWallTime(to) || to <= from) return setError({ field: 'to', message: 'It has to end after it starts.' });
    onSubmit({ title: title.trim(), allDay: false, startAt: at(date, from, day.tz), endAt: at(date, to, day.tz), startDate: null, endDate: null, tz: day.tz, location: where, description: notes });
  };
  const err = (f: string) => (error?.field === f ? error.message : undefined);
  return (
    <form className="stack s3" onSubmit={submit} noValidate>
      <Field label="What" htmlFor={ids.title} error={err('title')}>
        <input {...fieldProps(ids.title, err('title'))} className="input" value={title} maxLength={1000} onChange={(x) => setTitle(x.target.value)} placeholder="Dentist, a delivery, the gym" />
      </Field>
      <label className="check"><input type="checkbox" checked={allDay} onChange={(x) => setAllDay(x.target.checked)} />All day</label>
      <div className="cal-form-row">
        <Field label={allDay ? 'First day' : 'Day'} htmlFor={ids.date} error={err('date')}>
          <input {...fieldProps(ids.date, err('date'))} className="input" type="date" value={date} onChange={(x) => { setDate(x.target.value); if (last < x.target.value) setLast(x.target.value); }} />
        </Field>
        {allDay ? (
          <Field label="Last day" htmlFor={ids.last} error={err('last')}>
            <input {...fieldProps(ids.last, err('last'))} className="input" type="date" value={last} min={date} onChange={(x) => setLast(x.target.value)} />
          </Field>
        ) : (
          <>
            <Field label="From" htmlFor={ids.from}><input id={ids.from} className="input" type="time" step={300} value={from} onChange={(x) => setFrom(x.target.value)} /></Field>
            <Field label="To" htmlFor={ids.to} error={err('to')}><input {...fieldProps(ids.to, err('to'))} className="input" type="time" step={300} value={to} onChange={(x) => setTo(x.target.value)} /></Field>
          </>
        )}
      </div>
      <Field label="Where" htmlFor={ids.where} optional>
        <input id={ids.where} className="input" value={where} maxLength={1000} onChange={(x) => setWhere(x.target.value)} />
      </Field>
      <Field label="Notes" htmlFor={ids.notes} optional>
        <textarea id={ids.notes} className="input" rows={3} value={notes} maxLength={20000} onChange={(x) => setNotes(x.target.value)} />
      </Field>
      <div className="cal-actions"><Button type="submit" variant="primary">{submitLabel}</Button>{onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}

function addMinutes(time: string, min: number): string {
  const [h, m] = time.split(':').map(Number) as [number, number];
  const t = Math.min(23 * 60 + 55, h * 60 + m + min);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

// ── a time block ──

export function BlockSheet({ blockRef, onClose }: { blockRef: Ref; onClose: () => void }) {
  const data = useData();
  const day = useDay();
  const b = blockOf(data, blockRef);
  const t = b ? find(data, data.tasks, b.taskId) : undefined;
  if (!b || !t) return null;
  return (
    <Dialog open onClose={onClose} title={t.title} sub={`Time block · ${eventWhen({ allDay: false, startAt: b.startAt, endAt: b.endAt, startDate: null, endDate: null, tz: null }, day.tz, day.today)}`}
      footer={<Button onClick={onClose}>Close</Button>}>
      <BlockBody key={`${b.startAt}|${b.endAt}`} b={b} t={t} onClose={onClose} />
    </Dialog>
  );
}

function BlockBody({ b, t, onClose }: { b: TimeBlock; t: Task; onClose: () => void }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const s = local(b.startAt, day.tz), e = local(b.endAt, day.tz);
  const [date, setDate] = useState(s.date);
  const [from, setFrom] = useState(s.time);
  const [to, setTo] = useState(e.date === s.date ? e.time : '23:55');
  const [record, setRecord] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ids = { date: useFieldId('bk-date'), from: useFieldId('bk-from'), to: useFieldId('bk-to') };
  const len = Math.round((Date.parse(b.endAt) - Date.parse(b.startAt)) / 60_000);
  const others = blocksOfTask(data, t.id).filter((x) => String(x.id) !== String(b.id));
  const save = (x: FormEvent) => {
    x.preventDefault();
    if (!isRealDate(date) || !isWallTime(from) || !isWallTime(to) || to <= from) { setError('It has to end after it starts, on the same day.'); return; }
    setError(null);
    act.cal.moveBlock(b, at(date, from, day.tz), at(date, to, day.tz), t.title);
  };
  return (
    <div className="cal-sheet">
      <RemoteState b={b} title={t.title} />
      <form className="stack s3" onSubmit={save} noValidate>
        <div className="cal-form-row">
          <Field label="Day" htmlFor={ids.date}><input id={ids.date} className="input" type="date" value={date} onChange={(x) => setDate(x.target.value)} /></Field>
          <Field label="From" htmlFor={ids.from}><input id={ids.from} className="input" type="time" step={300} value={from} onChange={(x) => setFrom(x.target.value)} /></Field>
          <Field label="To" htmlFor={ids.to} error={error ?? undefined}><input {...fieldProps(ids.to, error ?? undefined)} className="input" type="time" step={300} value={to} onChange={(x) => setTo(x.target.value)} /></Field>
        </div>
        <div className="cal-actions"><Button type="submit" variant="primary sm">Move it</Button></div>
      </form>
      <p className="cal-help">{minutesLabel(len)} set aside{t.estimateMin ? ` · the task needs about ${minutesLabel(t.estimateMin)}` : ' · the task has no estimate'}{others.length ? ` · ${plural(others.length, 'other block')} for it` : ''}.</p>
      <div className="cal-actions">
        <Button variant="sm" icon={<CheckCircle2 aria-hidden />} aria-pressed={!!b.doneAt} onClick={() => act.cal.blockDone(b, !b.doneAt, record && !b.doneAt, t.title)}>{b.doneAt ? 'Not done' : 'Block done'}</Button>
        {!b.doneAt && <label className="check"><input type="checkbox" checked={record} onChange={(x) => setRecord(x.target.checked)} />Add its {minutesLabel(len)} to the time spent</label>}
      </div>
      <p className="cal-help">A block done doesn’t finish the task; removing a block doesn’t remove the task.</p>
      <div className="cal-actions">
        <Button variant="sm ghost" onClick={() => { onClose(); openTask(t.id); }}>Open the task</Button>
        <Button variant="sm ghost danger" icon={<Trash2 aria-hidden />} onClick={() => { act.cal.removeBlock(b, t.title); onClose(); }}>Remove the block</Button>
      </div>
    </div>
  );
}

function RemoteState({ b, title }: { b: TimeBlock; title: string }) {
  const day = useDay();
  const act = useActions();
  const data = useData();
  if (!data.google || b.remoteState === 'none') return null;
  if (b.remoteState === 'conflict' && b.remoteStart && b.remoteEnd) {
    return (
      <div className="cal-notice warn" role="status">
        <AlertTriangle aria-hidden />
        <div>
          <b>Changed here and in Google Calendar at once.</b>
          <p>Google has it {eventWhen({ allDay: false, startAt: b.remoteStart, endAt: b.remoteEnd, startDate: null, endDate: null, tz: null }, day.tz, day.today)}; here it’s {eventWhen({ allDay: false, startAt: b.startAt, endAt: b.endAt, startDate: null, endDate: null, tz: null }, day.tz, day.today)}.</p>
          <div className="cal-actions"><Button variant="sm" onClick={() => act.cal.resolveBlock(b, 'google', title)}>Keep Google’s</Button><Button variant="sm" onClick={() => act.cal.resolveBlock(b, 'mine', title)}>Keep mine</Button></div>
        </div>
      </div>
    );
  }
  if (b.remoteState === 'failed') {
    return (
      <div className="cal-notice warn" role="status">
        <AlertTriangle aria-hidden />
        <div><b>It isn’t in Google Calendar yet.</b><p>{b.remoteError ?? 'Writing it there didn’t work.'} It’s still blocked here.</p>
          <Button variant="sm" icon={<RefreshCw aria-hidden />} onClick={() => act.cal.retryBlock(b, title)}>Try again</Button></div>
      </div>
    );
  }
  return <p className="cal-help cal-remote"><Clock aria-hidden />{b.remoteState === 'pending' ? (b.remoteError ? `Waiting to go to Google Calendar: ${b.remoteError}` : 'Waiting to go to your Ash Tasks calendar in Google.') : 'In your Ash Tasks calendar in Google.'}</p>;
}

// ── something new at a time: a block for a task, or an appointment ──

export function NewSheet({ date, time, endTime, taskRef, tab: tab0 = 'block', onClose, onMade }: {
  date: CivilDate; time: string | null; endTime?: string | null; taskRef?: Ref; tab?: 'block' | 'appointment'; onClose: () => void; onMade?: (eventRef: Ref) => void;
}) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [tab, setTab] = useState<'block' | 'appointment'>(tab0);
  const [task, setTask] = useState<Ref | null>(taskRef ?? null);
  const t = task != null ? find(data, data.tasks, task) : undefined;
  const ids = { date: useFieldId('nb-date'), from: useFieldId('nb-from'), len: useFieldId('nb-len') };
  const [d, setD] = useState(date);
  const [from, setFrom] = useState(time ?? '09:00');
  const initialLen = endTime && time ? Math.max(15, minutesOf(endTime) - minutesOf(time)) : null;
  const [len, setLen] = useState<number>(initialLen ?? 60);
  const [error, setError] = useState<string | null>(null);
  const planned = useMemo(() => {
    const open = liveTasks(data).filter((x) => !TERMINAL.has(x.status));
    const today = tasksForDay(open, date);
    const rest = open.filter((x) => !today.includes(x));
    return [...today.map((x) => ({ id: String(x.id), label: x.title, group: `For ${dayInline(date, day.today)}`, hint: x.estimateMin ? minutesLabel(x.estimateMin) : undefined })),
      ...rest.slice(0, 400).map((x) => ({ id: String(x.id), label: x.title, group: 'Other tasks', hint: x.estimateMin ? minutesLabel(x.estimateMin) : undefined }))];
  }, [data, date, day.today]);
  const block = (x: FormEvent) => {
    x.preventDefault();
    if (!t) { setError('Choose the task this time is for.'); return; }
    if (!isRealDate(d) || !isWallTime(from)) { setError('Choose a day and a time.'); return; }
    const start = at(d, from, day.tz);
    act.cal.block(t.id, t.title, start, new Date(Date.parse(start) + len * 60_000).toISOString());
    onClose();
  };
  const lengths = [15, 30, 45, 60, 90, 120, 180, 240, ...(t?.estimateMin && ![15, 30, 45, 60, 90, 120, 180, 240].includes(t.estimateMin) && t.estimateMin <= 1440 ? [t.estimateMin] : [])].sort((a, b) => a - b);
  return (
    <Dialog open onClose={onClose} title={tab === 'block' ? 'Block time' : 'New appointment'} sub={`${dayLabel(date, day.today)}${time ? `, ${timeLabel(time)}` : ''}`}>
      {!taskRef && (
        <div className="seg" role="tablist" aria-label="What to add">
          <button role="tab" aria-selected={tab === 'block'} className={tab === 'block' ? 'on' : ''} onClick={() => setTab('block')}>Time for a task</button>
          <button role="tab" aria-selected={tab === 'appointment'} className={tab === 'appointment' ? 'on' : ''} onClick={() => setTab('appointment')}>Appointment</button>
        </div>
      )}
      {tab === 'block' ? (
        <form className="stack s3" onSubmit={block} noValidate>
          {t ? (
            <div className="cal-chosen"><b>{t.title}</b>{t.estimateMin ? <span className="cal-meta">needs about {minutesLabel(t.estimateMin)}</span> : <span className="cal-meta">no estimate</span>}
              {!taskRef && <Button variant="sm ghost" onClick={() => setTask(null)}>Change</Button>}</div>
          ) : (
            <div className="cal-pick"><Picker options={planned} placeholder="Which task is this time for?" onPick={(id) => { const x = find(data, data.tasks, id); if (!x) return; setTask(x.id); if (x.estimateMin && !initialLen) setLen(Math.min(1440, x.estimateMin)); }} /></div>
          )}
          <div className="cal-form-row">
            <Field label="Day" htmlFor={ids.date}><input id={ids.date} className="input" type="date" value={d} onChange={(x) => setD(x.target.value)} /></Field>
            <Field label="From" htmlFor={ids.from}><input id={ids.from} className="input" type="time" step={300} value={from} onChange={(x) => setFrom(x.target.value)} /></Field>
            <Field label="For" htmlFor={ids.len}>
              <select id={ids.len} className="select" value={len} onChange={(x) => setLen(Number(x.target.value))}>
                {[...new Set([...lengths, len])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{minutesLabel(m)}</option>)}
              </select>
            </Field>
          </div>
          {error && <FormError error={new Error(error)} />}
          <p className="cal-help">The task isn’t copied: the block is time set aside for it. {data.google?.canWrite ? 'It goes to your Ash Tasks calendar in Google too.' : ''}</p>
          <div className="cal-actions"><Button type="submit" variant="primary">Block it</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></div>
        </form>
      ) : (
        <AppointmentForm start={{ date, time, endTime }} submitLabel="Add the appointment" onCancel={onClose} onSubmit={(f) => { const ref = act.cal.createAppointment(f); onClose(); onMade?.(ref); }} />
      )}
    </Dialog>
  );
}
const minutesOf = (time: string) => { const [h, m] = time.split(':').map(Number) as [number, number]; return h * 60 + m; };

// ── appointments that changed: what to do with the tasks tied to them ──

export function LinkQuestions({ limit = 20 }: { limit?: number }) {
  const qs = useLinkQuestions();
  if (!qs.length) return null;
  return (
    <section className="panel cal-questions" aria-label="Appointments that changed">
      <div className="panel-head"><h2>Appointments that changed</h2><p className="sub">Tasks tied to them wait for you to decide. Nothing moves until you do.</p></div>
      <ul>{qs.slice(0, limit).map((q) => <QuestionRow key={String(q.link.id)} q={q} />)}</ul>
    </section>
  );
}

const DATE_LABEL: Record<string, string> = { scheduledDate: 'planned', deadlineDate: 'due', availableDate: 'available' };

function QuestionRow({ q }: { q: LinkQuestion }) {
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const { task, event, link } = q;
  if (q.why === 'cancelled') {
    return (
      <li className="cal-q">
        <p><b>{quote(event?.title ?? 'An appointment')}</b> was cancelled. What about <button className="link" onClick={() => openTask(task.id)}>{task.title}</button>?</p>
        <div className="cal-actions">
          <Button variant="sm" onClick={() => act.cal.decide(link, 'cancel', `Cancelled ${quote(task.title)}`)}>Cancel the task</Button>
          <Button variant="sm" onClick={() => act.cal.decide(link, 'keep', `Kept ${quote(task.title)}`)}>Keep it</Button>
          <Button variant="sm ghost" onClick={() => act.cal.decide(link, 'unlink', `Kept ${quote(task.title)}, untied`)}>Keep it, untied</Button>
        </div>
      </li>
    );
  }
  const changes = Object.entries(q.changes ?? {}).filter(([k, v]) => k.endsWith('Date') && v)
    .map(([k, v]) => {
      const was = (task as unknown as Record<string, string | null>)[k];
      const time = (q.changes as Record<string, string | null>)[k.replace('Date', 'Time')] ?? null;
      return `${DATE_LABEL[k]} ${was ? `${dayInline(was, day.today)} → ` : ''}${dayInline(v as string, day.today)}${time ? ` ${timeLabel(time)}` : ''}`;
    });
  return (
    <li className="cal-q">
      <p><b>{quote(event?.title ?? 'An appointment')}</b> moved{event ? ` to ${eventWhen(event, day.tz, day.today)}` : ''}. Move <button className="link" onClick={() => openTask(task.id)}>{task.title}</button> with it{changes.length ? ` (${changes.join(', ')})` : ''}?</p>
      <div className="cal-actions">
        <Button variant="sm" onClick={() => act.cal.decide(link, 'move', `Moved ${quote(task.title)} with ${quote(event?.title ?? 'the appointment')}`)}>Move it</Button>
        <Button variant="sm ghost" onClick={() => act.cal.decide(link, 'leave', `Left ${quote(task.title)} where it was`)}>Leave it</Button>
      </div>
    </li>
  );
}

// ── a day's capacity ──

/** What a day holds: known time (blocks) apart from estimated work, the tasks with no estimate counted but never sized, and offers to make room. */
export function CapacityCard({ date, cap, compact = false }: { date: CivilDate; cap: DayCapacity; compact?: boolean }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const scale = Math.max(cap.availableMin, cap.blockedMin + cap.estimatedMin, 1);
  const pct = (n: number) => `${Math.min(100, (n / scale) * 100).toFixed(1)}%`;
  const dayTasks = useMemo(() => tasksForDay(liveTasks(data), date), [data, date]);
  const suggestions = useMemo(() => (cap.overloaded ? suggestMoves(cap, dayTasks, (d) => capacityFor(data, d, day.tz)) : []), [cap, dayTasks, data, day.tz]);
  const findTime = useMemo(() => {
    const blocked = new Set([...data.blocks.values()].filter((b) => !b.deletedAt).map((b) => String(canon(data, b.taskId))));
    const nowMin = date === day.today ? Number(day.time.slice(0, 2)) * 60 + Number(day.time.slice(3)) : 0;
    let spans = cap;
    const out: { t: Task; start: string; end: string }[] = [];
    for (const t of dayTasks) {
      if (!t.estimateMin || blocked.has(String(canon(data, t.id))) || out.length >= 3) continue;
      const need = Math.max(15, t.estimateMin - Math.round(t.trackedMin));
      const slot = findSlot(spans, need, nowMin);
      if (!slot) continue;
      const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      out.push({ t, start: at(date, hh(slot[0]), day.tz), end: at(date, hh(slot[1]), day.tz) });
      spans = { openSpans: spans.openSpans.flatMap(([a, b]): [number, number][] => (slot[1] <= a || slot[0] >= b ? [[a, b]] : [...(a < slot[0] ? [[a, slot[0]] as [number, number]] : []), ...(slot[1] < b ? [[slot[1], b] as [number, number]] : [])])) } as DayCapacity;
    }
    return out;
  }, [cap, dayTasks, data, date, day.tz, day.today, day.time]);

  const left = date === day.today ? ' left today' : '';
  const line = cap.overloaded ? `About ${minutesLabel(-cap.freeMin)} more than your free time${left}` : cap.availableMin === 0 && !cap.blockedMin && !cap.estimatedMin ? 'No working hours set for this day' : `${minutesLabel(Math.max(0, cap.freeMin))} still free${left}`;
  return (
    <div className={`cal-cap ${cap.overloaded ? 'over' : ''} ${compact ? 'compact' : ''}`}>
      <div className="cal-cap-head"><b>{line}</b></div>
      <div className="cal-cap-bar" role="img" aria-label={`Free time ${minutesLabel(cap.availableMin)}; blocked ${minutesLabel(cap.blockedMin)}; estimated ${minutesLabel(cap.estimatedMin)}`}>
        <i className="known" style={{ width: pct(cap.blockedMin) }} />
        <i className="est" style={{ width: pct(cap.estimatedMin) }} />
      </div>
      <dl className="cal-cap-nums">
        <div><dt>Free time</dt><dd>{minutesLabel(cap.availableMin)}</dd></div>
        <div><dt><span className="sw known" />Blocked</dt><dd>{minutesLabel(cap.blockedMin)}</dd></div>
        <div><dt><span className="sw est" />Estimated</dt><dd>{minutesLabel(cap.estimatedMin)}</dd></div>
      </dl>
      {!compact && (
        <>
          <p className="cal-help">Blocked is time you’ve set aside (known). Estimated is what tasks for this day still need (a guess). Free time is your hours less protected time and busy events, with buffers.</p>
          {cap.unestimated.length > 0 && <p className="cal-help">{plural(cap.unestimated.length, 'task')} with no estimate {cap.unestimated.length === 1 ? 'isn’t' : 'aren’t'} counted: {cap.unestimated.slice(0, 3).map((t) => quote(t.title)).join(', ')}{cap.unestimated.length > 3 ? '…' : ''}. Add an estimate to count {cap.unestimated.length === 1 ? 'it' : 'them'}.</p>}
          {cap.conflicts.length > 0 && (
            <ul className="cal-conflicts">
              {cap.conflicts.slice(0, 5).map((c, i) => (
                <li key={i}><AlertTriangle aria-hidden />{c.kind === 'block_over_event' ? `The block for ${quote(blockTitle(data, c.block))} overlaps ${quote(c.event.title)}` : c.kind === 'block_outside_hours' ? `The block for ${quote(blockTitle(data, c.block))} is outside your hours` : `${quote(c.a.title)} and ${quote(c.b.title)} overlap`}</li>
              ))}
            </ul>
          )}
          {suggestions.length > 0 && (
            <Offer title="To make room, you could move">
              {suggestions.map((s) => (
                <li key={String(s.task.id)}><span>{quote(s.task.title)} ({minutesLabel(s.minutes)}) to {dayInline(s.to, day.today)}</span>
                  <Button variant="sm" onClick={() => act.schedule([s.task], s.to, s.task.scheduledTime, `Moved to ${dayInline(s.to, day.today)}`)}>Move it</Button></li>
              ))}
            </Offer>
          )}
          {findTime.length > 0 && (
            <Offer title="Open time for tasks planned this day">
              {findTime.map((f) => (
                <li key={String(f.t.id)}><span>{quote(f.t.title)}: {timeLabel(local(f.start, day.tz).time)} – {timeLabel(local(f.end, day.tz).time)}</span>
                  <Button variant="sm" onClick={() => act.cal.block(f.t.id, f.t.title, f.start, f.end)}>Block it</Button></li>
              ))}
            </Offer>
          )}
        </>
      )}
    </div>
  );
}
const blockTitle = (data: ReturnType<typeof useData>, b: TimeBlock) => find(data, data.tasks, b.taskId)?.title ?? 'a task';

function Offer({ title, children }: { title: string; children: ReactNode }) {
  return <div className="cal-offer"><b>{title}</b><ul>{children}</ul></div>;
}

