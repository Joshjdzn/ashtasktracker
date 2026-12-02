// Projects: finite outcomes with a defined "done" (moving apartments, the
// living room). The list shows what needs attention first (with why), then
// each area's projects with honest progress and the next thing to do. A
// project shows its outcome, milestones, next actions, sections, notes and
// history; archive takes it (and its tasks) out of your lists, whole.

import { Suspense, lazy, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, CheckCircle2, ChevronDown, Diamond, Flag, Folder, FolderKanban, History, LayoutTemplate, MoreHorizontal, Pencil, Plus, Settings2, Trash2, TriangleAlert } from 'lucide-react';
import { PROJECT_STATUSES, type Project, type Ref, type Task } from '../../../shared/tasks/model';
import { TERMINAL } from '../../../shared/tasks/model';
import { type ProjectFlag, nextActions, progressOf, projectFlags } from '../../../shared/tasks/projects';
import { matchesQuery, parseQuery } from '../../../shared/tasks/filter';
import { api } from '../api';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { useData, useDay, useFilterCtx } from '../store/react';
import { areaList, fieldList, noteList, projectList, tasksByProject } from '../store/select';
import { ViewBar, useProjectView } from '../components/ProjectViews';
import { Attachments } from '../components/Attachments';
import { DatePanel } from '../components/DatePanel';
import { Rows } from '../components/Lists';
import type { RowOrder } from '../components/TaskRow';
import { useSelection } from '../components/Selection';
import { type MoveColumn, planMove } from '../../../shared/tasks/board';
import { NotesLog } from '../components/Notes';
import { Menu, Popover, usePopover } from '../components/Popover';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, Loading, PageHead } from '../components/ui';
import { clock, dayHeading, dayInline, dayLabel, minutesLabel, dayOfInstant } from '../format';

// the Board, the Timeline and the settings dialogs load when first opened
const Board = lazy(() => import('../components/Board').then((m) => ({ default: m.Board })));
const Timeline = lazy(() => import('../components/Timeline').then((m) => ({ default: m.Timeline })));
const ProjectSettings = lazy(() => import('../components/ProjectSettings').then((m) => ({ default: m.ProjectSettings })));
const SaveAsTemplate = lazy(() => import('../components/ProjectSettings').then((m) => ({ default: m.SaveAsTemplate })));

const STATUS_LABEL: Record<(typeof PROJECT_STATUSES)[number], string> = { planning: 'Planning', active: 'Active', on_hold: 'On hold', done: 'Done' };
const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A project's attention flag in words. */
export function flagText(f: ProjectFlag, today: string): string {
  switch (f.rule) {
    case 'overdue': return `Its deadline was ${dayInline(f.date!, today)}`;
    case 'milestone': return `Milestone “${f.title}” was due ${dayInline(f.date!, today)}`;
    case 'at_risk': return `Due ${f.days === 0 ? 'today' : `in ${plural(f.days!, 'day')}`}, ${f.open} of ${f.total} tasks still open`;
    case 'stalled': return `Nothing’s happened on it for ${plural(f.days!, 'day')}`;
    case 'no_next': return f.open ? `Nothing you can do now: ${f.open === 1 ? 'the open task is' : `all ${f.open} open tasks are`} waiting on someone or something` : 'Nothing left to do: add the next step, or mark it done';
  }
}
export const FLAG_SHORT: Record<ProjectFlag['rule'], string> = { overdue: 'Overdue', milestone: 'Milestone late', at_risk: 'Deadline at risk', stalled: 'Stalled', no_next: 'No next step' };

/**
 * Progress you can trust: a pip for each task (so a big job and a small one
 * aren't averaged into one number), milestones apart, and effort only when
 * estimates cover the work.
 */
export function ProgressLine({ tasks, big = false }: { tasks: Task[]; big?: boolean }) {
  const pr = progressOf(tasks);
  const label = pr.total ? `${pr.done} of ${plural(pr.total, 'task')} done` : 'No tasks yet';
  return (
    <div className={`progress-line ${big ? 'big' : ''}`}>
      {pr.total > 0 && pr.total <= 24 ? (
        <span className="pips" role="img" aria-label={label}>{Array.from({ length: pr.total }, (_, i) => <i key={i} className={i < pr.done ? 'on' : ''} />)}</span>
      ) : pr.total > 0 ? (
        <span className="progress" role="img" aria-label={`${label} (by count)`}><i style={{ width: `${(pr.done / pr.total) * 100}%` }} /></span>
      ) : null}
      <span className="tnum muted small">
        {label}{pr.milestones.total ? ` · ${pr.milestones.done} of ${plural(pr.milestones.total, 'milestone')}` : ''}
        {pr.effort ? ` · about ${minutesLabel(pr.effort.doneMin)} of ${minutesLabel(pr.effort.totalMin)} of work` : ''}
      </span>
    </div>
  );
}

