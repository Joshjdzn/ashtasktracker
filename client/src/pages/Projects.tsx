// Projects: outcomes that take more than one step (moving apartments, the
// wardrobe). The list groups them by area with their progress; a project
// shows its tasks by section, with an add line in each section.

import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, ChevronDown, Flag, Folder, FolderKanban, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import type { Project, Ref, Task } from '../../../shared/tasks/model';
import { TERMINAL } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { areaList, projectList, tasksByProject } from '../store/select';
import { DatePanel } from '../components/DatePanel';
import { Rows } from '../components/Lists';
import { Menu, Popover, usePopover } from '../components/Popover';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead } from '../components/ui';
import { dayHeading, dayLabel } from '../format';

const STATUS_LABEL: Record<Project['status'], string> = { planning: 'Planning', active: 'Active', on_hold: 'On hold', done: 'Done', archived: 'Archived' };
const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));

export function progressOf(tasks: Task[]) {
  const all = tasks.filter((t) => t.status !== 'canceled');
  const done = all.filter((t) => t.status === 'done').length;
  return { done, all: all.length, pct: all.length ? Math.round((done / all.length) * 100) : 0 };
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
  const live = projects.filter((p) => p.status !== 'done' && p.status !== 'archived');
  const finished = projects.filter((p) => p.status === 'done' || p.status === 'archived');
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
      <PageHead title="Projects" sub={live.length ? `${live.length} on the go` : undefined} tools={<Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setAdding(true)}>New project</Button>} />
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
          <div className="panel"><Empty icon={<FolderKanban aria-hidden />} title="No projects yet" action={<Button variant="primary" onClick={() => setAdding(true)}>New project</Button>}>
            A project is anything with more than one step: moving apartments, a trip, assembling the wardrobe. You can also type <b>+Name</b> when adding a task.
          </Empty></div>
        )}
        {groups.map((g) => (
          <section key={g.key} aria-label={g.name}>
            <div className="section-title">{g.color && <i className="dot" style={{ background: g.color }} aria-hidden />} {g.name}</div>
            <div className="project-grid">
              {g.list.map((p) => <ProjectCard key={String(p.id)} p={p} tasks={byProject.get(String(p.id)) ?? []} today={day.today} />)}
            </div>
          </section>
        ))}
        {finished.length > 0 && (
          <section>
            <button className="lane-toggle section-title" onClick={() => setShowDone((s) => !s)} aria-expanded={showDone}>Finished projects ({finished.length})<ChevronDown className={`chev ${showDone ? 'up' : ''}`} aria-hidden /></button>
            {showDone && <div className="project-grid">{finished.map((p) => <ProjectCard key={String(p.id)} p={p} tasks={byProject.get(String(p.id)) ?? []} today={day.today} />)}</div>}
          </section>
        )}
      </div>
    </>
  );
}

