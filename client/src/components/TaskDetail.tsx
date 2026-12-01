// A task, opened: beside the list on desktop (so you can keep working down
// it), a full sheet on a phone. It shows only what's set. Everything else is
// one tap away under "Add" (the common things) and "More" (the rest).
// Every change saves at once, and the toast offers Undo.

import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlarmClock, ArrowLeft, Ban, BellRing, CalendarClock, CalendarDays, Check, ChevronDown, CircleDashed, Clock3, Crosshair, Diamond, Flag, Folder, Gauge, Hash, History, Hourglass, Inbox, Link2,
  ListChecks, Lock, MessageCircle, MoreHorizontal, NotebookText, Plus, Sofa, Sun, Sunrise, Timer, Trash2, Undo2, Users, X, CalendarRange, SlidersHorizontal, Paperclip,
} from 'lucide-react';
import { CHANNELS, CHANNEL_LABEL, PRIORITIES, ROLES, ROLE_LABEL, type Ref, type Role, type Task, TERMINAL } from '../../../shared/tasks/model';
import { derive } from '../../../shared/tasks/state';
import { api } from '../api';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { childIndex, fieldList, liveTasks, noteList, peopleList, taskById } from '../store/select';
import { FieldValues, SpanRow, fieldsFor } from './FieldValues';
import { Attachments } from './Attachments';
import { NotesLog } from './Notes';
import { ago, dayHeading, minutesLabel, stamp, timeLabel } from '../format';
import { useBoot } from './Shell';
import { DatePanel, quickDates } from './DatePanel';
import { MoveMenu } from './MovePicker';
import { Picker } from './Picker';
import { Menu, Popover, usePhone, usePopover } from './Popover';
import { Button } from './ui';
import { RecordedTime, TimerToggle } from './Timer';
import { DEFAULT_ITEM_NOTIFY, type ItemNotify, type Reminder, offsetText } from '../../../shared/notify';
import { focusPath } from '../pages/Focus';

type FieldKey = 'scheduled' | 'deadline' | 'available' | 'place' | 'tags' | 'people' | 'checklist' | 'subtasks' | 'notes'
  | 'priority' | 'necessity' | 'channel' | 'estimate' | 'waiting' | 'depends' | 'followup' | 'span' | 'fields' | 'files' | 'calendar';

// a task's appointments and time blocks (Phase 6): loaded when it has some, or you add one
const TaskCalendar = lazy(() => import('./TaskCalendar').then((m) => ({ default: m.TaskCalendar })));