export function ProjectsPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [areaId, setAreaId] = useState('');
  const [showDone, setShowDone] = useState(false);
  useCaptureScope(null);
  const projects = projectList(data);
  const areas = areaList(data);
  const byProject = tasksByProject(data);
  const tasksOf = (p: Project) => byProject.get(String(canon(data, p.id))) ?? [];
  const live = projects.filter((p) => !p.archivedAt && p.status !== 'done' && p.status !== 'archived');
  const finished = projects.filter((p) => !p.archivedAt && p.status === 'done');
  const archived = projects.filter((p) => p.archivedAt || p.status === 'archived').length;
  const allTasks = useMemo(() => [...byProject.values()].flat(), [byProject]);
  const health = data.settings.projectHealth;
  const flags = useMemo(() => new Map(live.map((p) => [String(p.id), projectFlags(p, allTasks, { today: day.today, zone: day.tz, rollover: day.rollover, selfId: day.selfId, health })])), [live, allTasks, day, health]);
  const attention = live.filter((p) => flags.get(String(p.id))!.length);
  const groups = [
    ...areas.map((a) => ({ key: String(a.id), name: a.name, color: a.color, list: live.filter((p) => p.areaId != null && sameRef(data, p.areaId, a.id)) })),
    { key: 'none', name: 'No area', color: null, list: live.filter((p) => p.areaId == null || !find(data, data.areas, p.areaId)) },
  ].filter((g) => g.list.length);

  const create = () => {
    if (!name.trim()) return;
    const ref = act.project.create({ name: name.trim(), areaId: areaId ? toRef(areaId) : null });
    setName(''); setAdding(false);
    nav(`/projects/${String(ref)}`);
  };

  return (
    <>
      <PageHead title="Projects" sub={live.length ? `${live.length} on the go${attention.length ? `, ${attention.length} needing a look` : ''}` : undefined}
        tools={<><Link className="btn" to="/templates"><LayoutTemplate aria-hidden />From a template</Link><Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setAdding(true)}>New project</Button></>} />
      <div className="stack s4">
        {adding && (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="What’s the outcome? e.g. “Move into the new apartment”" aria-label="Project name"
                onKeyDown={(e) => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setAdding(false); }} />
              <select className="select compact" value={areaId} onChange={(e) => setAreaId(e.target.value)} aria-label="Area">
                <option value="">No area</option>
                {areas.map((a) => <option key={String(a.id)} value={String(a.id)}>{a.name}</option>)}
              </select>
              <Button variant="primary" onClick={create} disabled={!name.trim()}>Create</Button>
              <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {!live.length && !adding && (
          <div className="panel"><Empty icon={<FolderKanban aria-hidden />} title="No projects on the go" action={<Button variant="primary" onClick={() => setAdding(true)}>New project</Button>}>
            A project is anything with more than one step and a clear finish: moving apartments, a trip, furnishing a room. You can also type <b>+Name</b> when adding a task.
          </Empty></div>
        )}
        {attention.length > 0 && (
          <section className="panel attention-panel" aria-label="Needs attention">
            <div className="group-head"><TriangleAlert aria-hidden /><h2>Needs attention</h2><span className="lane-count tnum">{attention.length}</span></div>
            <ul className="attention-list">
              {attention.map((p) => (
                <li key={String(p.id)}>
                  <Link to={`/projects/${String(p.id)}`}><b>{p.name}</b></Link>
                  <span className="muted small">{flags.get(String(p.id))!.map((f) => flagText(f, day.today)).join(' · ')}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.key} aria-label={g.name}>
            <div className="section-title">{g.color && <i className="dot" style={{ background: g.color }} aria-hidden />} {g.name}</div>
            <div className="project-grid">
              {g.list.map((p) => <ProjectCard key={String(p.id)} p={p} tasks={tasksOf(p)} all={allTasks} flags={flags.get(String(p.id)) ?? []} />)}
            </div>
          </section>
        ))}
        {finished.length > 0 && (
          <section>
            <button className="lane-toggle section-title" onClick={() => setShowDone((s) => !s)} aria-expanded={showDone}>Finished projects ({finished.length})<ChevronDown className={`chev ${showDone ? 'up' : ''}`} aria-hidden /></button>
            {showDone && <div className="project-grid">{finished.map((p) => <ProjectCard key={String(p.id)} p={p} tasks={tasksOf(p)} all={allTasks} flags={[]} />)}</div>}
          </section>
        )}
        {archived > 0 && <p className="muted small"><Link className="link" to="/archive?view=projects">{plural(archived, 'archived project')}</Link> (out of your lists, kept whole).</p>}
      </div>
    </>
  );
}

