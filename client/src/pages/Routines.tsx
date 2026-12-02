// Routines: every repeating responsibility in one place. The list shows each
// routine's schedule in words, what's next and its last few occurrences; a
// routine's page has how it works, what's coming (do one early from there),
// exceptions and pauses, and its history (done, done late, skipped, not done in
// its window), which a schedule change never rewrites.

import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarOff, MoreHorizontal, Pause, Pencil, Play, Plane, Plus, Repeat, Trash2 } from 'lucide-react';
import { describe, measurePhrase, shortDate } from '../../../shared/recurrence/describe';
import { parseRecurrence } from '../../../shared/recurrence/parse';
import { POLICY_HELP, POLICY_LABEL, type RuleSpec } from '../../../shared/recurrence/rule';
import { plan } from '../../../shared/recurrence/plan';
import { versionsOf } from '../../../shared/recurrence/agenda';
import { addDays } from '../../../shared/time/civil';
import { CHANNEL_LABEL, OPEN_ENDED, isLocalRef, type Ref, type Routine, type RoutinePause, type Task } from '../../../shared/tasks/model';
import { api } from '../api';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { awayPause, CLOSED, ctxOfDay, groupOf, type Occ, occState, pausedBy, scheduleOf, useAgenda } from '../store/routines';
import { groupList, pauseList, routineList, rowsByRoutine } from '../store/select';
import { ChannelIcon, OccRow, StateChip } from '../components/Occurrences';
import { Button, Dialog, Empty, Field, PageHead, Panel } from '../components/ui';
import { Menu, Popover, usePopover } from '../components/Popover';
import { dayLabel, shortDay, timeLabel, whenLabel } from '../format';

// ── the list ──────────────────────────────────────────────────────────────

export function RoutinesPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [awayOpen, setAwayOpen] = useState(false);
  const routines = routineList(data);
  const groups = groupList(data);
  const away = awayPause(data, day.today);
  const coming = useAgenda(day.today, addDays(day.today, 62));
  const nextOf = useMemo(() => {
    const m = new Map<string, Occ>();
    for (const o of coming) if (!CLOSED.has(occState(o.task, day.now)) && !m.has(String(o.routine.id))) m.set(String(o.routine.id), o);
    return m;
  }, [coming, day.now]);
  const active = routines.filter((r) => r.status === 'active');
  const ended = routines.filter((r) => r.status === 'ended');
  const sections = [
    ...groups.map((g) => ({ key: String(g.id), title: g.name, list: active.filter((r) => sameRef(data, r.groupId, g.id)) })),
    { key: 'none', title: groups.length ? 'Other routines' : 'Your routines', list: active.filter((r) => !groupOf(data, r)) },
  ].filter((s) => s.list.length);

  return (
    <>
      <PageHead title="Routines" sub="What repeats, when, and what happens if one is missed."
        tools={<><Button icon={<Plane aria-hidden />} onClick={() => setAwayOpen(true)}>{away ? 'Away Mode' : 'Going away?'}</Button><Link className="btn primary" to="/routines/new"><Plus aria-hidden />New routine</Link></>} />
      <div className="stack s4">
        {away && (
          <div className="nudge away-nudge">
            <Plane aria-hidden />
            <span>Away Mode {away.startsOn > day.today ? `from ${shortDay(away.startsOn)}` : 'is on'}{away.endsOn === OPEN_ENDED ? ' until you’re back' : ` until ${shortDay(away.endsOn)}`}. Routines are paused{away.exceptRoutines.length ? `, except ${away.exceptRoutines.length} you kept going` : ''}; nothing is owed for those days.</span>
            <Button variant="sm" onClick={() => act.pause.resume(away, day.today, addDays(day.today, -1), 'your routines')}>I’m back</Button>
          </div>
        )}
        {routines.length === 0 && <StartHere />}
        {sections.map((s) => (
          <Panel key={s.key} title={s.title} className="tight-panel">
            <ul className="rlist">{s.list.map((r) => <li key={String(r.id)}><RoutineLine r={r} next={nextOf.get(String(r.id))} /></li>)}</ul>
          </Panel>
        ))}
        {ended.length > 0 && (
          <Panel title="Ended" sub="Their history is kept. Start one again from its page." className="tight-panel">
            <ul className="rlist">{ended.map((r) => <li key={String(r.id)}><RoutineLine r={r} /></li>)}</ul>
          </Panel>
        )}
      </div>
      <AwayDialog open={awayOpen} onClose={() => setAwayOpen(false)} current={away} />
    </>
  );
}

