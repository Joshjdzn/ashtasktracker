// How you look at a project: as a List, a Board or a Timeline, filtered,
// grouped, zoomed. Your current setup is remembered on this device; a setup
// you want to keep (or use on your other devices) is saved as a view of the
// project, which sits here as a tab.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Columns3, GanttChartSquare, List, MoreHorizontal, Save, Trash2 } from 'lucide-react';
import { type GroupBy, LAYOUTS, type Layout, type Project, type Ref, type SavedView, type Zoom } from '../../../shared/tasks/model';
import { BOARD_GROUPS } from '../../../shared/tasks/board';
import { useActions } from '../store/actions';
import { canon, sameRef } from '../store/local';
import { useData } from '../store/react';
import { fieldList, viewList } from '../store/select';
import { Menu, Popover, usePopover } from './Popover';
import { Button, Dialog } from './ui';

/** cardFields null: the fields the project shows (its settings) */
export interface ViewState { layout: Layout; groupBy: GroupBy; zoom: Zoom; q: string; showDone: boolean; cardFields: Ref[] | null; viewId: string | null }

const LAYOUT_LABEL: Record<Layout, string> = { list: 'List', board: 'Board', timeline: 'Timeline' };
const LAYOUT_ICON: Record<Layout, typeof List> = { list: List, board: Columns3, timeline: GanttChartSquare };
const GROUP_LABEL: Record<(typeof BOARD_GROUPS)[number], string> = { section: 'Section', status: 'Status', priority: 'Priority', person: 'Who it’s with' };
const ZOOM_LABEL: Record<Zoom, string> = { day: 'Days', week: 'Weeks', month: 'Months' };

const storageKey = (p: Project | undefined) => (p ? `at.pview:${String(p.key ?? p.id)}` : '');
function readSaved(p: Project | undefined): Partial<ViewState> {
  try { return JSON.parse(localStorage.getItem(storageKey(p)) ?? '{}') as Partial<ViewState>; } catch { return {}; }
}

/** The project's current view: from the address (?layout=board), else what you last used here, else its list. */
export function useProjectView(p: Project | undefined) {
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get('layout');
  const [state, setState] = useState<ViewState>(() => ({
    layout: 'list', groupBy: 'section', zoom: 'week', q: '', showDone: false, cardFields: null, viewId: null, ...readSaved(p),
    ...(fromUrl && (LAYOUTS as readonly string[]).includes(fromUrl) ? { layout: fromUrl as Layout } : {}),
  }));
  useEffect(() => {
    if (!p) return;
    try { localStorage.setItem(storageKey(p), JSON.stringify(state)); } catch { /* remembered for this visit only */ }
  }, [p, state]);
  const set = (patch: Partial<ViewState>) => {
    setState((s) => ({ ...s, ...patch }));
    if (patch.layout) {
      const next = new URLSearchParams(params);
      next.set('layout', patch.layout);
      setParams(next, { replace: true });
    }
  };
  return { state, set };
}

/** A saved view's setup, as a view state. */
const fromView = (v: SavedView): Partial<ViewState> => ({
  layout: v.layout, groupBy: v.groupBy === 'none' ? 'section' : v.groupBy, q: v.query, zoom: v.options.zoom ?? 'week', showDone: v.options.showDone ?? false,
  cardFields: v.options.cardFields ?? null, viewId: String(v.id),
});