function ProjectCard({ p, tasks, all, flags }: { p: Project; tasks: Task[]; all: Task[]; flags: ProjectFlag[] }) {
  const day = useDay();
  const next = useMemo(() => nextActions(p, all, day.today, day.selfId, 1)[0], [p, all, day]);
  return (
    <Link to={`/projects/${String(p.id)}`} className="project-card">
      <div className="pc-top"><Folder aria-hidden /><b>{p.name}</b>{p.status !== 'active' && p.status !== 'archived' && <span className="mchip plain">{STATUS_LABEL[p.status]}</span>}</div>
      <ProgressLine tasks={tasks} />
      <div className="pc-meta">
        {p.deadlineDate && <span className={`mchip ${p.deadlineDate < day.today ? 'red' : ''}`}><Flag aria-hidden />{dayLabel(p.deadlineDate, day.today)}</span>}
        {flags.map((f) => <span key={f.rule} className="mchip salmon">{FLAG_SHORT[f.rule]}</span>)}
      </div>
      {next && <div className="pc-next"><span className="dim">Next:</span> {next.title}</div>}
    </Link>
  );
}

export function ProjectPage() {
  const { id } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const p = find(data, data.projects, id ? toRef(id) : null);
  const [showDone, setShowDone] = useState(false);
  const [newSection, setNewSection] = useState<string | null>(null);
  const byProject = tasksByProject(data);
  const tasks = useMemo(() => (p ? byProject.get(String(canon(data, p.id))) ?? [] : []), [p, data, byProject]);
  const all = useMemo(() => [...byProject.values()].flat(), [byProject]);
  const pv = useProjectView(p);
  const ctx = useFilterCtx();
  const sel = useSelection();
  // the filter (words, @person, #tag, field:…) narrows every layout alike; finished tasks are shown or hidden separately
  const shown = useMemo(() => {
    if (!pv.state.q.trim()) return tasks;
    const q = { ...parseQuery(pv.state.q), includeDone: true };
    return tasks.filter((t) => matchesQuery(t, q, ctx));
  }, [tasks, pv.state.q, ctx]);
  const cardFields = useMemo(() => pv.state.cardFields ?? p?.fieldIds ?? [], [pv.state.cardFields, p?.fieldIds]);
  const rowFields = useMemo(() => fieldList(data).filter((f) => cardFields.some((r) => sameRef(data, r, f.id))), [data, cardFields]);
  useCaptureScope(p ? { defaults: { projectId: p.id }, label: p.name, icon: <Folder aria-hidden /> } : null);
  const { open, done, bySection, milestones } = useMemo(() => {
    const open = shown.filter((t) => !TERMINAL.has(t.status) && t.kind !== 'milestone');
    const done = shown.filter((t) => TERMINAL.has(t.status));
    const milestones = shown.filter((t) => t.kind === 'milestone' && !TERMINAL.has(t.status)).sort((a, b) => (a.deadlineDate ?? '9').localeCompare(b.deadlineDate ?? '9'));
    const bySection = new Map<string, Task[]>();
    for (const t of open) {
      const k = t.sectionId != null ? String(canon(data, t.sectionId)) : '';
      bySection.set(k, [...(bySection.get(k) ?? []), t]);
    }
    return { open, done, bySection, milestones };
  }, [shown, data]);
  // the List's groups as the Board sees sections (no section first, as shown), each with its top-level rows (R28)
  const listCols: MoveColumn[] = useMemo(() => {
    const groups = [{ key: '~', label: 'No section', list: bySection.get('') ?? [] },
      ...(p?.sections ?? []).map((s) => ({ key: String(canon(data, s.id)), label: s.name, list: bySection.get(String(canon(data, s.id))) ?? [] }))];
    return groups.map((g) => {
      const ids = new Set(g.list.map((t) => String(t.id)));
      return { key: g.key, label: g.label, cards: g.list.filter((t) => !(t.parentId != null && ids.has(String(canon(data, t.parentId))))) };
    });
  }, [bySection, p?.sections, data]);
  // the row being dragged: a ref, since the first dragover comes before React re-renders (the state only draws it)
  const dragging = useRef<{ ids: string[]; from: string } | null>(null);
  const [drag, setDragState] = useState<{ ids: string[]; from: string } | null>(null);
  const setDrag = (d: { ids: string[]; from: string } | null) => { dragging.current = d; setDragState(d); };
  const [over, setOver] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const moveRows = (rows: Task[], from: string, to: string, index: number) => {
    const plan = planMove(listCols, rows, from, to, index, 'section', ctx);
    if (!plan) return;
    const what = plan.items.length === 1 ? `“${plan.items[0]!.task.title}”` : `${plan.items.length} tasks`;
    act.updateEach(plan.items, from === to ? `Moved ${what}` : `Moved ${what} to ${plan.label}`);
    setSaid(`${what} moved to ${plan.label}, ${plan.at + 1} of ${plan.size}.`);
  };
  /** the row, or every selected row in its group when it's one of several selected */
  const rowsFor = (t: Task, group: string) => {
    const col = listCols.find((c) => c.key === group);
    return sel.has(String(t.id)) && sel.ids.size > 1 && col ? col.cards.filter((x) => sel.has(String(x.id))) : [t];
  };
  const orderFor = (group: string): Omit<RowOrder, 'index' | 'size'> => ({
    group, groups: listCols.map((c) => ({ key: c.key, label: c.label, size: c.cards.length })),
    move: (t, to, i) => moveRows([t], group, to, i),
    onDragStart: (e, t, from) => {
      const ids = rowsFor(t, from).map((x) => String(x.id));
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ids.join(','));
      setDrag({ ids, from });
    },
    onDragEnd: () => { setDrag(null); setOver(null); },
  });
  const dropZone = (group: string) => p?.archivedAt ? {} : {
    onDragOver: (e: React.DragEvent) => { if (!dragging.current) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== group) setOver(group); },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === group ? null : o)); },
    onDrop: (e: React.DragEvent) => {
      const drag = dragging.current;
      if (!drag) return;
      e.preventDefault();
      const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-order-row]')].filter((r) => !drag.ids.includes(r.dataset.orderRow!));
      const i = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
      const moving = drag.ids.map((id) => find(data, data.tasks, id)).filter((t): t is Task => !!t);
      moveRows(moving, drag.from, group, i < 0 ? rows.length : i);
      if (moving.length > 1) sel.clear();
      setDrag(null); setOver(null);
    },
  };
  const [settings, setSettings] = useState<'health' | 'template' | null>(null);
  const notes = useMemo(() => (p ? noteList(data).filter((n) => n.projectId != null && sameRef(data, n.projectId, p.id)) : []), [p, data]);
  if (!p || p.deletedAt) return <Empty icon={<Folder aria-hidden />} title="That project isn’t here" action={<Link className="btn" to="/projects">All projects</Link>}>It may have been deleted.</Empty>;
  const area = p.areaId != null ? find(data, data.areas, p.areaId) : undefined;
  const flags = projectFlags(p, all, { today: day.today, zone: day.tz, rollover: day.rollover, selfId: day.selfId, health: data.settings.projectHealth });
  const next = nextActions(p, all, day.today, day.selfId);
  const loose = (bySection.get('') ?? []);
  const archived = !!p.archivedAt;

  return (
    <>
      <PageHead
        crumbs={<><Link to="/projects">Projects</Link>{area && <><span aria-hidden>›</span><Link to={`/areas/${String(area.id)}`}>{area.name}</Link></>}</>}
        title={<NameEdit value={p.name} onSave={(name) => act.project.update(p, { name })} label="Project name" />}
        tools={<ProjectTools p={p} onDeleted={() => nav('/projects')} onSettings={setSettings} />}
      />
      <div className="stack s4">
        {archived && (
          <div className="device-alert" role="status"><Archive aria-hidden /><div><b>Archived {dayInline(dayOfInstant(p.archivedAt!, day), day.today)}.</b><p>It and its tasks are out of your lists. Restoring brings everything back as it was.</p></div>
            <Button icon={<ArchiveRestore aria-hidden />} onClick={() => act.project.archive(p, false)}>Restore</Button></div>
        )}
        <div className="panel project-head">
          <div className="ph-progress">
            <ProgressLine tasks={tasks} big />
            <DeadlineChip p={p} />
          </div>
          <OutcomeEdit p={p} />
          {flags.length > 0 && (
            <ul className="flag-list" aria-label="Needs attention">
              {flags.map((f) => <li key={f.rule}><TriangleAlert aria-hidden /><span><b>{FLAG_SHORT[f.rule]}.</b> {flagText(f, day.today)}.</span></li>)}
            </ul>
          )}
          {next.length > 0 && (
            <div className="next-actions"><span className="dim small">Next:</span>{next.map((t) => <span key={String(t.id)} className="mchip plain">{t.title}</span>)}</div>
          )}
          {!archived && <CaptureBox scope={{ defaults: { projectId: p.id }, label: p.name, icon: <Folder aria-hidden /> }} compact placeholder={`Add to ${p.name}… (paste a list to add many)`} />}
        </div>

        <ViewBar p={p} state={pv.state} set={pv.set} />

        {pv.state.layout === 'board' && (
          <div className="panel board-panel"><Suspense fallback={<Loading label="Opening the Board…" />}><Board p={p} tasks={shown.filter((t) => t.parentId == null || !shown.some((x) => sameRef(data, x.id, t.parentId)))} groupBy={pv.state.groupBy} cardFields={cardFields} showDone={pv.state.showDone} /></Suspense></div>
        )}
        {pv.state.layout === 'timeline' && <div className="panel"><Suspense fallback={<Loading label="Opening the Timeline…" />}><Timeline p={p} tasks={shown} zoom={pv.state.zoom} showDone={pv.state.showDone} /></Suspense></div>}

        {pv.state.layout === 'list' && <>
        <section className="panel" aria-label="Milestones">
          <div className="group-head"><Diamond aria-hidden /><h2>Milestones</h2><span className="lane-count tnum">{milestones.length}</span></div>
          {milestones.length > 0 && <Rows tasks={milestones} day={day} opts={{ hideProject: true, fields: rowFields }} />}
          {!archived && <CaptureBox scope={{ defaults: { projectId: p.id, kind: 'milestone' }, label: `${p.name} · milestone`, icon: <Diamond aria-hidden /> }} compact placeholder="A milestone and its date, e.g. “keys collected by dec 10”" />}
        </section>

        <p className="sr-only" aria-live="polite">{said}</p>
        {(loose.length > 0 || (drag && p.sections.length > 0)) && (
          <div className={`panel drop-zone ${over === '~' ? 'over' : ''}`} {...dropZone('~')} aria-label="No section">
            {loose.length > 0 ? <Rows tasks={loose} day={day} opts={{ hideProject: true, fields: rowFields }} nest order={archived ? undefined : orderFor('~')} />
              : <p className="muted small">Drop here to take it out of its section.</p>}
          </div>
        )}
        {!open.length && !p.sections.length && !milestones.length && <div className="panel"><Empty title="Nothing to do here yet">Add the steps above. Paste a whole list at once with quick add (q), and indented lines become subtasks.</Empty></div>}

        {p.sections.map((s) => {
          const list = bySection.get(String(canon(data, s.id))) ?? [];
          return (
            <section key={String(s.key ?? s.id)} className={`panel drop-zone ${over === String(canon(data, s.id)) ? 'over' : ''}`} aria-label={s.name} {...dropZone(String(canon(data, s.id)))}>
              <div className="group-head">
                <h2><NameEdit value={s.name} onSave={(name) => act.project.renameSection(p, s.id, name)} label="Section name" /></h2>
                <span className="lane-count tnum">{list.length}</span>
                <SectionMenu onDelete={() => act.project.removeSection(p, s.id, s.name)} />
              </div>
              {list.length > 0 && <Rows tasks={list} day={day} opts={{ hideProject: true, hideSection: true, fields: rowFields }} nest order={archived ? undefined : orderFor(String(canon(data, s.id)))} />}
              {!archived && <div className="section-add">
                <CaptureBox scope={{ defaults: { projectId: p.id, sectionId: s.id }, label: `${p.name} › ${s.name}` }} compact placeholder={`Add to ${s.name}…`} />
              </div>}
            </section>
          );
        })}

        {!archived && (newSection !== null ? (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={newSection} onChange={(e) => setNewSection(e.target.value)} placeholder="Section name, e.g. “Packing”" aria-label="Section name"
                onKeyDown={(e) => { if (e.key === 'Enter' && newSection.trim()) { act.project.addSection(p, newSection.trim()); setNewSection(''); } if (e.key === 'Escape') setNewSection(null); }} />
              <Button variant="primary" disabled={!newSection.trim()} onClick={() => { act.project.addSection(p, newSection.trim()); setNewSection(''); }}>Add</Button>
              <Button variant="ghost" onClick={() => setNewSection(null)}>Done</Button>
            </div>
          </div>
        ) : <div><Button variant="ghost" icon={<Plus aria-hidden />} onClick={() => setNewSection('')}>Add a section</Button></div>)}

        {done.length > 0 && (
          <section className="panel">
            <button className="lane-toggle" onClick={() => setShowDone((s) => !s)} aria-expanded={showDone}><h2>Finished</h2><span className="lane-count tnum">{done.length}</span><ChevronDown className={`chev ${showDone ? 'up' : ''}`} aria-hidden /></button>
            {showDone && <Rows tasks={done} day={day} opts={{ hideProject: true, fields: rowFields }} />}
          </section>
        )}
        </>}

        <Attachments on={{ projectId: p.id }} files={p.attachments} />

        <section className="panel" aria-label="Notes">
          <div className="group-head"><h2>Notes</h2><span className="lane-count tnum">{notes.length}</span></div>
          <NotesLog on={{ projectId: p.id }} notes={notes} placeholder="A note on this project (a quote, a decision, who said what)" />
        </section>

        <ProjectHistory p={p} />
      </div>
      <Suspense fallback={null}>
        {settings === 'health' && <ProjectSettings p={p} onClose={() => setSettings(null)} />}
        {settings === 'template' && <SaveAsTemplate p={p} tasks={tasks} onClose={() => setSettings(null)} />}
      </Suspense>
    </>
  );
}