function StartHere() {
  return (
    <div className="panel">
      <Empty icon={<Repeat aria-hidden />} title="No routines yet">
        A routine is anything you do again and again: checking your messages twice a day, the bins on Wednesday, rent on the 1st, the gym three times a week.
      </Empty>
      <div className="preset-grid">
        {PRESET_STARTS.map((p) => <Link key={p.preset} className="preset-card" to={`/routines/new?preset=${p.preset}`}><b>{p.title}</b><span className="dim small">{p.sub}</span></Link>)}
      </div>
    </div>
  );
}

export const PRESET_STARTS = [
  { preset: 'communication', title: 'Messages', sub: 'Every day at 10 AM and 10 PM' },
  { preset: 'chore', title: 'A chore', sub: 'Every Saturday, kept until done' },
  { preset: 'bill', title: 'A bill', sub: 'Monthly, each one kept until paid' },
  { preset: 'habit', title: 'A habit or goal', sub: '3 times a week, any days' },
  { preset: 'maintenance', title: 'Maintenance', sub: 'Every 3 months after the last' },
  { preset: 'work', title: 'Work', sub: 'Every Friday' },
] as const;

function RoutineLine({ r, next }: { r: Routine; next?: Occ }) {
  const data = useData();
  const day = useDay();
  const s = scheduleOf(r, day.today);
  const paused = pausedBy(data, r, day.today);
  const rows = rowsByRoutine(data).get(String(r.id)) ?? [];
  const recent = rows.filter((t) => !t.deletedAt && CLOSED.has(occState(t, day.now)) && t.status !== 'canceled').sort((a, b) => (b.windowStart ?? '').localeCompare(a.windowStart ?? '')).slice(0, 7).reverse();
  return (
    <Link className="rline" to={`/routines/${String(r.id)}`}>
      <span className="r-ic"><ChannelIcon channel={r.channel} /></span>
      <span className="r-main">
        <b>{r.title}</b>
        <span className="dim small">{s ? describe(s) : 'No schedule'}</span>
      </span>
      <span className="r-side">
        {r.status === 'ended' ? <span className="mchip plain">Ended</span>
          : paused ? <span className="mchip lavender"><Pause aria-hidden />Paused{paused.endsOn === OPEN_ENDED ? '' : ` until ${shortDay(paused.endsOn)}`}</span>
          : next ? <span className="small muted">Next: {nextText(next.task, day.today, day.now)}</span> : null}
        {recent.length > 0 && <Dots rows={recent} />}
      </span>
    </Link>
  );
}

function nextText(t: Task, today: string, now: Date): string {
  if (t.windowStart && Date.parse(t.windowStart) <= now.getTime()) return t.slotLabel ? `${t.slotLabel.toLowerCase()}, now` : 'now';
  const date = t.occurrenceKey?.startsWith('g:') ? t.occurrenceKey.slice(2) : t.scheduledDate ?? today;
  return whenLabel(date, t.scheduledTime, today).replace(/^(Today|Tomorrow|Yesterday)\b/, (w) => w.toLowerCase());
}

/** The last few occurrences as dots: filled done, ringed skipped, faint not done in its window. Not a score. */
function Dots({ rows }: { rows: Task[] }) {
  return (
    <span className="hdots" role="img" aria-label={`Last ${rows.length}: ${rows.filter((t) => t.status === 'done').length} done`}>
      {rows.map((t) => <i key={String(t.id)} className={t.status === 'done' ? 'on' : t.status === 'skipped' ? 'skip' : ''} />)}
    </span>
  );
}

// ── one routine ───────────────────────────────────────────────────────────