/** The open task, from ?task=… in the address. */
export function TaskPanel() {
  const loc = useLocation();
  const nav = useNavigate();
  const data = useData();
  const ref = new URLSearchParams(loc.search).get('task');
  const close = () => {
    if ((loc.state as { panel?: boolean } | null)?.panel) { nav(-1); return; }
    const p = new URLSearchParams(loc.search);
    p.delete('task');
    nav({ pathname: loc.pathname, search: p.toString() }, { replace: true });
  };
  useEffect(() => {
    if (!ref) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.popover, .sheet-wrap, dialog[open]')) return;
      const t = e.target as HTMLElement;
      if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') { t.blur(); return; }
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  if (!ref) return null;
  const task = find(data, data.tasks, /^\d+$/.test(ref) ? Number(ref) : ref);
  return (
    <aside className="task-panel" aria-label="Task">
      {task && !task.deletedAt
        ? <TaskDetail key={String(task.key ?? task.id)} task={task} close={close} />
        : (
          <div className="panel-missing">
            <button className="icon-btn" onClick={close} aria-label="Close"><X aria-hidden /></button>
            <p>{task?.deletedAt ? 'This task is in the trash.' : 'This task isn’t on this device. It may have been finished a while ago or deleted.'}</p>
          </div>
        )}
    </aside>
  );
}

function TaskDetail({ task, close }: { task: Task; close: () => void }) {
  const nav = useNavigate();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const phone = usePhone();
  const d = useMemo(() => derive(task, day, taskById(data)), [task, day, data]);
  const q = quickDates(day.today, day.weekStart);
  const [shown, setShown] = useState<Set<FieldKey>>(() => new Set());
  const [more, setMore] = useState(false);
  const show = (k: FieldKey) => setShown((s) => new Set(s).add(k));
  const subtasks = childIndex(data).get(String(task.id)) ?? [];
  const taskNotes = noteList(data).filter((n) => n.taskId != null && sameRef(data, n.taskId, task.id));
  // a note on a task with someone on it goes in their log too
  const logPerson = task.people.find((p) => !sameRef(data, p.personId, day.selfId))?.personId ?? null;
  const has = (k: FieldKey): boolean => {
    if (shown.has(k)) return true;
    switch (k) {
      case 'scheduled': return !!task.scheduledDate;
      case 'deadline': return !!task.deadlineDate;
      case 'available': return !!task.availableDate;
      case 'place': return task.projectId != null || task.areaId != null;
      case 'tags': return task.tags.length > 0;
      case 'people': return task.people.length > 0;
      case 'checklist': return task.checklist.length > 0;
      case 'subtasks': return subtasks.length > 0;
      case 'notes': return task.description.trim().length > 0;
      case 'priority': return task.priority !== 'normal';
      case 'necessity': return task.necessity !== null;
      case 'channel': return task.channel !== null;
      case 'estimate': return task.estimateMin !== null || task.durationMin !== null;
      case 'waiting': return task.status === 'waiting' || !!task.waitingFor;
      case 'followup': return !!task.followUpDate || task.people.some((p) => p.role === 'responsible' || p.role === 'waiting_on');
      case 'depends': return task.dependsOn.length > 0;
      case 'span': return !!(task.startDate || task.endDate);
      case 'fields': return fieldsFor(task, fieldList(data), (find(data, data.projects, task.projectId)?.fieldIds ?? []).map(String)).length > 0;
      case 'files': return task.attachments.length > 0;
      case 'calendar': return [...data.links.values()].some((l) => !l.deletedAt && sameRef(data, l.taskId, task.id))
        || [...data.blocks.values()].some((b) => !b.deletedAt && sameRef(data, b.taskId, task.id));
    }
  };
  const closed = TERMINAL.has(task.status);
  const parent = task.parentId != null ? find(data, data.tasks, task.parentId) : undefined;
  const openTask = useOpenSibling();

  const adders: { k: FieldKey; label: string; icon: ReactNode }[] = [
    { k: 'scheduled', label: 'Date', icon: <CalendarDays aria-hidden /> },
    { k: 'deadline', label: 'Deadline', icon: <Flag aria-hidden /> },
    { k: 'place', label: 'Project', icon: <Folder aria-hidden /> },
    { k: 'tags', label: 'Tags', icon: <Hash aria-hidden /> },
    { k: 'people', label: 'People', icon: <Users aria-hidden /> },
    { k: 'checklist', label: 'Checklist', icon: <ListChecks aria-hidden /> },
    { k: 'subtasks', label: 'Subtasks', icon: <CircleDashed aria-hidden /> },
    { k: 'notes', label: 'Notes', icon: <NotebookText aria-hidden /> },
  ];
  const extras: { k: FieldKey; label: string; icon: ReactNode }[] = [
    { k: 'available', label: 'Available from', icon: <AlarmClock aria-hidden /> },
    { k: 'priority', label: 'Priority', icon: <Gauge aria-hidden /> },
    { k: 'necessity', label: 'Must or optional', icon: <Check aria-hidden /> },
    { k: 'estimate', label: 'Time needed', icon: <Timer aria-hidden /> },
    { k: 'channel', label: 'Reply via', icon: <MessageCircle aria-hidden /> },
    { k: 'waiting', label: 'Waiting for', icon: <Hourglass aria-hidden /> },
    { k: 'followup', label: 'Follow up', icon: <CalendarClock aria-hidden /> },
    { k: 'depends', label: 'Waits for a task', icon: <Lock aria-hidden /> },
    { k: 'span', label: 'Start and end', icon: <CalendarRange aria-hidden /> },
    ...(fieldList(data).length ? [{ k: 'fields' as const, label: 'Fields', icon: <SlidersHorizontal aria-hidden /> }] : []),
    ...(task.kind !== 'occurrence' ? [{ k: 'files' as const, label: 'Files', icon: <Paperclip aria-hidden /> }] : []),
    ...(task.kind !== 'occurrence' && !closed ? [{ k: 'calendar' as const, label: 'Calendar', icon: <CalendarClock aria-hidden /> }] : []),
  ];
  const missing = adders.filter((a) => !has(a.k));
  const missingMore = extras.filter((a) => !has(a.k));

  return (
    <div className="detail">
      <div className="detail-top">
        <button className="icon-btn" onClick={close} aria-label="Close">{phone ? <ArrowLeft aria-hidden /> : <X aria-hidden />}</button>
        <StatusLine task={task} />
        <TimerToggle task={task} />
        {!closed && <button className="icon-btn" onClick={() => nav(focusPath([task.id]))} aria-label="Focus on this task" title="Focus on this task"><Crosshair aria-hidden /></button>}
        <DetailMenu task={task} close={close} />
      </div>
      {parent && <button className="detail-parent" onClick={() => openTask(parent.id)}><CircleDashed aria-hidden />Part of {parent.title}</button>}

      <div className="detail-title">
        <button className={`tcheck big ${task.status === 'done' ? 'on' : ''} ${d.necessity === 'must' && !closed ? 'must' : ''}`} aria-pressed={task.status === 'done'}
          aria-label={task.status === 'done' ? 'Mark not done' : 'Mark done'} onClick={() => act.toggle(task)}>
          <span className="ring">{task.status === 'done' && <Check aria-hidden />}</span>
        </button>
        <TitleEdit task={task} />
      </div>

      {!task.scheduledDate && !closed && (
        <div className="quick-row" role="group" aria-label="Schedule">
          <Button variant="sm" icon={<Sun aria-hidden />} onClick={() => act.schedule([task], q.today, null, 'Moved to Today')}>Today</Button>
          <Button variant="sm" icon={<Sunrise aria-hidden />} onClick={() => act.schedule([task], q.tomorrow, null, 'Moved to Tomorrow')}>Tomorrow</Button>
          <Button variant="sm" icon={<Sofa aria-hidden />} onClick={() => act.schedule([task], q.weekend, null, 'Moved to the weekend')}>Weekend</Button>
          {task.status !== 'someday' && <Button variant="sm ghost" onClick={() => act.setStatus([task], 'someday', 'Moved to Someday')}>Someday</Button>}
        </div>
      )}

      <div className="fields">
        {has('scheduled') && <DateRow task={task} kind="scheduled" autoOpen={shown.has('scheduled') && !task.scheduledDate} />}
        {has('scheduled') && task.scheduledTime && <DurationRow task={task} />}
        {has('deadline') && <DateRow task={task} kind="deadline" autoOpen={shown.has('deadline') && !task.deadlineDate} />}
        {has('available') && <DateRow task={task} kind="available" autoOpen={shown.has('available') && !task.availableDate} />}
        {has('span') && <SpanRow task={task} />}
        {has('place') && <PlaceRow task={task} autoOpen={shown.has('place') && task.projectId == null && task.areaId == null} />}
        {has('tags') && <TagsRow task={task} autoOpen={shown.has('tags') && !task.tags.length} />}
        {has('people') && <PeopleRow task={task} autoOpen={shown.has('people') && !task.people.length} />}
        {has('priority') && <PriorityRow task={task} />}
        {has('necessity') && <NecessityRow task={task} derived={d.necessity} />}
        {has('estimate') && <EstimateRow task={task} />}
        {(task.trackedMin > 0 || task.estimateMin !== null || (data.timer && sameRef(data, data.timer.taskId, task.id))) && (
          <FieldRow icon={<Timer aria-hidden />} label="Time spent"><RecordedTime task={task} /></FieldRow>
        )}
        {has('channel') && <ChannelRow task={task} />}
        {has('waiting') && <WaitingRow task={task} />}
        {has('followup') && <FollowUpRow task={task} />}
        {(task.notify || task.scheduledTime || task.deadlineDate || task.followUpDate) && !closed && <RemindersRow task={task} />}
        {(task.expectedBy || task.people.some((p) => p.role === 'waiting_on')) && <ExpectedRow task={task} />}
        {has('depends') && <DependsRow task={task} autoOpen={shown.has('depends') && !task.dependsOn.length} />}
      </div>

      {has('fields') && <FieldValues task={task} extra={shown.has('fields')} />}
      {has('calendar') && <Suspense fallback={null}><TaskCalendar task={task} adding={shown.has('calendar')} /></Suspense>}
      {has('files') && <Attachments on={{ taskId: task.id }} files={task.attachments} compact />}
      {has('checklist') && <Checklist task={task} focus={shown.has('checklist') && !task.checklist.length} />}
      {has('subtasks') && <Subtasks task={task} list={subtasks} focus={shown.has('subtasks') && !subtasks.length} />}
      {has('notes') && <NotesEdit task={task} focus={shown.has('notes') && !task.description} />}
      {task.kind !== 'occurrence' && (taskNotes.length > 0 || task.people.length > 0) && (
        <div className="detail-log">
          <div className="fr-label">Log</div>
          <NotesLog on={{ taskId: task.id, ...(logPerson ? { personId: logPerson } : {}) }} notes={taskNotes} placeholder="What happened (a call, a reply, a decision)" />
        </div>
      )}

      {(missing.length > 0 || missingMore.length > 0) && (
        <div className="adders">
          <span className="adders-label">Add</span>
          {missing.map((a) => <button key={a.k} className="adder" onClick={() => show(a.k)}>{a.icon}{a.label}</button>)}
          {missingMore.length > 0 && !more && <button className="adder ghost" onClick={() => setMore(true)} aria-expanded={more}><Plus aria-hidden />More</button>}
          {more && missingMore.map((a) => <button key={a.k} className="adder" onClick={() => show(a.k)}>{a.icon}{a.label}</button>)}
        </div>
      )}

      <HistoryBlock task={task} />
    </div>
  );
}

function useOpenSibling() {
  const nav = useNavigate();
  const loc = useLocation();
  return (ref: Ref) => {
    const p = new URLSearchParams(loc.search);
    p.set('task', String(ref));
    nav({ pathname: loc.pathname, search: p.toString() }, { replace: true, state: loc.state });
  };
}

function StatusLine({ task }: { task: Task }) {
  const label: Record<Task['status'], string> = {
    inbox: 'Inbox', open: 'To do', in_progress: 'In progress', waiting: 'Waiting', someday: 'Someday', done: 'Done', skipped: 'Skipped', canceled: 'Canceled', missed: 'Not done in its window',
  };
  return <span className={`status-pill st-${task.status}`}>{task.status === 'inbox' ? <Inbox aria-hidden /> : null}{label[task.status]}</span>;
}

function DetailMenu({ task, close }: { task: Task; close: () => void }) {
  const act = useActions();
  const m = usePopover();
  const open = !TERMINAL.has(task.status);
  return (
    <>
      <button ref={m.anchor} className="icon-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="Task actions" width={250}>
        <Menu close={m.hide} items={[
          open && task.status !== 'someday' ? { label: 'Someday', icon: <Sofa aria-hidden />, run: () => act.setStatus([task], 'someday', 'Moved to Someday') } : null,
          open && task.status !== 'waiting' ? { label: 'Waiting on something', icon: <Hourglass aria-hidden />, run: () => act.setStatus([task], 'waiting', 'Marked as waiting') } : null,
          task.status === 'someday' || task.status === 'waiting' ? { label: 'Back to your list', icon: <Undo2 aria-hidden />, run: () => act.setStatus([task], 'open', 'Back on your list') } : null,
          open ? { label: 'Won’t do', icon: <Ban aria-hidden />, run: () => act.setStatus([task], 'canceled', 'Marked won’t do') } : null,
          task.kind !== 'occurrence' && task.projectId != null ? { label: task.kind === 'milestone' ? 'Make it a task again' : 'Make it a milestone', icon: <Diamond aria-hidden />, run: () => act.setMilestone(task, task.kind !== 'milestone') } : null,
          !open ? { label: 'Reopen', icon: <Undo2 aria-hidden />, run: () => act.reopen(task) } : null,
          { label: 'Move to trash', icon: <Trash2 aria-hidden />, danger: true, run: () => { close(); act.remove([task]); } },
        ].filter(Boolean)} />
      </Popover>
    </>
  );
}

// ── text ──────────────────────────────────────────────────────────────────

function useAutosize(ref: React.RefObject<HTMLTextAreaElement | null>, value: string) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

function TitleEdit({ task }: { task: Task }) {
  const act = useActions();
  const [v, setV] = useState(task.title);
  const [seen, setSeen] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (seen === null) setV(task.title); }, [task.title, seen]);
  useAutosize(ref, v);
  const save = () => {
    const t = v.replace(/\s+/g, ' ').trim();
    if (t && t !== task.title) act.update(task, { title: t }, undefined, { title: seen ?? task.title });
    else setV(task.title);
    setSeen(null);
  };
  return (
    <textarea
      ref={ref} className="title-edit" value={v} rows={1} aria-label="Title" spellCheck
      onFocus={() => setSeen(task.title)} onChange={(e) => setV(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
    />
  );
}

function NotesEdit({ task, focus }: { task: Task; focus: boolean }) {
  const act = useActions();
  const [v, setV] = useState(task.description);
  const seen = useRef<string | null>(null);
  const timer = useRef(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (seen.current === null) setV(task.description); }, [task.description]);
  useEffect(() => { if (focus) ref.current?.focus(); }, [focus]);
  useAutosize(ref, v);
  const save = (text: string) => {
    window.clearTimeout(timer.current);
    if (text !== task.description) {
      act.update(task, { description: text }, undefined, { description: seen.current ?? task.description });
      seen.current = text;
    }
  };
  return (
    <section className="dblock">
      <h3 className="block-title"><NotebookText aria-hidden />Notes</h3>
      <textarea
        ref={ref} className="notes-edit" value={v} placeholder="Anything worth remembering: addresses, links, what was said." aria-label="Notes"
        onFocus={() => { seen.current = task.description; }}
        onChange={(e) => { const t = e.target.value; setV(t); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => save(t), 900); }}
        onBlur={() => { save(v); seen.current = null; }}
      />
    </section>
  );
}