interface HistoryLine { at: string; actor: string; action: string; entity: string; title: string | null; after: Record<string, unknown> | null; undone: boolean }

/** What happened on the project and its tasks: fetched when you open it (the server keeps the full history). */
function ProjectHistory({ p }: { p: Project }) {
  const day = useDay();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<HistoryLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setOpen((o) => !o);
    if (lines || typeof p.id !== 'number') return;
    api<{ history: HistoryLine[] }>(`/api/projects/${String(p.id)}/history`).then((r) => setLines(r.history), (e: Error) => setError(e.message));
  };
  const verb = (l: HistoryLine) => {
    const what = l.entity === 'task' ? `“${l.title ?? 'a task'}”` : l.entity === 'section' ? 'a section' : l.entity === 'note' ? 'a note' : 'the project';
    const field = l.after ? Object.keys(l.after).filter((k) => !['updated_at', 'version'].includes(k))[0] : undefined;
    if (l.action === 'created') return `Added ${what}`;
    if (l.action === 'completed') return `Finished ${what}`;
    if (l.action === 'reopened') return `Reopened ${what}`;
    if (l.action === 'deleted') return `Deleted ${what}`;
    return `Changed ${field ? field.replace(/_/g, ' ').replace(/ id$/, '') : ''} on ${what}`.replace('  ', ' ');
  };
  return (
    <section className="panel" aria-label="History">
      <button className="lane-toggle" onClick={load} aria-expanded={open}><History aria-hidden /><h2>History</h2><ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden /></button>
      {open && (typeof p.id !== 'number' ? <p className="muted small">Its history appears once it’s saved.</p>
        : error ? <p className="muted small">{error}</p>
          : !lines ? <p className="muted small">Loading…</p>
            : !lines.length ? <p className="muted small">Nothing yet.</p>
              : <ol className="history-list">{lines.map((l, i) => <li key={i} className={l.undone ? 'undone' : ''}><span>{verb(l)}{l.undone ? ' (undone)' : ''}</span><time className="dim small">{dayLabel(dayOfInstant(l.at, day), day.today)} {clock(l.at, day.tz)}</time></li>)}</ol>)}
    </section>
  );
}