export function RoutinePage() {
  const { id = '' } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const navigate = useNavigate();
  const menu = usePopover();
  const [pausing, setPausing] = useState(false);
  const [excepting, setExcepting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ref: Ref = /^\d+$/.test(id) ? Number(id) : (id as `k:${string}`);
  const r = find(data, data.routines, ref);
  const coming = useAgenda(day.today, addDays(day.today, 62));
  if (!r || r.deletedAt) return <Empty title="That routine isn’t here" action={<Link className="btn" to="/routines">All routines</Link>}>It may have been deleted.</Empty>;
  const s = scheduleOf(r, day.today);
  const group = groupOf(data, r);
  const paused = pausedBy(data, r, day.today);
  const own = pauseList(data).filter((p) => p.routineId != null && sameRef(data, p.routineId, r.id) && p.endsOn >= day.today);
  const exceptions = r.rules.filter((v) => v.layer === 'override' && (v.effectiveUntil ?? '') > day.today);
  const next = coming.filter((o) => sameRef(data, o.routine.id, r.id) && !CLOSED.has(occState(o.task, day.now))).slice(0, 6);

  return (
    <>
      <PageHead crumbs={<><Link to="/routines">Routines</Link>{group && <><span aria-hidden>›</span><span>{group.name}</span></>}</>}
        title={r.title} sub={s ? describe(s) : 'No schedule'}
        tools={<>
          <Link className="btn" to={`/routines/${id}/edit`}><Pencil aria-hidden />Edit</Link>
          {r.status === 'active' && (paused && paused.routineId != null
            ? <Button icon={<Play aria-hidden />} onClick={() => act.pause.resume(paused, day.today, addDays(day.today, -1), `“${r.title}”`)}>Resume</Button>
            : <Button icon={<Pause aria-hidden />} onClick={() => setPausing(true)}>Pause</Button>)}
          <button ref={menu.anchor} className="icon-btn" aria-label="More" aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}><MoreHorizontal aria-hidden /></button>
          <Popover anchor={menu.anchor} open={menu.open} onClose={menu.hide} label="More for this routine" width={260}>
            <Menu close={menu.hide} items={[
              { label: 'Add an exception', icon: <CalendarOff aria-hidden />, run: () => setExcepting(true) },
              r.status === 'active' ? { label: 'End this routine', icon: <Pause aria-hidden />, run: () => act.routine.end(r) } : { label: 'Start it again', icon: <Play aria-hidden />, run: () => act.routine.restart(r) },
              null,
              { label: 'Delete…', icon: <Trash2 aria-hidden />, danger: true, run: () => setDeleting(true) },
            ]} />
          </Popover>
        </>} />
      <div className="detail-grid">
        <div className="stack s4">
          {r.status === 'ended' && <div className="nudge"><Pause aria-hidden />This routine has ended. Its history is below. <Button variant="sm" onClick={() => act.routine.restart(r)}>Start it again</Button></div>}
          {paused && r.status === 'active' && (
            <div className="nudge"><Pause aria-hidden />Paused {paused.endsOn === OPEN_ENDED ? 'until you resume' : `until ${shortDay(paused.endsOn)}`}{paused.routineId == null ? paused.groupId == null ? ' (Away Mode)' : ' (its group)' : ''}. Nothing is owed for paused days.</div>
          )}
          <Panel title="Coming up" sub={next.length ? 'Done one early? Tick it here; it counts for its own day.' : undefined}>
            {next.length ? <div className="trows" role="list">{next.map((o) => <OccRow key={o.task.occurrenceKey!} o={o} showDay />)}</div>
              : <p className="muted">{r.status === 'ended' ? 'Nothing: it has ended.' : paused ? 'Nothing while it’s paused.' : 'Nothing in the next two months.'}</p>}
          </Panel>
          <History r={r} />
        </div>
        <div className="stack s4">
          <Panel title="How it works">
            <dl className="facts">
              <dt>Schedule</dt><dd>{s ? describe(s) : '—'}{s?.endDate ? `, until ${shortDate(s.endDate)}` : ''}{s?.count ? `, ${s.count} times` : ''}</dd>
              {s && s.times.length > 0 && <><dt>Windows</dt><dd>{windowsText(s)}</dd></>}
              {s && s.measure !== 'check' && <><dt>Counts</dt><dd>{measurePhrase(s)}</dd></>}
              <dt>If missed</dt><dd><b>{POLICY_LABEL[r.missedPolicy]}.</b> {POLICY_HELP[r.missedPolicy]}{s?.graceMin ? ` After the window closes you have ${s.graceMin} minutes’ grace (done then counts as late).` : ''}</dd>
              <dt>Importance</dt><dd>{r.necessity === 'must' ? 'Must do' : 'Optional'}</dd>
              {group && <><dt>Group</dt><dd>{group.name}</dd></>}
              {r.channel && <><dt>Channel</dt><dd>{CHANNEL_LABEL[r.channel]}. Ticking it never completes your {CHANNEL_LABEL[r.channel]} replies: those stay tasks of their own.</dd></>}
              {s?.tz && <><dt>Time zone</dt><dd>Stays on {s.tz} time when you travel</dd></>}
            </dl>
          </Panel>
          <Panel title="Exceptions and pauses" tools={<Button variant="sm" icon={<CalendarOff aria-hidden />} onClick={() => setExcepting(true)}>Add</Button>}>
            {exceptions.length + own.length === 0 ? <p className="muted small">None. For a holiday week or a different schedule for a while, add an exception; to stop for a while, pause it.</p> : (
              <ul className="plain-list">
                {exceptions.map((v) => (
                  <li key={String(v.id)}><span><b>{shortDay(v.effectiveFrom)} – {shortDay(addDays(v.effectiveUntil!, -1))}</b><span className="dim small"> {describe(v.spec)}</span></span>
                    <Button variant="sm ghost" onClick={() => act.routine.removeException(r, v.id)}>Remove</Button></li>
                ))}
                {own.map((p) => (
                  <li key={String(p.id)}><span><b>Paused {p.startsOn > day.today ? `from ${shortDay(p.startsOn)} ` : ''}{p.endsOn === OPEN_ENDED ? 'until you resume' : `until ${shortDay(p.endsOn)}`}</b>{p.reason && <span className="dim small"> {p.reason}</span>}</span>
                    <Button variant="sm ghost" onClick={() => act.pause.resume(p, day.today, addDays(day.today, -1), `“${r.title}”`)}>{p.startsOn > day.today ? 'Cancel' : 'Resume'}</Button></li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      <PauseDialog open={pausing} onClose={() => setPausing(false)} onPause={(from, until, reason) => { act.routine.pause(r, until, from, reason); setPausing(false); }} />
      <ExceptionDialog open={excepting} onClose={() => setExcepting(false)} r={r} />
      <Dialog open={deleting} onClose={() => setDeleting(false)} title={`Delete “${r.title}”?`}
        footer={<><Button onClick={() => setDeleting(false)}>Keep it</Button><Button variant="danger" onClick={() => { act.routine.remove(r); navigate('/routines'); }}>Delete</Button></>}>
        <p className="muted">Its open occurrences go too. To stop it but keep its history in view, <button className="link" onClick={() => { act.routine.end(r); setDeleting(false); }}>end it</button> instead. Either can be undone.</p>
      </Dialog>
    </>
  );
}

function windowsText(s: RuleSpec): string {
  const sorted = [...s.times].sort((a, b) => a.at.localeCompare(b.at));
  return sorted.map((t, i) => `${t.label ? `${t.label}: ` : ''}${timeLabel(t.at)}${t.after ? ` to ${timeLabel(addMinutes(t.at, t.after))}` : i < sorted.length - 1 ? ' until the next one' : ' until your day ends'}`).join('; ');
}
const addMinutes = (hhmm: string, n: number) => { const [h, m] = hhmm.split(':').map(Number) as [number, number]; const x = (h * 60 + m + n) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };

/** What happened: this device's rows and, online, the server's last 90 days. Never rewritten by a schedule change. */
function History({ r }: { r: Routine }) {
  const data = useData();
  const day = useDay();
  const [more, setMore] = useState(false);
  const remote = useQuery({
    queryKey: ['routine-history', String(r.id)], enabled: !isLocalRef(r.id), staleTime: 60_000,
    queryFn: () => api<{ occurrences: Task[] }>(`/api/routines/${String(r.id)}/history?days=90`),
  });
  const rows = useMemo(() => {
    const m = new Map<string, Task>();
    for (const t of remote.data?.occurrences ?? []) m.set(t.occurrenceKey!, t);
    for (const t of rowsByRoutine(data).get(String(r.id)) ?? []) if (!t.deletedAt) m.set(t.occurrenceKey!, t);
    return [...m.values()].filter((t) => CLOSED.has(occState(t, day.now)) && t.status !== 'canceled').sort((a, b) => (b.windowStart ?? '').localeCompare(a.windowStart ?? ''));
  }, [remote.data, data, r.id, day.now]);
  const since = addDays(day.today, -30);
  const recent = rows.filter((t) => (t.scheduledDate ?? '') >= since);
  const count = (st: string) => recent.filter((t) => occState(t, day.now) === st).length;
  const shown = more ? rows : rows.slice(0, 12);
  return (
    <Panel title="History" sub={recent.length ? `Last 30 days: ${count('done') + count('late')} done${count('late') ? ` (${count('late')} late)` : ''}, ${count('skipped')} skipped, ${count('missed')} not done in their window.` : undefined}>
      {rows.length === 0 ? <p className="muted">Nothing yet. Each occurrence is recorded here once its window closes, done or not.</p> : (
        <>
          <ul className="hist-list">
            {shown.map((t) => (
              <li key={t.occurrenceKey!}>
                <span className="h-when">{dayLabel(t.occurrenceKey?.startsWith('g:') ? t.occurrenceKey.slice(2) : t.scheduledDate ?? day.today, day.today)}{t.slotLabel ? ` · ${t.slotLabel}` : t.scheduledTime ? ` · ${timeLabel(t.scheduledTime)}` : ''}</span>
                <span className="h-what"><StateChip t={t} now={day.now} zone={day.tz} />{t.measure !== 'check' && t.target ? <span className="dim small tnum">{t.progress} of {t.target}{t.unit ? ` ${t.unit}` : t.measure === 'duration' ? ' min' : ''}</span> : null}</span>
              </li>
            ))}
          </ul>
          {rows.length > 12 && !more && <Button variant="ghost sm" onClick={() => setMore(true)}>Show all {rows.length}</Button>}
        </>
      )}
      {remote.isError && <p className="dim small">Showing what this device has (the last two weeks). Older history loads when you’re online.</p>}
    </Panel>
  );
}

// ── dialogs ───────────────────────────────────────────────────────────────

function PauseDialog({ open, onClose, onPause }: { open: boolean; onClose: () => void; onPause: (from: string, until: string, reason: string) => void }) {
  const day = useDay();
  const [from, setFrom] = useState(day.today);
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  return (
    <Dialog open={open} onClose={onClose} title="Pause this routine" sub="Nothing is owed for paused days, and it picks up again on its own."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onPause(from, until || OPEN_ENDED, reason)}>Pause</Button></>}>
      <div className="fields g-2">
        <Field label="From" htmlFor="p-from"><input id="p-from" className="input" type="date" value={from} min={day.today} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Until" htmlFor="p-until" help="Leave empty to pause until you resume."><input id="p-until" className="input" type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      <Field label="Why" htmlFor="p-why" optional><input id="p-why" className="input" value={reason} maxLength={200} placeholder="e.g. Sick, on holiday" onChange={(e) => setReason(e.target.value)} /></Field>
    </Dialog>
  );
}

function ExceptionDialog({ open, onClose, r }: { open: boolean; onClose: () => void; r: Routine }) {
  const day = useDay();
  const act = useActions();
  const [from, setFrom] = useState(day.today);
  const [until, setUntil] = useState(addDays(day.today, 6));
  const [text, setText] = useState('');
  const base = scheduleOf(r, day.today);
  const parsed = text.trim() ? parseRecurrence(text, { today: from, now: day.time, weekStart: day.weekStart }, base ? { measure: base.measure, target: base.target, unit: base.unit, stretch: base.stretch } : {}) : null;
  const skip = !text.trim();
  const preview = useMemo(() => {
    if (!parsed?.ok) return [];
    const ctx = ctxOfDay(day);
    const versions = [...versionsOf(r), { layer: 'override' as const, effectiveFrom: from, effectiveUntil: addDays(until, 1), spec: { ...parsed.spec, startDate: from } }];
    return plan(versions, [], from, addDays(until, 1), ctx).slice(0, 8);
  }, [parsed, r, from, until, day]);
  const save = () => {
    // none at all on those days is a pause (nothing is owed for them); otherwise a different schedule for a while
    if (skip) act.routine.pause(r, until, from, 'An exception');
    else if (parsed?.ok) act.routine.exception(r, { ...parsed.spec, startDate: from }, from, addDays(until, 1));
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title="An exception" sub="A different schedule for some days, then the usual one comes back by itself."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!skip && !parsed?.ok} onClick={save}>{skip ? 'None on these days' : 'Add the exception'}</Button></>}>
      <div className="fields g-2">
        <Field label="From" htmlFor="x-from"><input id="x-from" className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Through" htmlFor="x-until"><input id="x-until" className="input" type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      <Field label="On those days" htmlFor="x-when" help={parsed ? (parsed.ok ? `Understood: ${describe(parsed.spec)}` : 'Try something like “every day at noon”.') : 'Leave empty for none at all on those days.'}>
        <input id="x-when" className="input" value={text} placeholder="e.g. every day at noon" onChange={(e) => setText(e.target.value)} />
      </Field>
      {preview.length > 0 && <ul className="preview-list">{preview.map((p) => <li key={p.slot.key}>{shortDay(p.slot.date)}{p.slot.time ? ` · ${timeLabel(p.slot.time)}` : ''}</li>)}</ul>}
    </Dialog>
  );
}

function AwayDialog({ open, onClose, current }: { open: boolean; onClose: () => void; current: RoutinePause | null }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const routines = routineList(data).filter((r) => r.status === 'active');
  const [from, setFrom] = useState(current?.startsOn ?? day.today);
  const [until, setUntil] = useState(current && current.endsOn !== OPEN_ENDED ? current.endsOn : '');
  const [keep, setKeep] = useState<Set<string>>(() => new Set(current ? current.exceptRoutines.map(String) : routines.filter((r) => r.preset === 'bill').map((r) => String(r.id))));
  const toggle = (id: string) => setKeep((k) => { const n = new Set(k); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const keepRefs = routines.filter((r) => keep.has(String(r.id))).map((r) => r.id);
  const save = () => {
    if (current) act.pause.update(current, { startsOn: from, endsOn: until || OPEN_ENDED, exceptRoutines: keepRefs });
    else act.pause.away(from, until || OPEN_ENDED, keepRefs);
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title="Away Mode" sub="Your routines pause while you’re away, so nothing piles up or counts as missed. Keep going the ones that can’t wait, like bills."
      footer={<>{current && <Button variant="danger" onClick={() => { act.pause.resume(current, day.today, addDays(day.today, -1), 'your routines'); onClose(); }}>I’m back</Button>}<Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>{current ? 'Save' : 'Turn on Away Mode'}</Button></>}>
      <div className="fields g-2">
        <Field label="From" htmlFor="a-from"><input id="a-from" className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Until" htmlFor="a-until" help="Empty: until you say you’re back."><input id="a-until" className="input" type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      {routines.length > 0 && (
        <fieldset className="keep-list">
          <legend>Keep these going</legend>
          {routines.map((r) => <label key={String(r.id)} className="check"><input type="checkbox" checked={keep.has(String(r.id))} onChange={() => toggle(String(r.id))} />{r.title}</label>)}
        </fieldset>
      )}
    </Dialog>
  );
}