// ── field rows ────────────────────────────────────────────────────────────

function FieldRow({ icon, label, children, onClear, clearLabel }: { icon: ReactNode; label: string; children: ReactNode; onClear?: () => void; clearLabel?: string }) {
  return (
    <div className="frow">
      <span className="flabel">{icon}<span>{label}</span></span>
      <div className="fvalue">{children}</div>
      {onClear && <button className="icon-btn sm" onClick={onClear} aria-label={clearLabel ?? `Remove ${label.toLowerCase()}`}><X aria-hidden /></button>}
    </div>
  );
}

/** A row added from "Add" opens its picker straight away, once. */
function useAutoOpen(open: boolean, show: () => void) {
  const did = useRef(false);
  useEffect(() => { if (open && !did.current) { did.current = true; show(); } }, [open, show]);
}

function DateRow({ task, kind, autoOpen }: { task: Task; kind: 'scheduled' | 'deadline' | 'available'; autoOpen: boolean }) {
  const act = useActions();
  const day = useDay();
  const p = usePopover();
  useAutoOpen(autoOpen, p.show);
  const cfg = {
    scheduled: { label: 'When', icon: <CalendarDays aria-hidden />, date: task.scheduledDate, time: task.scheduledTime, d: 'scheduledDate', t: 'scheduledTime', none: 'Pick a day' },
    deadline: { label: 'Deadline', icon: <Flag aria-hidden />, date: task.deadlineDate, time: task.deadlineTime, d: 'deadlineDate', t: 'deadlineTime', none: 'Pick a deadline' },
    available: { label: 'Available from', icon: <AlarmClock aria-hidden />, date: task.availableDate, time: task.availableTime, d: 'availableDate', t: 'availableTime', none: 'Pick when it can start' },
  }[kind];
  const value = cfg.date ? { date: cfg.date, time: cfg.time } : null;
  const set = (v: { date: string; time: string | null } | null) => {
    p.hide();
    const changes = { [cfg.d]: v?.date ?? null, ...(v ? { [cfg.t]: v.time } : {}) };
    const fromInbox = kind === 'scheduled' && v && task.status === 'inbox' ? { status: 'open' as const } : {};
    act.update(task, { ...changes, ...fromInbox }, v ? undefined : `${cfg.label} removed`);
  };
  return (
    <FieldRow icon={cfg.icon} label={cfg.label} onClear={value ? () => set(null) : undefined}>
      <button ref={p.anchor} className={`fbtn ${value ? '' : 'empty'}`} onClick={p.toggle}>
        {value ? `${dayHeading(value.date, day.today)}${value.time ? ` · ${timeLabel(value.time)}` : ''}` : cfg.none}
      </button>
      <Popover anchor={p.anchor} open={p.open} onClose={p.hide} label={cfg.label} width={330}>
        <DatePanel kind={kind} value={value} onPick={set} onClear={() => set(null)} />
      </Popover>
    </FieldRow>
  );
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180];
function DurationRow({ task }: { task: Task }) {
  const act = useActions();
  return (
    <FieldRow icon={<Clock3 aria-hidden />} label="For">
      <select className="fselect" aria-label="How long" value={task.durationMin ?? ''} onChange={(e) => act.update(task, { durationMin: e.target.value ? Number(e.target.value) : null })}>
        <option value="">No set length</option>
        {[...new Set([...DURATIONS, ...(task.durationMin ? [task.durationMin] : [])])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{minutesLabel(m)}</option>)}
      </select>
    </FieldRow>
  );
}

