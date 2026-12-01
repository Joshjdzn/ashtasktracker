// While tasks are selected: change them all at once, as one action (one Undo).

import { useNavigate } from 'react-router-dom';
import { ArrowRightLeft, CalendarDays, Check, Crosshair, Hash, Sofa, Sun, Sunrise, Trash2, X } from 'lucide-react';
import { focusPath } from '../pages/Focus';
import type { Ref, Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { DatePanel, quickDates } from './DatePanel';
import { MoveMenu } from './MovePicker';
import { Picker } from './Picker';
import { Popover, usePopover } from './Popover';
import { useSelection } from './Selection';

export function BulkBar() {
  const sel = useSelection();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const navigate = useNavigate();
  const date = usePopover();
  const move = usePopover();
  const tag = usePopover();
  const tasks = [...sel.ids].map((id) => find(data, data.tasks, /^\d+$/.test(id) ? Number(id) : (id as Ref))).filter((t): t is Task => !!t && !t.deletedAt);
  if (!tasks.length) return null;
  const q = quickDates(day.today, day.weekStart);
  const after = (fn: () => void) => () => { fn(); sel.clear(); };
  return (
    <div className="bulkbar" role="toolbar" aria-label={`${tasks.length} selected`}>
      <span className="bulk-count"><b className="tnum">{tasks.length}</b> selected</span>
      <div className="bulk-actions">
        <button onClick={after(() => act.completeMany(tasks))}><Check aria-hidden />Done</button>
        <button onClick={after(() => { void navigate(focusPath(tasks.filter((t) => !t.completedAt).map((t) => t.id))); })}><Crosshair aria-hidden />Focus</button>
        <button onClick={after(() => act.schedule(tasks, q.today, null, 'Moved to Today'))}><Sun aria-hidden />Today</button>
        <button onClick={after(() => act.schedule(tasks, q.tomorrow, null, 'Moved to Tomorrow'))}><Sunrise aria-hidden />Tomorrow</button>
        <button ref={date.anchor} onClick={date.toggle}><CalendarDays aria-hidden />Date…</button>
        <button ref={move.anchor} onClick={move.toggle}><ArrowRightLeft aria-hidden />Move…</button>
        <button ref={tag.anchor} onClick={tag.toggle}><Hash aria-hidden />Tag…</button>
        <button onClick={after(() => act.setStatus(tasks, 'someday', `Moved ${tasks.length} to Someday`))}><Sofa aria-hidden />Someday</button>
        <button className="danger" onClick={after(() => act.remove(tasks))}><Trash2 aria-hidden />Trash</button>
      </div>
      <button className="icon-btn" onClick={sel.clear} aria-label="Clear the selection"><X aria-hidden /></button>
      <Popover anchor={date.anchor} open={date.open} onClose={date.hide} label="Schedule" width={330}>
        <DatePanel kind="scheduled" value={null} onPick={(v) => { date.hide(); act.schedule(tasks, v.date, v.time); sel.clear(); }} />
      </Popover>
      <Popover anchor={move.anchor} open={move.open} onClose={move.hide} label="Move to" width={340}>
        <MoveMenu tasks={tasks} done={() => { move.hide(); sel.clear(); }} />
      </Popover>
      <Popover anchor={tag.anchor} open={tag.open} onClose={tag.hide} label="Add a tag" width={280}>
        <Picker placeholder="Add a tag to all" options={data.tags.map((t) => ({ id: t, label: `#${t}` }))}
          onPick={(t) => { tag.hide(); addTag(t); }} onCreate={(t) => { tag.hide(); addTag(t.replace(/^#/, '').replace(/\s+/g, '-')); }} createLabel={(t) => `New tag #${t.replace(/^#/, '')}`} />
      </Popover>
    </div>
  );

  function addTag(t: string) {
    // each task keeps its own tags, plus this one. Tasks with the same tags
    // change together, so the usual case (none yet, or the same ones) is one action, one Undo.
    const groups = new Map<string, Task[]>();
    for (const x of tasks.filter((y) => !y.tags.some((z) => z.toLowerCase() === t.toLowerCase()))) {
      const k = x.tags.map((z) => z.toLowerCase()).sort().join('\n');
      groups.set(k, [...(groups.get(k) ?? []), x]);
    }
    for (const g of groups.values()) act.updateMany(g, { tags: [...g[0]!.tags, t] }, `Tagged ${g.length === 1 ? `“${g[0]!.title}”` : `${g.length} tasks`} #${t}`);
    sel.clear();
  }
}
