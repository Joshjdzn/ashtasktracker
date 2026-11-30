// Areas: the parts of life that never finish (Home, Health, Money, Work).
// Projects and tasks can sit in one; an area page shows both.

import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Archive, Folder, LayoutGrid, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { TERMINAL, type Area, type Ref } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { areaList, liveTasks, projectList, tasksByProject } from '../store/select';
import { Rows } from '../components/Lists';
import { Menu, Popover, usePopover } from '../components/Popover';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead } from '../components/ui';
import { NameEdit, progressOf } from './Projects';

/** Ecosystem accents, in order: a new area takes the next one. */
export const AREA_COLORS = ['#9D89EF', '#55C7E8', '#60D1BE', '#F2A599', '#F4ED70', '#E77AB5', '#B4B4BE', '#F16C63'];
const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));

export function AreasPage() {
  const data = useData();
  const act = useActions();
  const [name, setName] = useState<string | null>(null);
  useCaptureScope(null);
  const areas = areaList(data);
  const live = liveTasks(data);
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
            const projects = projectList(data).filter((p) => p.areaId != null && sameRef(data, p.areaId, a.id) && p.status !== 'done' && p.status !== 'archived');
            const open = live.filter((t) => !TERMINAL.has(t.status) && ((t.areaId != null && sameRef(data, t.areaId, a.id)) || projects.some((p) => t.projectId != null && sameRef(data, t.projectId, p.id)))).length;
            return (
              <Link key={String(a.id)} to={`/areas/${String(a.id)}`} className="project-card">
                <div className="pc-top"><i className="dot lg" style={{ background: a.color }} aria-hidden /><b>{a.name}</b></div>
                <div className="pc-meta"><span>{projects.length} project{projects.length === 1 ? '' : 's'}</span><span className="tnum">{open} open task{open === 1 ? '' : 's'}</span></div>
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
  if (!a || a.deletedAt) return <Empty icon={<LayoutGrid aria-hidden />} title="That area isn’t here" action={<Link className="btn" to="/areas">All areas</Link>} />;
  const projects = projectList(data).filter((p) => p.areaId != null && sameRef(data, p.areaId, a.id) && p.status !== 'done' && p.status !== 'archived');
  const byProject = tasksByProject(data);
  const loose = liveTasks(data).filter((t) => !TERMINAL.has(t.status) && t.projectId == null && t.areaId != null && sameRef(data, t.areaId, a.id));
  return (
    <>
      <PageHead crumbs={<Link to="/areas">Areas</Link>} title={<span className="row-flex"><i className="dot lg" style={{ background: a.color }} aria-hidden /><NameEdit value={a.name} onSave={(name) => act.area.update(a, { name })} label="Area name" /></span>}
        tools={<AreaTools a={a} onGone={() => nav('/areas')} />} />
      <div className="stack s4">
        <div className="panel capture-panel"><CaptureBox scope={{ defaults: { areaId: a.id }, label: a.name }} compact placeholder={`Add to ${a.name}…`} /></div>
        {projects.length > 0 && (
          <section>
            <div className="section-title">Projects</div>
            <div className="project-grid">
              {projects.map((p) => {
                const pr = progressOf(byProject.get(String(canon(data, p.id))) ?? []);
                return (
                  <Link key={String(p.id)} to={`/projects/${String(p.id)}`} className="project-card">
                    <div className="pc-top"><Folder aria-hidden /><b>{p.name}</b></div>
                    <div className="progress"><i style={{ width: `${pr.pct}%` }} /></div>
                    <div className="pc-meta"><span className="tnum">{pr.all ? `${pr.done} of ${pr.all} done` : 'No tasks yet'}</span></div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
        <section className="panel">
          <div className="group-head"><h2>Tasks</h2><span className="lane-count tnum">{loose.length}</span></div>
          {loose.length ? <Rows tasks={loose} day={day} opts={{ hideProject: true }} nest /> : <p className="dim small">Tasks in {a.name} that aren’t part of a project show here.</p>}
        </section>
      </div>
    </>
  );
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
