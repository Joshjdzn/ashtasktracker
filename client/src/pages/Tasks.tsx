// All tasks, filtered the way you'd say it, grouped and sorted; and saved
// views, which are the same thing with a name. The filter is plain text:
//   #errands due:week     @Sam is:waiting     project:"Move apartment" !must
// so a view can be read, edited and shared like a search.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Bookmark, Filter, HelpCircle, Pin, PinOff, Trash2 } from 'lucide-react';
import { GROUP_BYS, SORT_BYS, type GroupBy, type SortBy } from '../../../shared/tasks/model';
import { IS_VALUES, groupTasks, matchesQuery, parseQuery, sortTasks } from '../../../shared/tasks/filter';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay, useFilterCtx } from '../store/react';
import { allLiveTasks } from '../store/select';
import { Rows } from '../components/Lists';
import { Popover, usePopover } from '../components/Popover';
import { useCaptureScope } from '../components/QuickAdd';
import { Button, Dialog, Empty, Field, PageHead } from '../components/ui';
import { dayHeading } from '../format';

export const GROUP_LABEL: Record<(typeof GROUP_BYS)[number], string> = { none: 'No grouping', area: 'Area', project: 'Project', day: 'Day', priority: 'Priority', status: 'Status', tag: 'Tag', section: 'Section', person: 'Person' };
export const SORT_LABEL: Record<(typeof SORT_BYS)[number], string> = { smart: 'Most pressing', due: 'Deadline', scheduled: 'Date', created: 'Newest', title: 'Title', priority: 'Priority', manual: 'Your order' };
const QUICK = [
  { label: 'Overdue', q: 'is:overdue' }, { label: 'No date', q: 'is:unscheduled' }, { label: 'Waiting', q: 'is:waiting' },
  { label: 'Promises', q: 'is:commitment' }, { label: 'Someday', q: 'is:someday' }, { label: 'Done', q: 'is:done' },
];

export function TasksPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const group = (params.get('group') as GroupBy | null) ?? 'project';
  const sort = (params.get('sort') as SortBy | null) ?? 'smart';
  const set = (patch: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) p.set(k, v); else p.delete(k); }
    setParams(p, { replace: true });
  };
  const [saving, setSaving] = useState(false);
  useCaptureScope(null);
  return (
    <>
      <PageHead title="All tasks" tools={<Button icon={<Bookmark aria-hidden />} onClick={() => setSaving(true)} disabled={!q.trim()}>Save as a view</Button>} />
      <TaskQuery q={q} group={group} sort={sort} onChange={(next) => set({ q: next.q ?? q, group: next.group ?? group, sort: next.sort ?? sort })} />
      <SaveView open={saving} onClose={() => setSaving(false)} q={q} group={group} sort={sort} />
    </>
  );
}

/** A saved view: its query, editable in place; changes save with one click. */
export function ViewPage() {
  const { id } = useParams();
  const data = useData();
  const act = useActions();
  const nav = useNavigate();
  const v = find(data, data.views, id && /^\d+$/.test(id) ? Number(id) : id);
  const [draft, setDraft] = useState<{ q: string; group: GroupBy; sort: SortBy } | null>(null);
  useEffect(() => { setDraft(null); }, [id]);
  useCaptureScope(null);
  if (!v || v.deletedAt) return <Empty icon={<Filter aria-hidden />} title="That view isn’t here">It may have been removed.</Empty>;
  const cur = draft ?? { q: v.query, group: v.groupBy, sort: v.sort };
  const changed = draft && (draft.q !== v.query || draft.group !== v.groupBy || draft.sort !== v.sort);
  return (
    <>
      <PageHead title={v.name} crumbs={<span>View</span>} tools={(
        <>
          {changed && <Button variant="primary" onClick={() => { act.view.update(v, { query: cur.q, groupBy: cur.group, sort: cur.sort }, `Updated the view “${v.name}”`); setDraft(null); }}>Save changes</Button>}
          <Button variant="ghost" icon={v.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />} onClick={() => act.view.update(v, { pinned: !v.pinned }, v.pinned ? 'Removed from the sidebar' : 'Pinned to the sidebar')}>{v.pinned ? 'Unpin' : 'Pin'}</Button>
          <Button variant="ghost" icon={<Trash2 aria-hidden />} onClick={() => { act.view.remove(v); nav('/tasks'); }} aria-label="Remove the view" />
        </>
      )} />
      <TaskQuery q={cur.q} group={cur.group} sort={cur.sort} onChange={(next) => setDraft({ ...cur, ...next })} />
    </>
  );
}

