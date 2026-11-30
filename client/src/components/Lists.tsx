// Lists of tasks: a titled lane (a panel) and rows, with subtasks shown under
// their parent when both are in the list.

import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Task } from '../../../shared/tasks/model';
import type { DayContext } from '../../../shared/tasks/state';
import { canon } from '../store/local';
import { useData } from '../store/react';
import { type RowOpts, TaskRow } from './TaskRow';

export function Rows({ tasks, day, opts, nest, reasons }: { tasks: Task[]; day: DayContext; opts?: RowOpts; nest?: boolean; reasons?: Map<Task, string | null> }) {
  const data = useData();
  if (!nest) {
    return <div className="trows" role="list">{tasks.map((t) => <TaskRow key={String(t.key ?? t.id)} task={t} day={day} opts={{ ...opts, reason: reasons?.get(t) ?? opts?.reason }} />)}</div>;
  }
  // subtasks under their parents (when the parent is in this list too), in list order
  const ids = new Set(tasks.map((t) => String(t.id)));
  const kids = new Map<string, Task[]>();
  const tops: Task[] = [];
  for (const t of tasks) {
    const p = t.parentId != null ? String(canon(data, t.parentId)) : null;
    if (p && ids.has(p)) kids.set(p, [...(kids.get(p) ?? []), t]);
    else tops.push(t);
  }
  const out: ReactNode[] = [];
  const walk = (t: Task, depth: number) => {
    out.push(<TaskRow key={String(t.key ?? t.id)} task={t} day={day} opts={{ ...opts, depth, reason: reasons?.get(t) ?? opts?.reason }} />);
    for (const k of kids.get(String(t.id)) ?? []) walk(k, depth + 1);
  };
  for (const t of tops) walk(t, 0);
  return <div className="trows" role="list">{out}</div>;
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