function PlaceRow({ task, autoOpen }: { task: Task; autoOpen: boolean }) {
  const data = useData();
  const act = useActions();
  const p = usePopover();
  useAutoOpen(autoOpen, p.show);
  const project = task.projectId != null ? find(data, data.projects, task.projectId) : undefined;
  const section = project && task.sectionId != null ? project.sections.find((s) => sameRef(data, s.id, task.sectionId)) : undefined;
  const area = task.areaId != null ? find(data, data.areas, task.areaId) : undefined;
  const label = project ? `${project.name}${section ? ` › ${section.name}` : ''}` : area ? area.name : 'Pick a project or area';
  return (
    <FieldRow icon={<Folder aria-hidden />} label={project ? 'Project' : area ? 'Area' : 'Project'} onClear={project || area ? () => act.move([task], { projectId: null, sectionId: null, areaId: null }, 'no project or area') : undefined}>
      <button ref={p.anchor} className={`fbtn ${project || area ? '' : 'empty'}`} onClick={p.toggle}>
        {area && !project && <i className="dot" style={{ background: area.color }} aria-hidden />}{label}
      </button>
      <Popover anchor={p.anchor} open={p.open} onClose={p.hide} label="Move to" width={340}>
        <MoveMenu tasks={[task]} done={p.hide} />
      </Popover>
    </FieldRow>
  );
}