function TaskQuery({ q, group, sort, onChange }: { q: string; group: GroupBy; sort: SortBy; onChange: (n: Partial<{ q: string; group: GroupBy; sort: SortBy }>) => void }) {
  const data = useData();
  const day = useDay();
  const ctx = useFilterCtx();
  const help = usePopover();
  const [text, setText] = useState(q);
  useEffect(() => { setText(q); }, [q]);
  // typing filters after a short pause; the latest props are read when it fires
  const latest = useRef({ q, onChange });
  latest.current = { q, onChange };
  useEffect(() => {
    const t = window.setTimeout(() => { if (text !== latest.current.q) latest.current.onChange({ q: text }); }, 200);
    return () => window.clearTimeout(t);
  }, [text]);
  const parsed = useMemo(() => parseQuery(q), [q]);
  const groups = useMemo(() => {
    const list = allLiveTasks(data).filter((t) => matchesQuery(t, parsed, ctx));
    return groupTasks(sortTasks(list, sort, ctx), group, ctx);
  }, [data, parsed, ctx, sort, group]);
  const count = groups.reduce((n, g) => n + g.tasks.length, 0);
  const toggle = (clause: string) => {
    const has = q.split(/\s+/).includes(clause);
    const next = has ? q.split(/\s+/).filter((w) => w !== clause).join(' ') : `${q} ${clause}`.trim();
    setText(next);
    onChange({ q: next });
  };
  return (
    <div className="stack s4">
      <div className="panel filter-panel">
        <div className="filter-row">
          <div className="filter-input">
            <Filter aria-hidden />
            <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter: words, #tag, @person, due:week, is:waiting…" aria-label="Filter" spellCheck={false} />
            <button ref={help.anchor} className="icon-btn" onClick={help.toggle} aria-label="How to filter"><HelpCircle aria-hidden /></button>
          </div>
          <label className="sr-only" htmlFor="group-by">Group by</label>
          <select id="group-by" className="select compact" value={group} onChange={(e) => onChange({ group: e.target.value as GroupBy })}>
            {GROUP_BYS.filter((g) => g !== 'section').map((g) => <option key={g} value={g}>{g === 'none' ? GROUP_LABEL[g] : `By ${GROUP_LABEL[g].toLowerCase()}`}</option>)}
            {ctx.fields?.filter((f) => !f.deletedAt && (f.type === 'select' || f.type === 'multi_select' || f.type === 'checkbox')).map((f) => <option key={String(f.id)} value={`field:${String(f.id)}`}>By {f.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="sort-by">Sort by</label>
          <select id="sort-by" className="select compact" value={sort} onChange={(e) => onChange({ sort: e.target.value as SortBy })}>
            {SORT_BYS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
            {ctx.fields?.filter((f) => !f.deletedAt).map((f) => <option key={String(f.id)} value={`field:${String(f.id)}`}>{f.name}</option>)}
          </select>
        </div>
        <div className="quick-filters">
          {QUICK.map((f) => <button key={f.q} className={`qf ${q.split(/\s+/).includes(f.q) ? 'on' : ''}`} aria-pressed={q.split(/\s+/).includes(f.q)} onClick={() => toggle(f.q)}>{f.label}</button>)}
          <span className="dim small tnum">{count} task{count === 1 ? '' : 's'}</span>
        </div>
        <Popover anchor={help.anchor} open={help.open} onClose={help.hide} label="How to filter" width={360}>
          <div className="filter-help">
            <p>Combine any of these. A <code>-</code> in front means “not”.</p>
            <dl>
              <dt><code>#errands</code> <code>@Sam</code></dt><dd>a tag, a person</dd>
              <dt><code>project:Move</code> <code>area:Home</code></dt><dd>where it lives (the start of the name is enough)</dd>
              <dt><code>due:week</code> <code>due:&lt;3d</code> <code>due:overdue</code></dt><dd>deadlines (also <code>scheduled:</code>, <code>available:</code>; values today, tomorrow, none, any, a date)</dd>
              <dt><code>!high</code> <code>!must</code></dt><dd>priority; must or optional today</dd>
              <dt><code>channel:whatsapp</code></dt><dd>how to reply</dd>
              <dt><code>field:Amount&gt;100</code> <code>field:Room=Kitchen</code> <code>-field:Paid</code></dt><dd>your fields (Settings → Fields): =, !=, &gt;, &lt;, ~ (contains); alone, “has a value”</dd>
              <dt><code>is:…</code></dt><dd>{IS_VALUES.join(', ')}</dd>
            </dl>
            <p className="dim">Other words search titles, notes and checklists, typos and all.</p>
          </div>
        </Popover>
      </div>
      {count === 0 ? (
        <div className="panel"><Empty icon={<Filter aria-hidden />} title="No tasks match">Try fewer words, or remove a filter.</Empty></div>
      ) : groups.map((g) => (
        <section key={g.key} className="panel" aria-label={g.label || 'Tasks'}>
          {g.label && <div className="group-head"><h2>{group === 'day' && /^\d{4}-/.test(g.label) ? dayHeading(g.label, day.today) : g.label}</h2><span className="lane-count tnum">{g.tasks.length}</span></div>}
          <Rows tasks={g.tasks} day={day} opts={{ hideProject: group === 'project' }} />
        </section>
      ))}
    </div>
  );
}

function SaveView({ open, onClose, q, group, sort }: { open: boolean; onClose: () => void; q: string; group: GroupBy; sort: SortBy }) {
  const act = useActions();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const save = () => {
    if (!name.trim()) return;
    const ref = act.view.create({ name: name.trim(), query: q, groupBy: group, sort });
    onClose();
    setName('');
    nav(`/views/${String(ref)}`);
  };
  return (
    <Dialog open={open} onClose={onClose} title="Save as a view" sub="It appears in the sidebar, and stays up to date as tasks change."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} disabled={!name.trim()}>Save</Button></>}>
      <Field label="Name" htmlFor="view-name">
        <input id="view-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Errands this week" autoFocus
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
      </Field>
      <p className="note"><code>{q}</code></p>
    </Dialog>
  );
}
