// Areas: the parts of life that never finish (Home, Health, Money, Work).
// An area's page is its dashboard: what good looks like, its projects (with
// what needs attention), its routines, its open tasks, what others owe you
// there, and what got done. An area can be reviewed every so often: when it's
// due, the page lists what to look at, and "Reviewed" starts the clock again.

import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, CalendarCheck, Folder, LayoutGrid, MoreHorizontal, Plus, Repeat, Trash2, TriangleAlert } from 'lucide-react';
import { TERMINAL, type Area, type Project, type Ref, type Task } from '../../../shared/tasks/model';
import { areaReviewDue, projectFlags } from '../../../shared/tasks/projects';
import { bucketOf } from '../../../shared/tasks/commitments';
import { addDays } from '../../../shared/time/civil';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { areaList, liveTasks, projectList, routineList, tasksByProject } from '../store/select';
import { Lane, Rows } from '../components/Lists';
import { Menu, Popover, usePopover } from '../components/Popover';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead } from '../components/ui';
import { dayInline, dayOfInstant } from '../format';
import { FLAG_SHORT, NameEdit, ProgressLine, flagText } from './Projects';

/** Ecosystem accents, in order: a new area takes the next one. */
export const AREA_COLORS = ['#9D89EF', '#55C7E8', '#60D1BE', '#F2A599', '#F4ED70', '#E77AB5', '#B4B4BE', '#F16C63'];
const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));
const CADENCES: [number | null, string][] = [[null, 'No reviews'], [7, 'Every week'], [14, 'Every two weeks'], [30, 'Every month'], [91, 'Every three months']];
/** a task in the area untouched this long is worth a look in its review */
const UNTOUCHED_DAYS = 30;

/** An area's projects (live, not archived or finished) and every open task in it (loose ones and its projects'). */
function areaContents(data: ReturnType<typeof useData>, a: Area) {
  const projects = projectList(data).filter((p) => p.areaId != null && sameRef(data, p.areaId, a.id) && !p.archivedAt && p.status !== 'done' && p.status !== 'archived');
  const inArea = (t: Task) => (t.areaId != null && sameRef(data, t.areaId, a.id)) || projects.some((p) => t.projectId != null && sameRef(data, t.projectId, p.id));
  const tasks = liveTasks(data).filter(inArea);
  return { projects, tasks, open: tasks.filter((t) => !TERMINAL.has(t.status)) };
}