function TagsRow({ task, autoOpen }: { task: Task; autoOpen: boolean }) {
  const data = useData();
  const act = useActions();
  const p = usePopover();
  useAutoOpen(autoOpen, p.show);
  const have = new Set(task.tags.map((t) => t.toLowerCase()));
  const toggle = (tag: string) => act.update(task, { tags: have.has(tag.toLowerCase()) ? task.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...task.tags, tag] });
  return (
    <FieldRow icon={<Hash aria-hidden />} label="Tags">
      <div className="chips-edit">
        {task.tags.map((t) => <button key={t} className="mchip tag rm" onClick={() => toggle(t)} aria-label={`Remove #${t}`}>#{t}<X aria-hidden /></button>)}
        <button ref={p.anchor} className="fbtn empty sm" onClick={p.toggle}><Plus aria-hidden />Tag</button>
      </div>
      <Popover anchor={p.anchor} open={p.open} onClose={p.hide} label="Tags" width={280}>
        <Picker multi placeholder="Find or add a tag" options={data.tags.map((t) => ({ id: t, label: `#${t}` }))} selected={new Set(data.tags.filter((t) => have.has(t.toLowerCase())))}
          onPick={toggle} onCreate={(t) => toggle(t.replace(/^#/, '').replace(/\s+/g, '-'))} createLabel={(t) => `New tag #${t.replace(/^#/, '').replace(/\s+/g, '-')}`} />
      </Popover>
    </FieldRow>
  );
}

function PeopleRow({ task, autoOpen }: { task: Task; autoOpen: boolean }) {
  const data = useData();
  const act = useActions();
  const p = usePopover();
  useAutoOpen(autoOpen, p.show);
  const people = peopleList(data).filter((x) => !x.isSelf);
  const add = (personId: Ref) => { p.hide(); act.update(task, { people: [...task.people, { personId, role: 'involved' }] }); };
  return (
    <FieldRow icon={<Users aria-hidden />} label="People">
      <div className="people-edit">
        {task.people.map((tp) => {
          const person = find(data, data.people, tp.personId);
          return (
            <div key={`${String(tp.personId)}:${tp.role}`} className="person-line">
              <span className="pname">{person?.name ?? 'Someone'}</span>
              <select className="fselect sm" aria-label={`${person?.name ?? 'Person'}’s role`} value={tp.role}
                onChange={(e) => act.update(task, { people: task.people.map((x) => (x === tp ? { ...x, role: e.target.value as Role } : x)) })}>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <button className="icon-btn sm" aria-label={`Remove ${person?.name ?? 'person'}`} onClick={() => act.update(task, { people: task.people.filter((x) => x !== tp) })}><X aria-hidden /></button>
            </div>
          );
        })}
        <button ref={p.anchor} className="fbtn empty sm" onClick={p.toggle}><Plus aria-hidden />Person</button>
      </div>
      <Popover anchor={p.anchor} open={p.open} onClose={p.hide} label="Add a person" width={280}>
        <Picker placeholder="Who?" options={people.filter((x) => !task.people.some((tp) => sameRef(data, tp.personId, x.id))).map((x) => ({ id: String(x.id), label: x.name, hint: x.relationship || undefined }))}
          onPick={(id) => add(/^\d+$/.test(id) ? Number(id) : (id as Ref))} onCreate={(name) => add(act.person.create(name))} createLabel={(t) => `Add ${t}`} />
      </Popover>
    </FieldRow>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.v} role="radio" aria-checked={value === o.v} className={value === o.v ? 'on' : ''} onClick={() => onChange(o.v)}>{o.label}</button>)}
    </div>
  );
}

function PriorityRow({ task }: { task: Task }) {
  const act = useActions();
  return (
    <FieldRow icon={<Gauge aria-hidden />} label="Priority">
      <Segmented label="Priority" value={task.priority} onChange={(v) => act.update(task, { priority: v })}
        options={[...PRIORITIES].reverse().map((p) => ({ v: p, label: p[0]!.toUpperCase() + p.slice(1) }))} />
    </FieldRow>
  );
}

function NecessityRow({ task, derived }: { task: Task; derived: 'must' | 'optional' }) {
  const act = useActions();
  return (
    <FieldRow icon={<Check aria-hidden />} label="Today it’s">
      <Segmented label="Must or optional" value={task.necessity ?? 'auto'} onChange={(v) => act.update(task, { necessity: v === 'auto' ? null : v })}
        options={[{ v: 'auto' as const, label: `Auto (${derived})` }, { v: 'must' as const, label: 'Must' }, { v: 'optional' as const, label: 'Optional' }]} />
    </FieldRow>
  );
}

const ESTIMATES = [5, 10, 15, 30, 45, 60, 90, 120, 180, 240];
function EstimateRow({ task }: { task: Task }) {
  const act = useActions();
  return (
    <FieldRow icon={<Timer aria-hidden />} label="Time needed" onClear={task.estimateMin ? () => act.update(task, { estimateMin: null }) : undefined}>
      <select className="fselect" aria-label="Time needed" value={task.estimateMin ?? ''} onChange={(e) => act.update(task, { estimateMin: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Not sure</option>
        {[...new Set([...ESTIMATES, ...(task.estimateMin ? [task.estimateMin] : [])])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>about {minutesLabel(m)}</option>)}
      </select>
    </FieldRow>
  );
}

function ChannelRow({ task }: { task: Task }) {
  const act = useActions();
  return (
    <FieldRow icon={<MessageCircle aria-hidden />} label="Reply via" onClear={task.channel ? () => act.update(task, { channel: null }) : undefined}>
      <select className="fselect" aria-label="Reply via" value={task.channel ?? ''} onChange={(e) => act.update(task, { channel: (e.target.value || null) as Task['channel'] })}>
        <option value="">Any way</option>
        {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
      </select>
    </FieldRow>
  );
}

function WaitingRow({ task }: { task: Task }) {
  const act = useActions();
  const [v, setV] = useState(task.waitingFor ?? '');
  useEffect(() => { setV(task.waitingFor ?? ''); }, [task.waitingFor]);
  const save = () => { const t = v.trim() || null; if (t !== task.waitingFor) act.update(task, { waitingFor: t, ...(t && task.status !== 'waiting' && !TERMINAL.has(task.status) ? { status: 'waiting' as const } : {}) }); };
  return (
    <FieldRow icon={<Hourglass aria-hidden />} label="Waiting for" onClear={task.status === 'waiting' ? () => act.update(task, { status: 'open', waitingFor: null }, 'Not waiting any more') : undefined} clearLabel="Not waiting any more">
      <input className="finput" value={v} placeholder="The landlord’s reply, a delivery…" aria-label="Waiting for" onChange={(e) => setV(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </FieldRow>
  );
}

/** When to follow up (on something handed off, owed, or a conversation), and how often after that. */
function FollowUpRow({ task }: { task: Task }) {
  const act = useActions();
  const day = useDay();
  return (
    <FieldRow icon={<CalendarClock aria-hidden />} label="Follow up" onClear={task.followUpDate ? () => act.update(task, { followUpDate: null, followUpEveryDays: null }, 'No follow-up') : undefined} clearLabel="No follow-up">
      <div className="row-flex tight">
        <input className="finput" type="date" aria-label="Follow up on" value={task.followUpDate ?? ''} min={day.today}
          onChange={(e) => act.update(task, { followUpDate: e.target.value || null })} />
        <select className="fselect" aria-label="Then every" value={task.followUpEveryDays ?? ''} onChange={(e) => act.update(task, { followUpEveryDays: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Once</option>
          {[1, 2, 3, 7, 14, 30].map((n) => <option key={n} value={n}>then every {n === 1 ? 'day' : n === 7 ? 'week' : `${n} days`}</option>)}
        </select>
      </div>
    </FieldRow>
  );
}

/** Its reminders: your defaults, its own, or none; and whether to escalate. */
function RemindersRow({ task }: { task: Task }) {
  const act = useActions();
  const n = task.notify ?? DEFAULT_ITEM_NOTIFY;
  const set = (next: ItemNotify) => act.update(task, { notify: next.mode === 'default' && !next.escalate ? null : next });
  const anchors: { anchor: Reminder['anchor']; label: string; offsets: number[] }[] = [
    ...(task.scheduledTime ? [{ anchor: 'scheduled' as const, label: 'its time', offsets: [0, -10, -30, -60, -1440] }] : []),
    ...(task.deadlineDate ? [{ anchor: 'deadline' as const, label: 'the deadline', offsets: [-60, -180, -1440, -4320] }] : []),
    ...(task.followUpDate ? [{ anchor: 'follow_up' as const, label: 'the follow-up', offsets: [0] }] : []),
  ];
  const options = anchors.flatMap((a) => a.offsets.map((o) => ({ key: `${a.anchor}:${o}`, anchor: a.anchor, offsetMin: o, label: a.anchor === 'follow_up' ? 'On the follow-up day (9 AM)' : `${offsetText(o).replace(/^at the time$/, 'At')} ${a.label}`.replace(/^At its time$/, 'At its time') })))
    .filter((o) => !n.reminders.some((r) => r.anchor === o.anchor && r.offsetMin === o.offsetMin));
  return (
    <FieldRow icon={<BellRing aria-hidden />} label="Reminders">
      <div className="stack s2 reminders">
        <select className="fselect" aria-label="Reminders" value={n.mode} onChange={(e) => set({ ...n, mode: e.target.value as ItemNotify['mode'], reminders: e.target.value === 'custom' && !n.reminders.length && options[0] ? [{ anchor: options[0].anchor, offsetMin: options[0].offsetMin }] : n.reminders })}>
          <option value="default">Your defaults</option>
          <option value="custom" disabled={!anchors.length}>Its own{anchors.length ? '' : ' (give it a time or deadline first)'}</option>
          <option value="off">None</option>
        </select>
        {n.mode === 'custom' && (
          <div className="people-edit">
            {n.reminders.map((r, i) => (
              <span key={`${r.anchor}${r.offsetMin}`} className="mchip btnish">{r.anchor === 'follow_up' ? 'On the follow-up day' : `${offsetText(r.offsetMin)} ${r.anchor === 'deadline' ? 'the deadline' : 'its time'}`}
                <button className="x-in" aria-label="Remove this reminder" onClick={() => set({ ...n, reminders: n.reminders.filter((_, j) => j !== i) })}><X aria-hidden /></button></span>
            ))}
            {options.length > 0 && n.reminders.length < 5 && (
              <select className="fselect compact" aria-label="Add a reminder" value="" onChange={(e) => { const o = options.find((x) => x.key === e.target.value); if (o) set({ ...n, reminders: [...n.reminders, { anchor: o.anchor, offsetMin: o.offsetMin }] }); }}>
                <option value="">Add…</option>
                {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            )}
          </div>
        )}
        {n.mode !== 'off' && <label className="check small"><input type="checkbox" checked={n.escalate} onChange={(e) => set({ ...n, escalate: e.target.checked })} />Escalate if it’s still not done</label>}
      </div>
    </FieldRow>
  );
}

/** When what someone owes you is due. */
function ExpectedRow({ task }: { task: Task }) {
  const act = useActions();
  return (
    <FieldRow icon={<Hourglass aria-hidden />} label="Expected by" onClear={task.expectedBy ? () => act.update(task, { expectedBy: null }) : undefined}>
      <input className="finput" type="date" aria-label="Expected by" value={task.expectedBy ?? ''} onChange={(e) => act.update(task, { expectedBy: e.target.value || null })} />
    </FieldRow>
  );
}

function DependsRow({ task, autoOpen }: { task: Task; autoOpen: boolean }) {
  const data = useData();
  const act = useActions();
  const p = usePopover();
  const open = useOpenSibling();
  useAutoOpen(autoOpen, p.show);
  const options = liveTasks(data).filter((t) => !TERMINAL.has(t.status) && !sameRef(data, t.id, task.id) && !task.dependsOn.some((x) => sameRef(data, x, t.id)))
    .map((t) => ({ id: String(t.id), label: t.title }));
  return (
    <FieldRow icon={<Lock aria-hidden />} label="Waits for">
      <div className="people-edit">
        {task.dependsOn.map((ref) => {
          const t = find(data, data.tasks, ref);
          return (
            <div key={String(ref)} className="person-line">
              <button className={`dep ${t && TERMINAL.has(t.status) ? 'done' : ''}`} onClick={() => t && open(t.id)}><Link2 aria-hidden />{t?.title ?? 'A task not on this device'}</button>
              <button className="icon-btn sm" aria-label="Doesn’t wait for this" onClick={() => act.depend.remove(task, ref)}><X aria-hidden /></button>
            </div>
          );
        })}
        <button ref={p.anchor} className="fbtn empty sm" onClick={p.toggle}><Plus aria-hidden />Task</button>
      </div>
      <Popover anchor={p.anchor} open={p.open} onClose={p.hide} label="Waits for" width={340}>
        <Picker placeholder="Which task must happen first?" options={options} onPick={(id) => { p.hide(); const t = find(data, data.tasks, /^\d+$/.test(id) ? Number(id) : id); if (t) act.depend.add(task, t); }} />
      </Popover>
    </FieldRow>
  );
}

// ── checklist and subtasks ────────────────────────────────────────────────

function AddLine({ placeholder, onAdd, focus, label }: { placeholder: string; onAdd: (lines: string[]) => void; focus?: boolean; label: string }) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) ref.current?.focus(); }, [focus]);
  return (
    <input
      ref={ref} className="add-line" value={v} placeholder={placeholder} aria-label={label}
      onChange={(e) => setV(e.target.value)}
      onPaste={(e) => {
        const text = e.clipboardData.getData('text');
        if (!text.includes('\n')) return;
        e.preventDefault();
        onAdd(text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])\s+/, '').trim()).filter(Boolean));
      }}
      onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { e.preventDefault(); onAdd([v.trim()]); setV(''); } }}
    />
  );
}

function Checklist({ task, focus }: { task: Task; focus: boolean }) {
  const act = useActions();
  const done = task.checklist.filter((c) => c.done).length;
  return (
    <section className="dblock">
      <h3 className="block-title"><ListChecks aria-hidden />Checklist{task.checklist.length > 0 && <span className="dim tnum">{done}/{task.checklist.length}</span>}</h3>
      <ul className="check-list">
        {task.checklist.map((item) => (
          <li key={String(item.key ?? item.id)} className={item.done ? 'done' : ''}>
            <button className={`mini-check ${item.done ? 'on' : ''}`} aria-pressed={item.done} aria-label={item.done ? `Untick ${item.text}` : `Tick ${item.text}`} onClick={() => act.checklist.toggle(task, item)}>
              {item.done && <Check aria-hidden />}
            </button>
            <InlineText value={item.text} onSave={(t) => act.checklist.rename(task, item, t)} label="Checklist item" />
            <button className="icon-btn sm ghosty" aria-label={`Make “${item.text}” a subtask`} title="Make it a subtask" onClick={() => act.checklist.toTask(task, item)}><CircleDashed aria-hidden /></button>
            <button className="icon-btn sm ghosty" aria-label={`Remove ${item.text}`} onClick={() => act.checklist.remove(task, item)}><X aria-hidden /></button>
          </li>
        ))}
      </ul>
      <AddLine label="Add a checklist item" placeholder="Add an item (paste a list to add many)" focus={focus} onAdd={(lines) => act.checklist.add(task, lines)} />
    </section>
  );
}

function InlineText({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  useEffect(() => { setV(value); }, [value]);
  return <input className="inline-text" value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={() => { if (v.trim() && v !== value) onSave(v.trim()); else setV(value); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

function Subtasks({ task, list, focus }: { task: Task; list: Task[]; focus: boolean }) {
  const act = useActions();
  const open = useOpenSibling();
  const left = list.filter((t) => !t.completedAt).length;
  return (
    <section className="dblock">
      <h3 className="block-title"><CircleDashed aria-hidden />Subtasks{list.length > 0 && <span className="dim tnum">{left ? `${left} left` : 'all done'}</span>}</h3>
      <ul className="check-list">
        {list.map((s) => (
          <li key={String(s.key ?? s.id)} className={s.completedAt ? 'done' : ''}>
            <button className={`mini-check round ${s.status === 'done' ? 'on' : ''}`} aria-pressed={s.status === 'done'} aria-label={s.status === 'done' ? `Mark not done: ${s.title}` : `Mark done: ${s.title}`} onClick={() => act.toggle(s)}>
              {s.status === 'done' && <Check aria-hidden />}
            </button>
            <button className="sub-title" onClick={() => open(s.id)}>{s.title}</button>
          </li>
        ))}
      </ul>
      <AddLine label="Add a subtask" placeholder="Add a subtask (paste a list to add many)" focus={focus} onAdd={(lines) => { for (const l of lines) act.addSubtask(task, l); }} />
    </section>
  );
}

// ── history ───────────────────────────────────────────────────────────────

interface HistoryEntry { at: string; actor: string; action: string; entity: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; undone: boolean; batchId: string }

const FIELD_WORDS: Record<string, string> = {
  title: 'the title', description: 'the notes', status: 'the status', priority: 'the priority', necessity: 'must/optional', channel: 'how to reply',
  project_id: 'the project', section_id: 'the section', area_id: 'the area', parent_id: 'the parent task', scheduled_date: 'the date', scheduled_time: 'the time',
  duration_min: 'the length', deadline_date: 'the deadline', deadline_time: 'the deadline time', available_date: 'available from', available_time: 'the start time',
  estimate_min: 'the time needed', waiting_for: 'what it waits for', tags: 'the tags', people: 'the people', depends_on: 'what it waits for', rank: 'the order',
  completed_at: '', text: 'the item', done_at: 'the item',
};

function HistoryBlock({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const { me } = useBoot();
  const act = useActions();
  const local = typeof task.id !== 'number';
  const q = useQuery({
    queryKey: ['history', task.id, task.version],
    queryFn: () => api<{ history: HistoryEntry[] }>(`/api/tasks/${String(task.id)}/history`),
    enabled: open && !local,
  });
  const describe = (h: HistoryEntry): string => {
    if (h.action === 'created') return h.entity === 'checklist_item' ? 'Added a checklist item' : 'Created';
    if (h.action === 'completed') return 'Marked done';
    if (h.action === 'reopened') return 'Reopened';
    if (h.action === 'deleted') return h.entity === 'checklist_item' ? 'Removed a checklist item' : 'Moved to the trash';
    if (h.action === 'restored') return 'Restored';
    const fields = Object.keys(h.after ?? {}).map((k) => FIELD_WORDS[k] ?? k.replace(/_/g, ' ')).filter(Boolean);
    return fields.length ? `Changed ${[...new Set(fields)].join(', ')}` : 'Changed';
  };
  return (
    <section className="dblock history">
      <button className="block-title as-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <History aria-hidden />History<ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden />
        <span className="dim">Created {ago(task.createdAt)}</span>
      </button>
      {open && (local ? <p className="dim small">History appears once this task has reached the server.</p>
        : q.isPending ? <p className="dim small">Loading…</p>
          : q.error ? <p className="dim small">History needs a connection.</p>
            : (
              <ul className="hist">
                {q.data.history.map((h, i) => (
                  <li key={i} className={h.undone ? 'undone' : ''}>
                    <span>{describe(h)}{h.actor !== 'me' ? ` (${h.actor === 'api' ? 'from a shortcut' : h.actor})` : ''}{h.undone ? ' · undone' : ''}</span>
                    <span className="dim" title={stamp(h.at, me.currentTz)}>{ago(h.at)}</span>
                    {!h.undone && h.action !== 'created' && <button className="link small" onClick={() => act.undoBatch(h.batchId)}>Undo</button>}
                  </li>
                ))}
              </ul>
            ))}
    </section>
  );
}

