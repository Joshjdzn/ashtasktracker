// One task in a list: a check you can't miss (44 px), the title, and only the
// facts that are set (when, the deadline, where it lives, who it involves,
// checklist progress). Tap to open; ⌘-click, x or a long press to select.
// Keys on a focused row: d done, t today, m tomorrow, s someday, ⌫ trash.

import { memo, useMemo, useRef, type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  AlarmClock, ArrowDown, ArrowRightLeft, ArrowUp, ArrowUpDown, Ban, CalendarClock, CalendarDays, Check, CircleDashed, Clock3, Flag, Folder, Hourglass, Lock, MessageCircle,
  MoreHorizontal, NotebookText, Sofa, Sun, Sunrise, Timer, Trash2, Users, Diamond, Paperclip } from 'lucide-react';
import { CHANNEL_LABEL, type Ref, type Task } from '../../../shared/tasks/model';
import { derive, type Attention, type DayContext } from '../../../shared/tasks/state';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { childCounts, taskById } from '../store/select';
import { type CustomField, formatValue } from '../../../shared/fields';
import { valueOf } from '../../../shared/tasks/filter';
import { useData } from '../store/react';
import { dayInline, dayLabel, dayOfInstant, minutesLabel, timeLabel, whenInline, whenLabel } from '../format';
import { quickDates } from './DatePanel';
import { Menu, Popover, usePopover } from './Popover';
import { useSelection, visibleRows } from './Selection';
import { MoveMenu } from './MovePicker';

export interface RowOpts {
  /** custom fields to show as chips (a project's view chooses them) */
  fields?: CustomField[];
  /** hide the date chip when the list is already about that day */
  hideDate?: boolean;
  /** hide the project chip inside that project */
  hideProject?: boolean;
  /** hide the section chip inside that section */
  hideSection?: boolean;
  reason?: Attention['reason'];
  depth?: number;
  /** the Inbox: Today, Tomorrow and Move right on the row (desktop) */
  triage?: boolean;
  /** a project's List: the row can be moved (dragged, Alt+arrows, or Move up/down in its menu) */
  order?: RowOrder;
  /** the id of what explains the row (What to do first's reasons), read after its title */
  describedBy?: string;
}

/** Where a row sits in a project's List, and how to move it (plan.md R28; the same order as the Board). */
export interface RowOrder {
  group: string;
  index: number;
  size: number;
  /** the List's groups in the order shown, with how many rows each has */
  groups: { key: string; label: string; size: number }[];
  move: (t: Task, to: string, index: number) => void;
  onDragStart: (e: React.DragEvent, t: Task, group: string) => void;
  onDragEnd: () => void;
}

/** Alt+↑/↓ in a project's List: one place up or down, into the end or start of the next group at the edges. */
function keyMove(o: RowOrder, t: Task, dir: -1 | 1): boolean {
  if (dir < 0 && o.index > 0) { o.move(t, o.group, o.index - 1); return true; }
  if (dir > 0 && o.index < o.size - 1) { o.move(t, o.group, o.index + 1); return true; }
  const gi = o.groups.findIndex((g) => g.key === o.group);
  const next = o.groups[gi + dir];
  if (!next) return false;
  o.move(t, next.key, dir < 0 ? next.size : 0);
  return true;
}

/** Open a task in the side panel (desktop) or the sheet (phone). */
export function useOpenTask() {
  const nav = useNavigate();
  const loc = useLocation();
  return (ref: Ref) => {
    const p = new URLSearchParams(loc.search);
    const already = p.has('task');
    p.set('task', String(ref));
    // the first open adds a history entry (so Back closes it); switching tasks replaces it
    nav({ pathname: loc.pathname, search: p.toString() }, { replace: already, state: already ? loc.state : { panel: true } });
  };
}