export function NameEdit({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) {
  const [v, setV] = useState<string | null>(null);
  if (v === null) return <button className="name-edit" onClick={() => setV(value)} aria-label={`${label}: ${value}. Rename`}>{value}<Pencil aria-hidden className="pen" /></button>;
  const save = () => { const t = v.trim(); if (t && t !== value) onSave(t); setV(null); };
  return <input className="name-input" autoFocus value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setV(null); }} />;
}

function OutcomeEdit({ p }: { p: Project }) {
  const act = useActions();
  const [v, setV] = useState<string | null>(null);
  if (v === null) {
    return p.outcome
      ? <button className="outcome" onClick={() => setV(p.outcome)}><span className="dim">Done looks like:</span> {p.outcome}</button>
      : <button className="link small" onClick={() => setV('')}>Add what “done” looks like</button>;
  }
  const save = () => { if (v !== p.outcome) act.project.update(p, { outcome: v.trim() }); setV(null); };
  return <textarea className="notes-edit" autoFocus value={v} rows={2} aria-label="What done looks like" placeholder="e.g. Everything moved, old place handed back, deposit returned." onChange={(e) => setV(e.target.value)} onBlur={save} />;
}

function DeadlineChip({ p }: { p: Project }) {
  const act = useActions();
  const day = useDay();
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} className={`mchip btnish ${p.deadlineDate && p.deadlineDate < day.today ? 'red' : ''}`} onClick={pop.toggle}>
        <Flag aria-hidden />{p.deadlineDate ? `Due ${dayHeading(p.deadlineDate, day.today)}` : 'Add a deadline'}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.hide} label="Project deadline" width={330}>
        <DatePanel kind="deadline" withTime={false} value={p.deadlineDate ? { date: p.deadlineDate, time: null } : null}
          onPick={(v) => { pop.hide(); act.project.update(p, { deadlineDate: v.date }); }} onClear={() => { pop.hide(); act.project.update(p, { deadlineDate: null }, 'Deadline removed'); }} />
      </Popover>
    </>
  );
}

