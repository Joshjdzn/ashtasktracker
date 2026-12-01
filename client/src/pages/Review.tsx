// End of day: a quick, optional look back. What you got done; what's still
// open, decided one at a time or several together (tomorrow, a day, someday,
// hand it to someone, cancel, or leave it); routines that weren't done (already
// recorded, nothing owed, so no backlog); replies and promises outstanding; and
// up to three priorities for tomorrow. Nothing moves unless you choose it:
// unfinished tasks are never carried to tomorrow behind your back.

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Ban, CalendarDays, Check, Moon, Sofa, Star, Sunrise, UserPlus } from 'lucide-react';
import { addDays } from '../../../shared/time/civil';
import { derive } from '../../../shared/tasks/state';
import { TERMINAL, type Ref, type Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { TomorrowCalendar } from '../components/DayCalendar';
import { occState, useAgenda } from '../store/routines';
import { liveTasks, peopleList } from '../store/select';
import { DatePanel } from '../components/DatePanel';
import { OccRow } from '../components/Occurrences';
import { Picker } from '../components/Picker';
import { Popover, usePopover } from '../components/Popover';
import { Rows } from '../components/Lists';
import { Button, Dialog, Field, PageHead, Panel } from '../components/ui';
import { dayInline, dayLabel, longDate } from '../format';

const isOpen = (t: Task) => !TERMINAL.has(t.status) && t.status !== 'someday';

export function ReviewPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const navigate = useNavigate();
  const tomorrow = addDays(day.today, 1);

  // what was open for today when you started: decisions keep each row in view, showing what you chose
  const [openIds] = useState(() => liveTasks(data).filter((t) => {
    if (!isOpen(t) || t.status === 'waiting') return false;
    const d = derive(t, day);
    return d.inToday || d.overdue || d.dueToday || d.carriedOver;
  }).map((t) => String(t.id)));
  const [decided, setDecided] = useState<Map<string, string>>(new Map());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [delegating, setDelegating] = useState<Task[] | null>(null);
  const open = openIds.map((id) => find(data, data.tasks, /^\d+$/.test(id) ? Number(id) : (id as Ref))).filter((t): t is Task => !!t && !t.deletedAt);
  const note = (tasks: Task[], what: string) => setDecided((m) => { const n = new Map(m); for (const t of tasks) n.set(String(t.id), what); return n; });

  const decide = {
    tomorrow: (ts: Task[]) => { act.schedule(ts, tomorrow, null, 'Moved to tomorrow'); note(ts, 'Tomorrow'); },
    day: (ts: Task[], date: string) => { act.schedule(ts, date, null); note(ts, dayLabel(date, day.today)); },
    someday: (ts: Task[]) => { act.setStatus(ts, 'someday', `Moved ${ts.length === 1 ? `“${ts[0]!.title}”` : `${ts.length} tasks`} to Someday`); note(ts, 'Someday'); },
    cancel: (ts: Task[]) => { act.setStatus(ts, 'canceled', `Cancelled ${ts.length === 1 ? `“${ts[0]!.title}”` : `${ts.length} tasks`}`); note(ts, 'Cancelled'); },
    done: (ts: Task[]) => { act.completeMany(ts); note(ts, 'Done'); },
  };
  const selected = open.filter((t) => picked.has(String(t.id)));
  const clearPick = () => setPicked(new Set());

  const doneToday = useMemo(() => liveTasks(data).filter((t) => t.status === 'done' && t.completedAt
    && new Date(t.completedAt).toLocaleDateString('en-CA', { timeZone: day.tz }) >= day.today && Date.parse(t.completedAt) <= day.now.getTime())
    .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!)), [data, day]);
  const routines = useAgenda(day.today, day.today, { owed: true });
  const routinesDone = routines.filter((o) => ['done', 'late'].includes(occState(o.task, day.now)));
  const notDone = routines.filter((o) => o.task.status === 'missed' || occState(o.task, day.now) === 'overdue');
  const stillOpen = routines.filter((o) => ['now', 'later'].includes(occState(o.task, day.now)));
  const missed = notDone.filter((o) => o.task.status === 'missed');
  const carried = notDone.filter((o) => o.task.status !== 'missed');

  const owed = useMemo(() => liveTasks(data).filter((t) => isOpen(t) && (t.channel || t.people.some((p) => (p.role === 'promised_to' || p.role === 'requester') && !sameRef(data, p.personId, day.selfId))))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [data, day.selfId]);

  const current = data.settings.priorities?.date === tomorrow ? data.settings.priorities.refs.map(String) : [];
  const [stars, setStars] = useState<string[]>(current);
  const candidates = useMemo(() => {
    const list = liveTasks(data).filter((t) => isOpen(t) && t.status !== 'waiting' && (t.scheduledDate === tomorrow || (t.deadlineDate && t.deadlineDate <= addDays(day.today, 3))
      || openIds.includes(String(t.id)) || stars.includes(String(t.id)) || t.priority === 'urgent' || t.priority === 'high'));
    // what you've picked, then what you just moved in this review, then the rest of today's, then by deadline
    // (so on a busy tomorrow, the one you just moved isn't cut off the list)
    const rank = (t: Task) => (stars.includes(String(t.id)) ? 0 : decided.has(String(t.id)) ? 1 : openIds.includes(String(t.id)) ? 2 : 3);
    return list.sort((a, b) => rank(a) - rank(b) || (a.deadlineDate ?? '9').localeCompare(b.deadlineDate ?? '9')).slice(0, 12);
  }, [data, tomorrow, day.today, openIds, stars, decided]);
  const star = (t: Task) => setStars((s) => (s.includes(String(t.id)) ? s.filter((x) => x !== String(t.id)) : s.length >= 3 ? s : [...s, String(t.id)]));

  return (
    <>
      <PageHead title="Your day" sub={`${longDate(day.today)}. A quick look back; nothing changes unless you choose it.`} tools={<Link className="btn sm ghost" to="/review/week">Weekly review</Link>} />
      <div className="review">
        <Panel title={doneToday.length + routinesDone.length ? 'What you got done' : 'Done today'}>
          {doneToday.length + routinesDone.length === 0 ? <p className="muted">Nothing ticked off today, and that’s fine. Some days are like that.</p> : (
            <>
              <div className="kpis">
                <div><b className="tnum">{doneToday.length}</b><span>{doneToday.length === 1 ? 'task' : 'tasks'}</span></div>
                <div><b className="tnum">{routinesDone.length}/{routines.length}</b><span>routines</span></div>
              </div>
              {doneToday.length > 0 && <Rows tasks={doneToday.slice(0, 8)} day={day} opts={{ hideDate: true }} />}
            </>
          )}
        </Panel>

        <Panel title="Still open" sub={open.length ? 'Decide each one, or select several. Anything you leave stays where it is.' : undefined}>
          {open.length === 0 ? <p className="muted">Nothing left open for today.</p> : (
            <>
              {selected.length > 0 && (
                <div className="review-bulk" role="toolbar" aria-label={`${selected.length} selected`}>
                  <b className="tnum">{selected.length} selected</b>
                  <Button variant="sm" icon={<Sunrise aria-hidden />} onClick={() => { decide.tomorrow(selected); clearPick(); }}>Tomorrow</Button>
                  <Button variant="sm" icon={<Sofa aria-hidden />} onClick={() => { decide.someday(selected); clearPick(); }}>Someday</Button>
                  <Button variant="sm" icon={<UserPlus aria-hidden />} onClick={() => setDelegating(selected)}>Hand off</Button>
                  <Button variant="sm danger" icon={<Ban aria-hidden />} onClick={() => { decide.cancel(selected); clearPick(); }}>Cancel</Button>
                  <Button variant="sm ghost" onClick={clearPick}>Clear</Button>
                </div>
              )}
              <ul className="review-list">
                {open.map((t) => (
                  <ReviewRow key={String(t.id)} t={t} picked={picked.has(String(t.id))} outcome={decided.get(String(t.id)) ?? (TERMINAL.has(t.status) ? 'Done' : undefined)}
                    onPick={() => setPicked((s) => { const n = new Set(s); if (n.has(String(t.id))) n.delete(String(t.id)); else n.add(String(t.id)); return n; })}
                    decide={decide} onDelegate={() => setDelegating([t])} />
                ))}
              </ul>
            </>
          )}
        </Panel>

        <Panel title="Routines" sub="Nothing here is owed: what wasn’t done in its window is recorded in its history, not added to tomorrow.">
          {routines.length === 0 ? <p className="muted">No routines today.</p> : (
            <div className="stack s3">
              <p>{routinesDone.length} of {routines.length} done{missed.length ? `; ${missed.length} not done in ${missed.length === 1 ? 'its window' : 'their windows'} (${[...new Set(missed.map((o) => o.task.title))].join(', ')}).` : '.'}</p>
              {carried.length > 0 && <><h3 className="sub-title">Kept until done</h3><div className="trows" role="list">{carried.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div></>}
              {stillOpen.length > 0 && <><h3 className="sub-title">Still open tonight</h3><div className="trows" role="list">{stillOpen.map((o) => <OccRow key={`${String(o.routine.id)}|${o.task.occurrenceKey!}`} o={o} />)}</div></>}
            </div>
          )}
        </Panel>

        <Panel title="Replies and promises" sub={owed.length ? 'Still outstanding, oldest first.' : undefined}>
          {owed.length === 0 ? <p className="muted">Nothing owed to anyone.</p> : <Rows tasks={owed.slice(0, 8)} day={day} />}
          {owed.length > 8 && <Link className="link small" to="/communications">All {owed.length}</Link>}
        </Panel>

        <TomorrowCalendar />

        <Panel title="Tomorrow’s priorities" sub="Pick up to three. They’ll be at the top of Today tomorrow.">
          <ul className="review-list stars">
            {candidates.map((t) => {
              const on = stars.includes(String(t.id));
              return (
                <li key={String(t.id)}>
                  <button className={`star-btn ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => star(t)} disabled={!on && stars.length >= 3} aria-label={`${on ? 'Unpick' : 'Pick'} ${t.title}`}><Star aria-hidden /></button>
                  <span className="rv-title">{t.title}</span>
                  <span className="dim small">{t.scheduledDate === tomorrow ? 'tomorrow' : t.deadlineDate ? `due ${dayInline(t.deadlineDate, day.today)}` : ''}</span>
                </li>
              );
            })}
          </ul>
          {candidates.length === 0 && <p className="muted">Nothing planned yet for tomorrow.</p>}
        </Panel>

        <div className="form-actions sticky-actions">
          <Link className="btn ghost" to="/">Not now</Link>
          <Button variant="primary" icon={<Moon aria-hidden />} onClick={() => {
            if (stars.join() !== current.join()) act.setPriorities(tomorrow, stars.map((s) => (/^\d+$/.test(s) ? Number(s) : (s as Ref))));
            act.finishReview(day.today);
            void navigate('/');
          }}>That’s my day</Button>
        </div>
      </div>
      <DelegateDialog tasks={delegating} onClose={() => setDelegating(null)} onDone={(ts, who) => { note(ts, `With ${who}`); clearPick(); }} />
    </>
  );
}

type Decide = { tomorrow: (t: Task[]) => void; day: (t: Task[], d: string) => void; someday: (t: Task[]) => void; cancel: (t: Task[]) => void; done: (t: Task[]) => void };

function ReviewRow({ t, picked, outcome, onPick, decide, onDelegate }: { t: Task; picked: boolean; outcome?: string; onPick: () => void; decide: Decide; onDelegate: () => void }) {
  const day = useDay();
  const pick = usePopover();
  const d = derive(t, day);
  const why = d.overdue ? 'Overdue' : d.dueToday ? 'Due today' : d.carriedOver ? `Since ${dayLabel(t.scheduledDate!, day.today)}` : 'Today';
  return (
    <li className={`review-row ${outcome ? 'decided' : ''}`}>
      <label className="rv-pick"><input type="checkbox" checked={picked} onChange={onPick} disabled={!!outcome} aria-label={`Select ${t.title}`} /></label>
      <span className="rv-main"><span className="rv-title">{t.title}</span><span className={`mchip ${d.overdue ? 'red' : 'plain'}`}>{why}</span></span>
      {outcome ? <span className="mchip mint rv-outcome"><Check aria-hidden />{outcome}</span> : (
        <span className="rv-actions">
          <button className="btn sm" onClick={() => decide.tomorrow([t])}><Sunrise aria-hidden />Tomorrow</button>
          <button ref={pick.anchor} className="btn sm ghost" onClick={pick.toggle} aria-label={`Pick a day for ${t.title}`}><CalendarDays aria-hidden /></button>
          <button className="btn sm ghost" onClick={() => decide.someday([t])} aria-label={`Someday: ${t.title}`}><Sofa aria-hidden /></button>
          <button className="btn sm ghost" onClick={onDelegate} aria-label={`Hand off ${t.title}`}><UserPlus aria-hidden /></button>
          <button className="btn sm ghost" onClick={() => decide.cancel([t])} aria-label={`Cancel ${t.title}`}><Ban aria-hidden /></button>
          <button className="btn sm ghost" onClick={() => decide.done([t])} aria-label={`Done: ${t.title}`}><Check aria-hidden /></button>
          <Popover anchor={pick.anchor} open={pick.open} onClose={pick.hide} label="Pick a day" width={330}>
            <DatePanel kind="scheduled" withTime={false} value={null} onPick={(v) => { pick.hide(); decide.day([t], v.date); }} />
          </Popover>
        </span>
      )}
    </li>
  );
}

/** Hand tasks to someone: they're doing it, it waits on them, and you follow up on a day. */
export function DelegateDialog({ tasks, onClose, onDone }: { tasks: Task[] | null; onClose: () => void; onDone?: (tasks: Task[], who: string) => void }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [who, setWho] = useState<{ id: Ref; name: string } | null>(null);
  const [follow, setFollow] = useState(addDays(day.today, 2));
  const people = peopleList(data).filter((p) => !p.isSelf);
  const close = () => { setWho(null); onClose(); };
  return (
    <Dialog open={!!tasks} onClose={close} title={tasks && tasks.length > 1 ? `Hand off ${tasks.length} tasks` : 'Hand it off'} sub="They’ll be doing it. It moves to Waiting On, and you’re reminded to follow up."
      footer={<><Button onClick={close}>Cancel</Button><Button variant="primary" disabled={!who} onClick={() => {
        if (!tasks || !who) return;
        act.delegate(tasks, who.id, follow || null);
        onDone?.(tasks, who.name);
        close();
      }}>Hand off{who ? ` to ${who.name}` : ''}</Button></>}>
      {who ? <p className="row-flex"><b>{who.name}</b><button className="link small" onClick={() => setWho(null)}>Change</button></p> : (
        <Picker placeholder="Who’s doing it?" options={people.map((p) => ({ id: String(p.id), label: p.name }))}
          onPick={(id) => { const p = people.find((x) => String(x.id) === id); if (p) setWho({ id: p.id, name: p.name }); }}
          onCreate={(name) => setWho({ id: act.person.create(name), name })} createLabel={(n) => `Add ${n}`} />
      )}
      <Field label="Follow up on" htmlFor="dg-follow" optional>
        <input id="dg-follow" className="input" type="date" value={follow} min={day.today} onChange={(e) => setFollow(e.target.value)} />
      </Field>
    </Dialog>
  );
}