export const TaskRow = memo(function TaskRow({ task, day, opts = {} }: { task: Task; day: DayContext; opts?: RowOpts }) {
  const data = useData();
  const act = useActions();
  const sel = useSelection();
  const open = useOpenTask();
  const loc = useLocation();
  const menu = usePopover();
  const press = useRef<number>(0);
  const pressed = useRef(false);
  const id = String(task.id);
  const selected = sel.has(id);
  const current = new URLSearchParams(loc.search).get('task');
  const active = current != null && sameRef(data, current as Ref, task.id);
  const d = useMemo(() => derive(task, day, taskById(data)), [task, day, data]);
  const done = task.status === 'done';
  const closed = done || task.status === 'canceled' || task.status === 'skipped';

  const subtasks = childCounts(data).get(String(task.id)) ?? { open: 0, all: 0 };

  const onRowClick = (e: React.MouseEvent) => {
    if (pressed.current) { pressed.current = false; return; }
    if (e.shiftKey) { sel.range(id); return; }
    if (e.metaKey || e.ctrlKey || sel.ids.size) { sel.toggle(id); return; }
    open(task.id);
  };
  const q = quickDates(day.today, day.weekStart);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target === e.currentTarget && opts.order && e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (keyMove(opts.order, task, e.key === 'ArrowUp' ? -1 : 1)) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-task-row="${id}"]`)?.focus());
      return;
    }
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const rows = () => visibleRows();
    const go = (dir: number) => { const r = rows(); const i = r.indexOf(e.currentTarget as HTMLElement); r[Math.max(0, Math.min(r.length - 1, i + dir))]?.focus(); };
    const targets = () => (selected && sel.ids.size > 1 ? [...sel.ids].map((x) => find(data, data.tasks, x)).filter((t): t is Task => !!t) : [task]);
    if (k === 'Enter' || k === 'o' || k === 'e') { e.preventDefault(); open(task.id); }
    else if (k === 'ArrowDown' || k === 'j') { e.preventDefault(); go(1); }
    else if (k === 'ArrowUp' || k === 'k') { e.preventDefault(); go(-1); }
    else if (k === 'x') { e.preventDefault(); sel.toggle(id); }
    else if (k === 'd') { e.preventDefault(); const list = targets(); if (list.length > 1) act.completeMany(list); else act.toggle(task); }
    else if (k === 't') { e.preventDefault(); act.schedule(targets(), q.today, null, 'Moved to Today'); }
    else if (k === 'm') { e.preventDefault(); act.schedule(targets(), q.tomorrow, null, 'Moved to Tomorrow'); }
    else if (k === 's') { e.preventDefault(); act.setStatus(targets(), 'someday', 'Moved to Someday'); }
    else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); go(1); act.remove(targets()); }
  };
  const startPress = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    pressed.current = false;
    press.current = window.setTimeout(() => { pressed.current = true; sel.toggle(id); navigator.vibrate?.(10); }, 450);
  };
  const endPress = () => window.clearTimeout(press.current);

  const project = task.projectId != null ? find(data, data.projects, task.projectId) : undefined;
  const section = project && task.sectionId != null ? project.sections.find((s) => sameRef(data, s.id, task.sectionId)) : undefined;
  const area = !project && task.areaId != null ? find(data, data.areas, task.areaId) : undefined;
  const people = task.people.filter((p) => !sameRef(data, p.personId, day.selfId)).map((p) => ({ ...p, name: find(data, data.people, p.personId)?.name ?? 'Someone' }));
  const checklistDone = task.checklist.filter((c) => c.done).length;

  const chips: ReactNode[] = [];
  if (!closed) {
    if (d.overdue && task.deadlineDate) chips.push(<span key="od" className="mchip red"><Flag aria-hidden />Due {whenInline(task.deadlineDate, task.deadlineTime, day.today)}</span>);
    if (task.scheduledDate && !(opts.hideDate && task.scheduledDate === day.today && !task.scheduledTime)) {
      if (d.carriedOver) chips.push(<span key="co" className="mchip salmon"><CalendarClock aria-hidden />Since {dayLabel(task.scheduledDate, day.today)}</span>);
      else if (opts.hideDate && task.scheduledDate === day.today) chips.push(<span key="tm" className="mchip cyan"><Clock3 aria-hidden />{timeLabel(task.scheduledTime!)}{task.durationMin ? ` · ${minutesLabel(task.durationMin)}` : ''}</span>);
      else chips.push(<span key="sd" className={`mchip ${task.scheduledDate === day.today ? 'cyan' : ''}`}><CalendarDays aria-hidden />{whenLabel(task.scheduledDate, task.scheduledTime, day.today)}</span>);
    }
    if (task.deadlineDate && !d.overdue) chips.push(<span key="dl" className={`mchip ${d.dueToday ? 'yellow' : ''}`}><Flag aria-hidden />Due {whenInline(task.deadlineDate, task.deadlineTime, day.today)}</span>);
    if (d.notYetAvailable && task.availableDate) chips.push(<span key="av" className="mchip"><AlarmClock aria-hidden />From {whenLabel(task.availableDate, task.availableTime, day.today)}</span>);
    if (task.kind === 'milestone') chips.push(<span key="ms" className="mchip lavender"><Diamond aria-hidden />Milestone</span>);
    if (task.status === 'someday') chips.push(<span key="sm" className="mchip"><Sofa aria-hidden />Someday</span>);
    if (task.status === 'waiting') chips.push(<span key="wt" className="mchip lavender"><Hourglass aria-hidden />Waiting{task.waitingFor ? `: ${task.waitingFor}` : ''}</span>);
    if (d.blocked) chips.push(<span key="bl" className="mchip"><Lock aria-hidden />Waits for another task</span>);
    if (task.followUpDate) chips.push(<span key="fu" className={`mchip ${task.followUpDate <= day.today ? 'salmon' : 'cyan'}`}><CalendarClock aria-hidden />Follow up {dayInline(task.followUpDate, day.today)}</span>);
    if (task.expectedBy) chips.push(<span key="ex" className={`mchip ${task.expectedBy < day.today ? 'red' : ''}`}><Hourglass aria-hidden />Expected {dayInline(task.expectedBy, day.today)}</span>);
  } else if (task.completedAt && task.status === 'done') {
    // the day you did it, by your day (not the UTC date of the instant)
    const doneOn = dayOfInstant(task.completedAt, day);
    chips.push(<span key="dn" className="mchip mint"><Check aria-hidden />Done {dayInline(doneOn <= day.today ? doneOn : day.today, day.today)}</span>);
  } else if (task.status === 'canceled') chips.push(<span key="cn" className="mchip"><Ban aria-hidden />Canceled</span>);
  if (!opts.hideProject && project) chips.push(<span key="pj" className="mchip plain"><Folder aria-hidden />{project.name}{section ? ` › ${section.name}` : ''}</span>);
  else if (!opts.hideProject && area) chips.push(<span key="ar" className="mchip plain"><i className="dot" style={{ background: area.color }} aria-hidden />{area.name}</span>);
  else if (opts.hideProject && section && !opts.hideSection) chips.push(<span key="sc" className="mchip plain">{section.name}</span>);
  for (const p of people.slice(0, 3)) chips.push(<span key={`p${String(p.personId)}${p.role}`} className={`mchip ${p.role === 'waiting_on' || p.role === 'responsible' ? 'lavender' : p.role === 'promised_to' || p.role === 'requester' ? 'pink' : 'plain'}`}><Users aria-hidden />{personPhrase(p.name, p.role)}</span>);
  if (people.length > 3) chips.push(<span key="pp" className="mchip plain">+{people.length - 3}</span>);
  if (task.channel) chips.push(<span key="ch" className="mchip pink"><MessageCircle aria-hidden />{CHANNEL_LABEL[task.channel]}</span>);
  for (const tag of task.tags.slice(0, 4)) chips.push(<span key={`t${tag}`} className="mchip tag">#{tag}</span>);
  if (task.checklist.length) chips.push(<span key="cl" className="mchip plain tnum">{checklistDone}/{task.checklist.length}</span>);
  if (subtasks.all) chips.push(<span key="st" className="mchip plain tnum"><CircleDashed aria-hidden />{subtasks.open ? `${subtasks.open} of ${subtasks.all} left` : `${subtasks.all} done`}</span>);
  if (task.estimateMin && !closed) chips.push(<span key="es" className="mchip plain">~{minutesLabel(task.estimateMin)}</span>);
  for (const f of opts.fields ?? []) {
    const v = valueOf(task, f);
    if (v !== undefined) chips.push(<span key={`f${String(f.id)}`} className="mchip plain" title={f.name}>{f.type === 'checkbox' ? `${f.name}: ${formatValue(f, v)}` : formatValue(f, v)}</span>);
  }
  if (task.attachments.length) chips.push(<span key="at" className="mchip plain tnum"><Paperclip aria-hidden />{task.attachments.length}</span>);
  const timing = !!data.timer && sameRef(data, data.timer.taskId, task.id);
  if (timing) chips.push(<span key="tm" className="mchip cyan"><Timer aria-hidden />Timing</span>);
  else if (task.trackedMin > 0) chips.push(<span key="tr" className="mchip plain" title="Time recorded"><Timer aria-hidden />{minutesLabel(task.trackedMin)}</span>);
  if (task.description.trim()) chips.push(<NotebookText key="nt" className="mnote" aria-label="Has notes" />);

  return (
    <div
      className={`trow ${selected ? 'selected' : ''} ${active ? 'active' : ''} ${closed ? 'closed' : ''} prio-${task.priority}`}
      data-task-row={id} tabIndex={0} role="listitem" aria-label={task.title} aria-current={active || undefined}
      data-order-row={opts.order ? id : undefined} draggable={!!opts.order && !closed}
      onDragStart={opts.order && !closed ? (e) => opts.order!.onDragStart(e, task, opts.order!.group) : undefined} onDragEnd={opts.order?.onDragEnd}
      aria-describedby={opts.order ? `order-hint-${id}` : opts.describedBy}
      style={opts.depth ? { marginLeft: Math.min(opts.depth, 4) * 22 } : undefined}
      onClick={onRowClick} onKeyDown={onKey} onPointerDown={startPress} onPointerUp={endPress} onPointerLeave={endPress} onPointerCancel={endPress}
      onContextMenu={(e) => { if (sel.ids.size || pressed.current) e.preventDefault(); }}
    >
      <button
        className={`tcheck ${done ? 'on' : ''} ${d.necessity === 'must' && !closed ? 'must' : ''}`} aria-pressed={done}
        aria-label={done ? `Mark not done: ${task.title}` : `Mark done: ${task.title}`}
        onClick={(e) => { e.stopPropagation(); act.toggle(task); }}
      >
        <span className="ring">{done && <Check aria-hidden />}</span>
      </button>
      <div className="tmain">
        <div className="ttitle">{task.priority === 'urgent' ? <b className="prio" title="Urgent">!!</b> : task.priority === 'high' ? <b className="prio" title="High priority">!</b> : null}{task.title}</div>
        {chips.length > 0 && <div className="tmeta">{chips}</div>}
      </div>
      <div className="tside">
        {opts.reason && !closed && <span className="reason">{opts.reason}</span>}
        {opts.triage && !closed && (
          <span className="triage hide-phone">
            <button className="tri" onClick={(e) => { e.stopPropagation(); act.schedule([task], q.today, null, 'Moved to Today'); }} aria-label={`Today: ${task.title}`} title="Today (t)"><Sun aria-hidden /></button>
            <button className="tri" onClick={(e) => { e.stopPropagation(); act.schedule([task], q.tomorrow, null, 'Moved to Tomorrow'); }} aria-label={`Tomorrow: ${task.title}`} title="Tomorrow (m)"><Sunrise aria-hidden /></button>
            <button className="tri" onClick={(e) => { e.stopPropagation(); act.setStatus([task], 'someday', 'Moved to Someday'); }} aria-label={`Someday: ${task.title}`} title="Someday (s)"><Sofa aria-hidden /></button>
          </span>
        )}
        {opts.order && !closed && <OrderButton task={task} order={opts.order} />}
        <button ref={menu.anchor} className="tmore" aria-label={`More for ${task.title}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={(e) => { e.stopPropagation(); menu.toggle(); }}>
          <MoreHorizontal aria-hidden />
        </button>
        <Popover anchor={menu.anchor} open={menu.open} onClose={menu.hide} label={`Actions for ${task.title}`} width={260}>
          <RowMenu task={task} close={menu.hide} q={q} order={closed ? undefined : opts.order} />
        </Popover>
      </div>
      {opts.order && <span id={`order-hint-${id}`} className="sr-only">{opts.order.index + 1} of {opts.order.size} in {opts.order.groups.find((g) => g.key === opts.order!.group)?.label}. Alt and the arrow keys move it.</span>}
    </div>
  );
});

