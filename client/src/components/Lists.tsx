// Lists of tasks: a titled lane (a panel) and rows, with subtasks shown under
// their parent when both are in the list.

import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Task } from '../../../shared/tasks/model';
import type { DayContext } from '../../../shared/tasks/state';
import { canon } from '../store/local';
import { useData } from '../store/react';
import { type RowOpts, type RowOrder, TaskRow } from './TaskRow';
import { Button } from './ui';

/**
 * A long list shows this many rows at first (each with its subtasks), and the rest a press away: ten years of open
 * tasks rendered at once took seconds on a phone (docs/performance.md). Reorderable lists (a project's List) show all.
 */
export const FIRST_ROWS = 100;

/**
 * Rows, with subtasks under their parents when `nest` is on. With `order` (a project's List), each top-level row can be
 * moved; its subtasks go with it.
 */
export function Rows({ tasks, day, opts, nest, reasons, order }: {
  tasks: Task[]; day: DayContext; opts?: RowOpts; nest?: boolean; reasons?: Map<Task, string | null>; order?: Omit<RowOrder, 'index' | 'size'>;
}) {
  const data = useData();
  const [shown, setShown] = useState(FIRST_ROWS);
  const more = (total: number) => (order || total <= shown ? null : (
    <div className="trows-more">
      <Button variant="ghost sm" onClick={() => setShown((n) => n + FIRST_ROWS)}>Show {Math.min(FIRST_ROWS, total - shown)} more</Button>
      <Button variant="ghost sm" onClick={() => setShown(total)}>Show all {total}</Button>
    </div>
  ));
  const limit = order ? Infinity : shown;
  if (!nest) {
    return (
      <>
        <div className="trows" role="list">{tasks.slice(0, limit).map((t) => <TaskRow key={String(t.key ?? t.id)} task={t} day={day} opts={{ ...opts, reason: reasons?.get(t) ?? opts?.reason }} />)}</div>
        {more(tasks.length)}
      </>
    );
  }
  // subtasks under their parents (when the parent is in this list too), in list order
  const ids = new Set(tasks.map((t) => String(t.id)));
  const kids = new Map<string, Task[]>();
  const tops: Task[] = [];
  for (const t of tasks) {
    const p = t.parentId != null ? String(canon(data, t.parentId)) : null;
    if (p && ids.has(p)) { const list = kids.get(p); if (list) list.push(t); else kids.set(p, [t]); }
    else tops.push(t);
  }
  const out: ReactNode[] = [];
  const walk = (t: Task, depth: number, place?: RowOrder) => {
    out.push(<TaskRow key={String(t.key ?? t.id)} task={t} day={day} opts={{ ...opts, depth, reason: reasons?.get(t) ?? opts?.reason, order: place }} />);
    for (const k of kids.get(String(t.id)) ?? []) walk(k, depth + 1);
  };
  for (const [i, t] of tops.slice(0, limit).entries()) walk(t, 0, order ? { ...order, index: i, size: tops.length } : undefined);
  return (
    <>
      <div className="trows" role="list">{out}</div>
      {more(tops.length)}
    </>
  );
}

export function Lane({ title, tone, count, sub, tools, children, collapsible, defaultOpen = true, id }: {
  title: string; tone?: 'salmon' | 'yellow' | 'lavender' | 'cyan' | 'mint' | 'pink'; count?: number; sub?: ReactNode; tools?: ReactNode;
  children: ReactNode; collapsible?: boolean; defaultOpen?: boolean; id?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const head = (
    <>
      {tone && <i className={`lane-dot ${tone}`} aria-hidden />}
      <h2>{title}</h2>
      {count !== undefined && <span className="lane-count tnum">{count}</span>}
      {collapsible && <ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden />}
    </>
  );
  return (
    <section className="panel lane" id={id} aria-label={title}>
      <div className="lane-head">
        {collapsible ? <button className="lane-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{head}</button> : <div className="lane-title">{head}</div>}
        {tools && <div className="tools">{tools}</div>}
      </div>
      {sub && open && <p className="lane-sub">{sub}</p>}
      {open && children}
    </section>
  );
}