function ProjectCard({ p, tasks, today }: { p: Project; tasks: Task[]; today: string }) {
  const pr = progressOf(tasks);
  const next = tasks.filter((t) => !TERMINAL.has(t.status) && t.parentId == null).sort((a, b) => (a.scheduledDate ?? a.deadlineDate ?? '9').localeCompare(b.scheduledDate ?? b.deadlineDate ?? '9') || (a.rank < b.rank ? -1 : 1))[0];
  return (
    <Link to={`/projects/${String(p.id)}`} className="project-card">
      <div className="pc-top"><Folder aria-hidden /><b>{p.name}</b>{p.status !== 'active' && <span className="mchip plain">{STATUS_LABEL[p.status]}</span>}</div>
      <div className="progress" role="progressbar" aria-valuenow={pr.pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pr.done} of ${pr.all} done`}><i style={{ width: `${pr.pct}%` }} /></div>
      <div className="pc-meta">
        <span className="tnum">{pr.all ? `${pr.done} of ${pr.all} done` : 'No tasks yet'}</span>
        {p.deadlineDate && <span className={`mchip ${p.deadlineDate < today ? 'red' : ''}`}><Flag aria-hidden />{dayLabel(p.deadlineDate, today)}</span>}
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
  const tasks = useMemo(() => (p ? tasksByProject(data).get(String(canon(data, p.id))) ?? [] : []), [p, data]);
  useCaptureScope(p ? { defaults: { projectId: p.id }, label: p.name, icon: <Folder aria-hidden /> } : null);
  const { open, done, bySection } = useMemo(() => {
    const open = tasks.filter((t) => !TERMINAL.has(t.status));
    const done = tasks.filter((t) => TERMINAL.has(t.status));
    const bySection = new Map<string, Task[]>();
    for (const t of open) {
      const k = t.sectionId != null ? String(canon(data, t.sectionId)) : '';
      bySection.set(k, [...(bySection.get(k) ?? []), t]);
    }
    return { open, done, bySection };
  }, [tasks, data]);
  if (!p || p.deletedAt) return <Empty icon={<Folder aria-hidden />} title="That project isn’t here" action={<Link className="btn" to="/projects">All projects</Link>}>It may have been deleted.</Empty>;
  const area = p.areaId != null ? find(data, data.areas, p.areaId) : undefined;
  const pr = progressOf(tasks);
  const loose = (bySection.get('') ?? []);

  return (
    <>
      <PageHead
        crumbs={<><Link to="/projects">Projects</Link>{area && <><span aria-hidden>›</span><Link to={`/areas/${String(area.id)}`}>{area.name}</Link></>}</>}
        title={<NameEdit value={p.name} onSave={(name) => act.project.update(p, { name })} label="Project name" />}
        tools={<ProjectTools p={p} onDeleted={() => nav('/projects')} />}
      />
      <div className="stack s4">
        <div className="panel project-head">
          <div className="ph-progress">
            <div className="progress big" role="progressbar" aria-valuenow={pr.pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pr.done} of ${pr.all} done`}><i style={{ width: `${pr.pct}%` }} /></div>
            <span className="tnum muted">{pr.all ? `${pr.done} of ${pr.all} done` : 'No tasks yet'}</span>
            <DeadlineChip p={p} />
          </div>
          <OutcomeEdit p={p} />
          <CaptureBox scope={{ defaults: { projectId: p.id }, label: p.name, icon: <Folder aria-hidden /> }} compact placeholder={`Add to ${p.name}… (paste a list to add many)`} />
        </div>

        {loose.length > 0 && <div className="panel"><Rows tasks={loose} day={day} opts={{ hideProject: true }} nest /></div>}
        {!open.length && !p.sections.length && <div className="panel"><Empty title="Nothing to do here yet">Add the steps above. Paste a whole list at once with quick add (q), and indented lines become subtasks.</Empty></div>}

        {p.sections.map((s) => {
          const list = bySection.get(String(canon(data, s.id))) ?? [];
          return (
            <section key={String(s.key ?? s.id)} className="panel" aria-label={s.name}>
              <div className="group-head">
                <h2><NameEdit value={s.name} onSave={(name) => act.project.renameSection(p, s.id, name)} label="Section name" /></h2>
                <span className="lane-count tnum">{list.length}</span>
                <SectionMenu onDelete={() => act.project.removeSection(p, s.id, s.name)} />
              </div>
              {list.length > 0 && <Rows tasks={list} day={day} opts={{ hideProject: true }} nest />}
              <div className="section-add">
                <CaptureBox scope={{ defaults: { projectId: p.id, sectionId: s.id }, label: `${p.name} › ${s.name}` }} compact placeholder={`Add to ${s.name}…`} />
              </div>
            </section>
          );
        })}

        {newSection !== null ? (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={newSection} onChange={(e) => setNewSection(e.target.value)} placeholder="Section name, e.g. “Packing”" aria-label="Section name"
                onKeyDown={(e) => { if (e.key === 'Enter' && newSection.trim()) { act.project.addSection(p, newSection.trim()); setNewSection(''); } if (e.key === 'Escape') setNewSection(null); }} />
              <Button variant="primary" disabled={!newSection.trim()} onClick={() => { act.project.addSection(p, newSection.trim()); setNewSection(''); }}>Add</Button>
              <Button variant="ghost" onClick={() => setNewSection(null)}>Done</Button>
            </div>
          </div>
        ) : <div><Button variant="ghost" icon={<Plus aria-hidden />} onClick={() => setNewSection('')}>Add a section</Button></div>}

        {done.length > 0 && (
          <section className="panel">
            <button className="lane-toggle" onClick={() => setShowDone((s) => !s)} aria-expanded={showDone}><h2>Finished</h2><span className="lane-count tnum">{done.length}</span><ChevronDown className={`chev ${showDone ? 'up' : ''}`} aria-hidden /></button>
            {showDone && <Rows tasks={done} day={day} opts={{ hideProject: true }} />}
          </section>
        )}
      </div>
    </>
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

function ProjectTools({ p, onDeleted }: { p: Project; onDeleted: () => void }) {
  const act = useActions();
  const data = useData();
  const m = usePopover();
  const areas = areaList(data);
  return (
    <>
      <label className="sr-only" htmlFor="project-status">Status</label>
      <select id="project-status" className="select compact" value={p.status} onChange={(e) => act.project.update(p, { status: e.target.value as Project['status'] }, `${p.name}: ${STATUS_LABEL[e.target.value as Project['status']].toLowerCase()}`)}>
        {(Object.keys(STATUS_LABEL) as Project['status'][]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </select>
      <label className="sr-only" htmlFor="project-area">Area</label>
      <select id="project-area" className="select compact" value={p.areaId != null ? String(canon(data, p.areaId)) : ''} onChange={(e) => act.project.update(p, { areaId: e.target.value ? toRef(e.target.value) : null })}>
        <option value="">No area</option>
        {areas.map((a) => <option key={String(a.id)} value={String(a.id)}>{a.name}</option>)}
      </select>
      <button ref={m.anchor} className="icon-btn" aria-label="Project actions" onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="Project actions" width={260}>
        <Menu close={m.hide} items={[
          p.status !== 'done' ? { label: 'Mark the project done', icon: <CheckCircle2 aria-hidden />, run: () => act.project.update(p, { status: 'done' }, `Finished ${p.name}`) } : null,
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