/** A phone's way to move a row in a project's List (no dragging there): up, down, or into another section. */
function OrderButton({ task, order }: { task: Task; order: RowOrder }) {
  const pop = usePopover();
  const gi = order.groups.findIndex((g) => g.key === order.group);
  return (
    <>
      <button ref={pop.anchor} className="torder" aria-label={`Move ${task.title}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={(e) => { e.stopPropagation(); pop.toggle(); }}>
        <ArrowUpDown aria-hidden />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.hide} label={`Move ${task.title}`} width={260}>
        <Menu close={pop.hide} items={[
          order.index > 0 || gi > 0 ? { label: 'Move up', icon: <ArrowUp aria-hidden />, run: () => keyMove(order, task, -1) } : null,
          order.index < order.size - 1 || gi < order.groups.length - 1 ? { label: 'Move down', icon: <ArrowDown aria-hidden />, run: () => keyMove(order, task, 1) } : null,
          ...order.groups.filter((g) => g.key !== order.group).map((g) => ({ label: `Move to ${g.label}`, run: () => order.move(task, g.key, g.size) })),
        ]} />
      </Popover>
    </>
  );
}

function RowMenu({ task, close, q, order }: { task: Task; close: () => void; q: ReturnType<typeof quickDates>; order?: RowOrder }) {
  const act = useActions();
  const move = usePopover();
  if (move.open) return <MoveMenu tasks={[task]} done={close} />;
  const gi = order ? order.groups.findIndex((g) => g.key === order.group) : -1;
  const ordering = order ? [
    order.index > 0 || gi > 0 ? { label: 'Move up', icon: <ArrowUp aria-hidden />, hint: 'Alt ↑', run: () => keyMove(order, task, -1) } : null,
    order.index < order.size - 1 || gi < order.groups.length - 1 ? { label: 'Move down', icon: <ArrowDown aria-hidden />, hint: 'Alt ↓', run: () => keyMove(order, task, 1) } : null,
    null,
  ] : [];
  return (
    <Menu close={close} items={[
      ...ordering,
      { label: 'Today', icon: <Sun aria-hidden />, hint: 't', run: () => act.schedule([task], q.today, null, 'Moved to Today') },
      { label: 'Tomorrow', icon: <Sunrise aria-hidden />, hint: 'm', run: () => act.schedule([task], q.tomorrow, null, 'Moved to Tomorrow') },
      { label: 'This weekend', icon: <Sofa aria-hidden />, run: () => act.schedule([task], q.weekend, null, 'Moved to the weekend') },
      { label: 'Next week', icon: <CalendarDays aria-hidden />, run: () => act.schedule([task], q.nextWeek, null, 'Moved to next week') },
      { label: 'Someday', icon: <Sofa aria-hidden />, hint: 's', run: () => act.setStatus([task], 'someday', 'Moved to Someday') },
      null,
      { label: 'Move to project…', icon: <ArrowRightLeft aria-hidden />, keepOpen: true, run: move.show },
      { label: 'Move to trash', icon: <Trash2 aria-hidden />, hint: '⌫', danger: true, run: () => act.remove([task]) },
    ]} />
  );
}

/** "promised Mom", "for Mom", "Sam’s doing it", "Sam owes you", "asked by Sam", "with Sam" */
export function personPhrase(name: string, role: string): string {
  switch (role) {
    case 'promised_to': return `promised ${name}`;
    case 'for': return `for ${name}`;
    case 'requester': return `asked by ${name}`;
    case 'responsible': return `${name}’s doing it`;
    case 'waiting_on': return `${name} owes you`;
    default: return `with ${name}`;
  }
}