function ProjectTools({ p, onDeleted, onSettings }: { p: Project; onDeleted: () => void; onSettings: (s: 'health' | 'template') => void }) {
  const act = useActions();
  const data = useData();
  const m = usePopover();
  const areas = areaList(data);
  const status = p.status === 'archived' ? 'active' : p.status;
  return (
    <>
      <label className="sr-only" htmlFor="project-status">Status</label>
      <select id="project-status" className="select compact" value={status} onChange={(e) => { const s = e.target.value as (typeof PROJECT_STATUSES)[number]; act.project.update(p, { status: s }, `${p.name}: ${STATUS_LABEL[s].toLowerCase()}`); }}>
        {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </select>
      <label className="sr-only" htmlFor="project-area">Area</label>
      <select id="project-area" className="select compact" value={p.areaId != null ? String(canon(data, p.areaId)) : ''} onChange={(e) => act.project.update(p, { areaId: e.target.value ? toRef(e.target.value) : null })}>
        <option value="">No area</option>
        {areas.map((a) => <option key={String(a.id)} value={String(a.id)}>{a.name}</option>)}
      </select>
      <button ref={m.anchor} className="icon-btn" aria-label="Project actions" onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="Project actions" width={280}>
        <Menu close={m.hide} items={[
          p.status !== 'done' ? { label: 'Mark the project done', icon: <CheckCircle2 aria-hidden />, run: () => act.project.update(p, { status: 'done' }, `Finished ${p.name}`) } : null,
          { label: 'Save it as a template…', icon: <LayoutTemplate aria-hidden />, run: () => onSettings('template') },
          { label: 'Start, fields and attention…', icon: <Settings2 aria-hidden />, run: () => onSettings('health') },
          p.archivedAt ? { label: 'Restore it to your lists', icon: <ArchiveRestore aria-hidden />, run: () => act.project.archive(p, false) }
            : { label: 'Archive it (and its tasks)', icon: <Archive aria-hidden />, run: () => act.project.archive(p, true) },
          { label: 'Delete the project and its tasks', icon: <Trash2 aria-hidden />, danger: true, run: () => { act.project.remove(p); onDeleted(); } },
        ]} />
      </Popover>
    </>
  );
}

function SectionMenu({ onDelete }: { onDelete: () => void }) {
  const m = usePopover();
  return (
    <>
      <button ref={m.anchor} className="icon-btn sm" aria-label="Section actions" onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="Section actions" width={240}>
        <Menu close={m.hide} items={[{ label: 'Remove the section (keep its tasks)', icon: <Trash2 aria-hidden />, danger: true, run: onDelete }]} />
      </Popover>
    </>
  );
}