export function AreasPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [name, setName] = useState<string | null>(null);
  useCaptureScope(null);
  const areas = areaList(data);
  const all = useMemo(() => [...tasksByProject(data).values()].flat(), [data]);
  const create = () => {
    if (!name?.trim()) return;
    act.area.create(name.trim(), AREA_COLORS[areas.length % AREA_COLORS.length]);
    setName('');
  };
  return (
    <>
      <PageHead title="Areas" sub="The parts of your life that never finish." tools={<Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setName('')}>New area</Button>} />
      <div className="stack s4">
        {name !== null && (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Home, Health, Money, Work" aria-label="Area name"
                onKeyDown={(e) => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setName(null); }} />
              <Button variant="primary" onClick={create} disabled={!name.trim()}>Add</Button>
              <Button variant="ghost" onClick={() => setName(null)}>Done</Button>
            </div>
          </div>
        )}
        {!areas.length && name === null && (
          <div className="panel"><Empty icon={<LayoutGrid aria-hidden />} title="No areas yet" action={<Button variant="primary" onClick={() => setName('')}>New area</Button>}>
            Areas group projects and tasks by the part of life they belong to. You can also type <b>^Home</b> when adding a task.
          </Empty></div>
        )}
        <div className="project-grid">
          {areas.filter((a) => !a.archivedAt).map((a) => {
            const c = areaContents(data, a);
            const review = areaReviewDue(a, day.today, day.tz, day.rollover);
            const flagged = c.projects.filter((p) => projectFlags(p, all, { today: day.today, zone: day.tz, rollover: day.rollover, selfId: day.selfId, health: data.settings.projectHealth }).length).length;
            return (
              <Link key={String(a.id)} to={`/areas/${String(a.id)}`} className="project-card">
                <div className="pc-top"><i className="dot lg" style={{ background: a.color }} aria-hidden /><b>{a.name}</b>{review.due && <span className="mchip yellow"><CalendarCheck aria-hidden />Review due</span>}</div>
                <div className="pc-meta">
                  <span>{c.projects.length} project{c.projects.length === 1 ? '' : 's'}</span><span className="tnum">{c.open.length} open task{c.open.length === 1 ? '' : 's'}</span>
                  {flagged > 0 && <span className="mchip salmon">{flagged} need{flagged === 1 ? 's' : ''} a look</span>}
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function AreaPage() {
  const { id } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const a = find(data, data.areas, id ? toRef(id) : null);
  useCaptureScope(a ? { defaults: { areaId: a.id }, label: a.name } : null);
  const all = useMemo(() => [...tasksByProject(data).values()].flat(), [data]);
  if (!a || a.deletedAt) return <Empty icon={<LayoutGrid aria-hidden />} title="That area isn’t here" action={<Link className="btn" to="/areas">All areas</Link>} />;
  const { projects, tasks, open } = areaContents(data, a);
  const byProject = tasksByProject(data);
  const loose = open.filter((t) => t.projectId == null);
  const waiting = open.filter((t) => { const b = bucketOf(t, null, day.selfId); return b === 'delegated' || b === 'owed' || t.status === 'waiting'; });
  const routines = routineList(data).filter((r) => r.areaId != null && sameRef(data, r.areaId, a.id) && r.status === 'active');
  const since = addDays(day.today, -14);
  const done = tasks.filter((t) => t.status === 'done' && t.completedAt && dayOfInstant(t.completedAt, day) >= since).sort((x, y) => y.completedAt!.localeCompare(x.completedAt!));
  const flags = new Map(projects.map((p) => [String(p.id), projectFlags(p, all, { today: day.today, zone: day.tz, rollover: day.rollover, selfId: day.selfId, health: data.settings.projectHealth })]));
  const review = areaReviewDue(a, day.today, day.tz, day.rollover);
  return (
    <>
      <PageHead crumbs={<Link to="/areas">Areas</Link>} title={<span className="row-flex"><i className="dot lg" style={{ background: a.color }} aria-hidden /><NameEdit value={a.name} onSave={(name) => act.area.update(a, { name })} label="Area name" /></span>}
        tools={<AreaTools a={a} onGone={() => nav('/areas')} />} />
      <div className="stack s4">
        <div className="panel project-head">
          <StandardEdit a={a} />
          <CaptureBox scope={{ defaults: { areaId: a.id }, label: a.name }} compact placeholder={`Add to ${a.name}…`} />
        </div>
        <AreaReview a={a} due={review.due} nextOn={review.nextOn} projects={projects} flags={flags} open={open} waiting={waiting} />
        {projects.length > 0 && (
          <section aria-label="Projects">
            <div className="section-title">Projects</div>
            <div className="project-grid">
              {projects.map((p) => (
                <Link key={String(p.id)} to={`/projects/${String(p.id)}`} className="project-card">
                  <div className="pc-top"><Folder aria-hidden /><b>{p.name}</b></div>
                  <ProgressLine tasks={byProject.get(String(canon(data, p.id))) ?? []} />
                  <div className="pc-meta">{flags.get(String(p.id))!.map((f) => <span key={f.rule} className="mchip salmon">{FLAG_SHORT[f.rule]}</span>)}</div>
                </Link>
              ))}
            </div>
          </section>
        )}
        {routines.length > 0 && (
          <section className="panel" aria-label="Routines">
            <div className="group-head"><Repeat aria-hidden /><h2>Routines</h2><span className="lane-count tnum">{routines.length}</span></div>
            <ul className="link-list">{routines.map((r) => <li key={String(r.id)}><Link to={`/routines/${String(r.id)}`}>{r.title}</Link></li>)}</ul>
          </section>
        )}
        <section className="panel" aria-label="Tasks">
          <div className="group-head"><h2>Tasks</h2><span className="lane-count tnum">{loose.length}</span></div>
          {loose.length ? <Rows tasks={loose} day={day} opts={{ hideProject: true }} nest /> : <p className="dim small">Tasks in {a.name} that aren’t part of a project show here.</p>}
        </section>
        {waiting.length > 0 && <Lane title="Waiting on others" tone="lavender" count={waiting.length}><Rows tasks={waiting} day={day} /></Lane>}
        {done.length > 0 && <Lane title="Done in the last two weeks" tone="mint" count={done.length} collapsible defaultOpen={false}><Rows tasks={done} day={day} /></Lane>}
      </div>
    </>
  );
}

/** The review: its cadence, when it's next, and (when due) what to look at; "Reviewed" starts the clock again. */
function AreaReview({ a, due, nextOn, projects, flags, open, waiting }: {
  a: Area; due: boolean; nextOn: string | null; projects: Project[]; flags: Map<string, ReturnType<typeof projectFlags>>; open: Task[]; waiting: Task[];
}) {
  const act = useActions();
  const day = useDay();
  const look = projects.filter((p) => flags.get(String(p.id))!.length);
  const overdue = open.filter((t) => t.deadlineDate && t.deadlineDate < day.today);
  const untouched = open.filter((t) => !t.scheduledDate && !t.deadlineDate && dayOfInstant(t.updatedAt, day) <= addDays(day.today, -UNTOUCHED_DAYS));
  return (
    <section className={`panel ${due ? 'review-due' : ''}`} aria-label="Review">
      <div className="group-head"><CalendarCheck aria-hidden /><h2>{due ? 'Time for a review' : 'Review'}</h2>
        <label className="sr-only" htmlFor="area-cadence">How often to review it</label>
        <select id="area-cadence" className="select compact" value={a.reviewEveryDays ?? ''} onChange={(e) => act.area.update(a, { reviewEveryDays: e.target.value ? Number(e.target.value) : null }, 'Review cadence changed')}>
          {CADENCES.map(([d, l]) => <option key={l} value={d ?? ''}>{l}</option>)}
        </select>
      </div>
      {!a.reviewEveryDays ? <p className="dim small">Choose how often to look over {a.name}, and it’ll come due here (and in Overview).</p> : (
        <>
          <p className="muted small">{a.lastReviewedAt ? `Last reviewed ${dayInline(dayOfInstant(a.lastReviewedAt, day), day.today)}` : 'Not reviewed yet'}{!due && nextOn ? `; next ${dayInline(nextOn, day.today)}` : ''}.</p>
          {due && (
            <ul className="review-checks">
              {look.map((p) => <li key={String(p.id)}><TriangleAlert aria-hidden /><span><Link to={`/projects/${String(p.id)}`}>{p.name}</Link>: {flags.get(String(p.id))!.map((f) => flagText(f, day.today)).join(' · ')}</span></li>)}
              {overdue.length > 0 && <li>{overdue.length} overdue task{overdue.length === 1 ? '' : 's'}: {overdue.slice(0, 3).map((t) => `“${t.title}”`).join(', ')}{overdue.length > 3 ? '…' : ''}</li>}
              {untouched.length > 0 && <li>{untouched.length} task{untouched.length === 1 ? '' : 's'} with no date, untouched for a month: {untouched.slice(0, 3).map((t) => `“${t.title}”`).join(', ')}{untouched.length > 3 ? '…' : ''}</li>}
              {waiting.length > 0 && <li>{waiting.length} waiting on others</li>}
              {!look.length && !overdue.length && !untouched.length && !waiting.length && <li>Nothing stands out. Anything on your mind for {a.name}? Add it above.</li>}
            </ul>
          )}
          {due && <Button variant="primary" icon={<CalendarCheck aria-hidden />} onClick={() => act.area.reviewed(a)}>Reviewed</Button>}
        </>
      )}
    </section>
  );
}

function StandardEdit({ a }: { a: Area }) {
  const act = useActions();
  const [v, setV] = useState<string | null>(null);
  if (v === null) {
    return a.standard
      ? <button className="outcome" onClick={() => setV(a.standard)}><span className="dim">Good looks like:</span> {a.standard}</button>
      : <button className="link small" onClick={() => setV('')}>Add what “good” looks like here</button>;
  }
  const save = () => { if (v.trim() !== a.standard) act.area.update(a, { standard: v.trim() }); setV(null); };
  return <textarea className="notes-edit" autoFocus value={v} rows={2} aria-label="What good looks like" placeholder="e.g. Clean, repaired, bills paid on time." onChange={(e) => setV(e.target.value)} onBlur={save} />;
}

function AreaTools({ a, onGone }: { a: Area; onGone: () => void }) {
  const act = useActions();
  const m = usePopover();
  return (
    <>
      <div className="swatches" role="radiogroup" aria-label="Colour">
        {AREA_COLORS.map((c) => <button key={c} role="radio" aria-checked={a.color.toLowerCase() === c.toLowerCase()} aria-label={`Colour ${c}`} className={`swatch ${a.color.toLowerCase() === c.toLowerCase() ? 'on' : ''}`} style={{ background: c }} onClick={() => act.area.update(a, { color: c })} />)}
      </div>
      <button ref={m.anchor} className="icon-btn" aria-label="Area actions" onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="Area actions" width={260}>
        <Menu close={m.hide} items={[
          { label: 'Archive (hide it; keep everything)', icon: <Archive aria-hidden />, run: () => { act.area.update(a, { archived: true }, `Archived ${a.name}`); onGone(); } },
          { label: 'Remove the area (keep its tasks)', icon: <Trash2 aria-hidden />, danger: true, run: () => { act.area.remove(a); onGone(); } },
        ]} />
      </Popover>
    </>
  );
}