export function ViewBar({ p, state, set }: { p: Project; state: ViewState; set: (s: Partial<ViewState>) => void }) {
  const data = useData();
  const act = useActions();
  const more = usePopover();
  const [naming, setNaming] = useState<string | null>(null);
  const [text, setText] = useState(state.q);
  useEffect(() => { setText(state.q); }, [state.q]);
  // typing filters after a short pause; the latest values are read when it fires
  const latest = useRef({ q: state.q, set });
  latest.current = { q: state.q, set };
  useEffect(() => {
    const t = window.setTimeout(() => { if (text !== latest.current.q) latest.current.set({ q: text }); }, 200);
    return () => window.clearTimeout(t);
  }, [text]);
  const views = useMemo(() => viewList(data).filter((v) => v.projectId != null && sameRef(data, v.projectId, p.id)), [data, p.id]);
  const current = views.find((v) => state.viewId != null && sameRef(data, v.id, state.viewId as Ref));
  const fields = fieldList(data);
  const groupFields = fields.filter((f) => f.type === 'select' || f.type === 'multi_select' || f.type === 'checkbox');
  const cards = state.cardFields ?? p.fieldIds;
  const setup = { layout: state.layout, groupBy: state.groupBy, sort: 'manual' as const, query: state.q, options: { zoom: state.zoom, showDone: state.showDone, cardFields: cards } };
  const changed = current && (current.layout !== state.layout || current.query !== state.q || current.groupBy !== state.groupBy
    || (current.options.zoom ?? 'week') !== state.zoom || (current.options.showDone ?? false) !== state.showDone
    || JSON.stringify((current.options.cardFields ?? []).map(String)) !== JSON.stringify(cards.map((r) => String(canon(data, r)))));

  return (
    <div className="viewbar">
      <div className="seg" role="radiogroup" aria-label="Show the project as">
        {LAYOUTS.map((l) => {
          const Icon = LAYOUT_ICON[l];
          return <button key={l} role="radio" aria-checked={state.layout === l} className={state.layout === l ? 'on' : ''} onClick={() => set({ layout: l, viewId: null })}><Icon aria-hidden />{LAYOUT_LABEL[l]}</button>;
        })}
      </div>
      {views.length > 0 && (
        <div className="view-tabs" role="list" aria-label="Saved views">
          {views.map((v) => (
            <button key={String(v.id)} role="listitem" className={`mchip btnish ${v === current ? 'lavender' : 'plain'}`} aria-pressed={v === current}
              onClick={() => set(fromView(v))}>{v.name}</button>
          ))}
        </div>
      )}
      <input className="input sm view-filter" value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter: words, @person, #tag, field:Room=Kitchen" aria-label="Filter this project" />
      {state.layout === 'board' && (
        <select className="select compact" value={state.groupBy} onChange={(e) => set({ groupBy: e.target.value as GroupBy })} aria-label="Columns by">
          {BOARD_GROUPS.map((g) => <option key={g} value={g}>Columns: {GROUP_LABEL[g]}</option>)}
          {groupFields.map((f) => <option key={String(f.id)} value={`field:${String(f.id)}`}>Columns: {f.name}</option>)}
        </select>
      )}
      {state.layout === 'timeline' && (
        <div className="seg" role="radiogroup" aria-label="Zoom">
          {(['day', 'week', 'month'] as const).map((z) => <button key={z} role="radio" aria-checked={state.zoom === z} className={state.zoom === z ? 'on' : ''} onClick={() => set({ zoom: z })}>{ZOOM_LABEL[z]}</button>)}
        </div>
      )}
      {changed && <Button variant="sm" icon={<Save aria-hidden />} onClick={() => act.view.update(current!, setup, `Updated the view ${current!.name}`)}>Save changes</Button>}
      <button ref={more.anchor} className="icon-btn" aria-label="View options" onClick={more.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={more.anchor} open={more.open} onClose={more.hide} label="View options" width={300}>
        <Menu close={more.hide} items={[
          { label: state.showDone ? 'Hide finished tasks' : 'Show finished tasks', run: () => set({ showDone: !state.showDone }) },
          ...fields.map((f) => ({ label: `${cards.some((r) => sameRef(data, r, f.id)) ? 'Hide' : 'Show'} ${f.name} on cards and rows`, keepOpen: true,
            run: () => set({ cardFields: cards.some((r) => sameRef(data, r, f.id)) ? cards.filter((r) => !sameRef(data, r, f.id)) : [...cards, f.id] }) })),
          { label: 'Save as a view…', icon: <Save aria-hidden />, run: () => setNaming('') },
          current ? { label: `Delete the view “${current.name}”`, icon: <Trash2 aria-hidden />, danger: true, run: () => { act.view.remove(current); set({ viewId: null }); } } : null,
        ]} />
      </Popover>
      <Dialog open={naming !== null} onClose={() => setNaming(null)} title="Save this view" sub="It appears here as a tab, on all your devices."
        footer={<><Button variant="primary" disabled={!naming?.trim()} onClick={() => { const ref = act.view.create({ name: naming!.trim(), projectId: p.id, ...setup }); set({ viewId: String(ref) }); setNaming(null); }}>Save</Button>
          <Button variant="ghost" onClick={() => setNaming(null)}>Cancel</Button></>}>
        <input className="input" autoFocus value={naming ?? ''} onChange={(e) => setNaming(e.target.value)} placeholder={`e.g. “${LAYOUT_LABEL[state.layout]} by ${state.layout === 'board' ? 'section' : 'week'}”`} aria-label="View name" />
      </Dialog>
    </div>
  );
}
