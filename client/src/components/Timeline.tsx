// A project's Timeline: its tasks on the calendar, with only the dates they
// have (shared/tasks/timeline.ts). A bar is a span of work, a dot a scheduled
// day, a flag a deadline, a diamond a milestone; arrows join a task to what it
// waits for. Tasks without dates are listed below, never given one.
//
// Moving a task (drag it with a mouse, or Alt+← → on the keyboard) moves its
// dates by whole days. If tasks that wait for it would then start before it's
// done, you're asked first: move them too, just this one, or neither. Nothing
// that waits for it ever moves without you choosing so. On a phone, tap a task
// to change its dates.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { CalendarOff, Diamond, Flag, TriangleAlert } from 'lucide-react';
import { type Project, type Task, TERMINAL, type Zoom } from '../../../shared/tasks/model';
import { type Placed, type SlipReason, dependentsOf, moveConflicts, place, plannedFinish, plannedStart, shiftDates, slipReasons, timelineRange } from '../../../shared/tasks/timeline';
import { addDays, daysBetween, parts, weekdayOf } from '../../../shared/time/civil';
import { useActions } from '../store/actions';
import { canon } from '../store/local';
import { useData, useDay } from '../store/react';
import { taskById } from '../store/select';
import { dayInline } from '../format';
import { Rows } from './Lists';
import { Button, Dialog } from './ui';
import { useOpenTask } from './TaskRow';

const DAY_PX: Record<Zoom, number> = { day: 44, week: 18, month: 6 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const ROW = 44;
const quote = (s: string) => `“${s}”`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Why it's likely to slip, in words. */
export function slipText(r: SlipReason, today: string): string {
  switch (r.why) {
    case 'overdue': return `Its deadline was ${dayInline(r.date, today)}`;
    case 'after_deadline': return `Planned for ${dayInline(r.date, today)}, after its deadline (${dayInline(r.deadline, today)})`;
    case 'after_project': return `Planned for ${dayInline(r.date, today)}, after the project’s deadline (${dayInline(r.deadline, today)})`;
    case 'waits_on_later': return `Waits for ${quote(r.on.title)}, planned to finish ${dayInline(r.date, today)}`;
    case 'waits_on_overdue': return `Waits for ${quote(r.on.title)}, which is overdue`;
  }
}

interface Row { t: Task; placed: Placed; depth: number; y: number }

export function Timeline({ p, tasks, zoom, showDone = false }: { p: Project; tasks: Task[]; zoom: Zoom; showDone?: boolean }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const [ask, setAsk] = useState<{ t: Task; days: number; affected: Task[] } | null>(null);
  const [nudge, setNudge] = useState<{ id: string; dx: number } | null>(null);
  const drag = useRef<{ id: string; x0: number; moved: boolean } | null>(null);
  const px = DAY_PX[zoom];
  const byId = taskById(data);
  const fine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches;

  const live = useMemo(() => tasks.filter((t) => showDone || !TERMINAL.has(t.status)), [tasks, showDone]);
  const { rows, undated, range, slips } = useMemo(() => {
    const placed = new Map<string, Placed>();
    const undated: Task[] = [];
    for (const t of live) { const pl = place(t); if (pl) placed.set(String(t.id), pl); else undated.push(t); }
    // milestones first (by date), then each section's tasks in order, subtasks under their parent
    const order: { t: Task; depth: number }[] = [];
    const ms = live.filter((t) => t.kind === 'milestone' && placed.has(String(t.id))).sort((a, b) => placed.get(String(a.id))!.diamond!.localeCompare(placed.get(String(b.id))!.diamond!));
    for (const t of ms) order.push({ t, depth: 0 });
    const work = live.filter((t) => t.kind !== 'milestone');
    const ids = new Set(work.map((t) => String(t.id)));
    const kids = new Map<string, Task[]>();
    for (const t of work) if (t.parentId != null && ids.has(String(canon(data, t.parentId)))) kids.set(String(canon(data, t.parentId)), [...(kids.get(String(canon(data, t.parentId))) ?? []), t]);
    const walk = (t: Task, depth: number) => { if (placed.has(String(t.id))) order.push({ t, depth }); for (const k of kids.get(String(t.id)) ?? []) walk(k, depth + 1); };
    const sectionRank = new Map(p.sections.map((s, i) => [String(s.id), i]));
    const tops = work.filter((t) => t.parentId == null || !ids.has(String(canon(data, t.parentId))))
      .sort((a, b) => (sectionRank.get(String(canon(data, a.sectionId))) ?? -1) - (sectionRank.get(String(canon(data, b.sectionId))) ?? -1) || (a.rank < b.rank ? -1 : 1));
    for (const t of tops) walk(t, 0);
    const rows: Row[] = order.map((o, i) => ({ ...o, placed: placed.get(String(o.t.id))!, y: i * ROW }));
    const slips = new Map<string, SlipReason[]>();
    for (const t of live) { const r = slipReasons(t, byId, day.today, p); if (r.length) slips.set(String(t.id), r); }
    return { rows, undated, range: timelineRange([...placed.values()], day.today, p), slips };
  }, [live, data, p, byId, day.today]);

  const x = (d: string) => daysBetween(range.from, d) * px;
  // open on today (a few days before it in view), whatever the zoom
  const scroller = useRef<HTMLDivElement>(null);
  const todayAt = daysBetween(range.from, day.today) * px;
  useEffect(() => { if (scroller.current) scroller.current.scrollLeft = Math.max(0, todayAt - 3 * px); }, [todayAt, px]);
  const days = daysBetween(range.from, range.to) + 1;
  const width = days * px;
  const rowOf = new Map(rows.map((r) => [String(r.t.id), r]));

  // dependency arrows: from what it waits for (its planned finish) to it (its planned start)
  const arrows = rows.flatMap((r) => r.t.dependsOn.map((dep) => {
    const from = rowOf.get(String(canon(data, dep)));
    if (!from) return null;
    const fx = x(plannedFinish(from.t) ?? from.placed.diamond ?? range.from) + px;
    const tx = x(plannedStart(r.t) ?? r.placed.flag ?? r.placed.diamond ?? range.from);
    const late = (slips.get(String(r.t.id)) ?? []).some((s) => (s.why === 'waits_on_later' || s.why === 'waits_on_overdue') && String(s.on.id) === String(from.t.id));
    const y1 = from.y + ROW / 2, y2 = r.y + ROW / 2;
    const mid = Math.max(fx + 8, Math.min(tx - 8, (fx + tx) / 2));
    return { key: `${String(from.t.id)}>${String(r.t.id)}`, d: `M${fx},${y1} H${mid} V${y2} H${tx - 2}`, late };
  })).filter((a): a is NonNullable<typeof a> => !!a);

  /** Move a task's dates by whole days; ask first if what waits for it would start before it's done. */
  function move(t: Task, delta: number) {
    if (!delta) return;
    const moved = shiftDates(t, delta);
    const affected = moveConflicts(t, moved, tasks);
    if (affected.length) { setAsk({ t, days: delta, affected }); return; }
    act.update(t, moved, `Moved ${quote(t.title)} ${delta > 0 ? 'later' : 'earlier'} by ${plural(Math.abs(delta), 'day')}`);
  }
  function confirm(withThem: boolean) {
    if (!ask) return;
    const { t, days: delta } = ask;
    const them = withThem ? dependentsOf([t.id], tasks).filter((d) => !TERMINAL.has(d.status)) : [];
    act.updateEach([t, ...them].map((x0) => ({ task: x0, changes: shiftDates(x0, delta) })),
      withThem ? `Moved ${quote(t.title)} and ${plural(them.length, 'task')} that wait for it by ${plural(Math.abs(delta), 'day')}` : `Moved ${quote(t.title)} by ${plural(Math.abs(delta), 'day')}`);
    setAsk(null);
  }

  const onDown = (e: PointerEvent, t: Task) => {
    if (!fine || e.button !== 0 || p.archivedAt) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: String(t.id), x0: e.clientX, moved: false };
  };
  const onMoveP = (e: PointerEvent) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.x0;
    if (Math.abs(dx) > 4) drag.current.moved = true;
    setNudge({ id: drag.current.id, dx });
  };
  const onUp = (e: PointerEvent, t: Task) => {
    const d = drag.current;
    drag.current = null;
    setNudge(null);
    if (!d) return;
    if (!d.moved) { openTask(t.id); return; }
    move(t, Math.round((e.clientX - d.x0) / px));
  };
  const onKey = (e: KeyboardEvent, t: Task) => {
    if (e.key === 'Enter') { e.preventDefault(); openTask(t.id); return; }
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || p.archivedAt) return;
    e.preventDefault();
    move(t, e.key === 'ArrowLeft' ? -1 : 1);
  };

  const ticks = useMemo(() => {
    const out: { x: number; label: string; major: boolean }[] = [];
    for (let i = 0; i < days; i++) {
      const d = addDays(range.from, i);
      const { m, d: dd } = parts(d);
      if (zoom === 'day') out.push({ x: i * px, label: `${DAY_LETTER[weekdayOf(d)]} ${dd}`, major: dd === 1 });
      else if (zoom === 'week' && weekdayOf(d) === day.weekStart) out.push({ x: i * px, label: `${MONTHS[m - 1]} ${dd}`, major: false });
      else if (zoom === 'month' && dd === 1) out.push({ x: i * px, label: `${MONTHS[m - 1]}${m === 1 ? ` ${parts(d).y}` : ''}`, major: true });
    }
    return out;
  }, [days, range.from, px, zoom, day.weekStart]);

  const slipList = live.filter((t) => slips.has(String(t.id)));
  const marker = (t: Task, kind: 'bar' | 'dot' | 'flag' | 'diamond', left: number, w: number, label: string) => {
    const late = slips.has(String(t.id));
    const shift = nudge?.id === String(t.id) ? nudge.dx : 0;
    return (
      <button key={kind} className={`tl-m tl-${kind} ${late ? 'late' : ''} ${TERMINAL.has(t.status) ? 'done' : ''}`} style={{ left: left + shift, width: w }}
        aria-label={`${t.title}: ${label}${late ? '. Likely to slip.' : ''}`} title={`${t.title}: ${label}`}
        onPointerDown={(e) => onDown(e, t)} onPointerMove={onMoveP} onPointerUp={(e) => onUp(e, t)} onKeyDown={(e) => onKey(e, t)}
        onClick={() => { if (!fine) openTask(t.id); }}>
        {kind === 'diamond' ? <Diamond aria-hidden /> : kind === 'flag' ? <Flag aria-hidden /> : kind === 'bar' && zoom === 'day' && w > 80 ? <span>{t.title}</span> : null}
      </button>
    );
  };

  return (
    <div className="timeline">
      {rows.length > 0 ? (
        <div ref={scroller} className="tl-scroll" role="region" aria-label={`Timeline, ${dayInline(range.from, day.today)} to ${dayInline(range.to, day.today)}`} tabIndex={0}>
          <div className="tl-grid" style={{ width: `calc(var(--tl-label) + ${width}px)` }}>
            <div className="tl-head">
              <div className="tl-label-head">{plural(rows.length, 'task')}</div>
              <div className="tl-scale" style={{ width }}>
                {ticks.map((tk) => <span key={tk.x} className={`tl-tick ${tk.major ? 'major' : ''}`} style={{ left: tk.x }}>{tk.label}</span>)}
              </div>
            </div>
            <div className="tl-body" style={{ height: rows.length * ROW }}>
              {/* placed after the label column, whose width the stylesheet sets (narrower on a phone) */}
              <div className="tl-today" style={{ left: `calc(var(--tl-label) + ${x(day.today) + px / 2}px)` }} aria-hidden />
              {p.deadlineDate && <div className="tl-deadline" style={{ left: `calc(var(--tl-label) + ${x(p.deadlineDate) + px}px)` }} aria-hidden title="The project’s deadline" />}
              <svg className="tl-arrows" width={width} height={rows.length * ROW} style={{ left: 'var(--tl-label)' }} aria-hidden>
                <defs><marker id="tl-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" /></marker></defs>
                {arrows.map((a) => <path key={a.key} d={a.d} className={a.late ? 'late' : ''} markerEnd="url(#tl-head)" />)}
              </svg>
              {rows.map((r) => {
                const { t, placed: pl } = r;
                return (
                  <div key={String(t.key ?? t.id)} className="tl-row" style={{ top: r.y }}>
                    <button className="tl-label" style={{ paddingLeft: 10 + r.depth * 14 }} onClick={() => openTask(t.id)}>
                      {t.kind === 'milestone' && <Diamond className="ms" aria-hidden />}<span>{t.title}</span>
                    </button>
                    <div className="tl-track" style={{ width }}>
                      {pl.bar && marker(t, 'bar', x(pl.bar.from), Math.max(px, (daysBetween(pl.bar.from, pl.bar.to) + 1) * px), `${dayInline(pl.bar.from, day.today)} to ${dayInline(pl.bar.to, day.today)}`)}
                      {pl.dot && marker(t, 'dot', x(pl.dot) + px / 2 - 7, 14, `planned ${dayInline(pl.dot, day.today)}`)}
                      {pl.flag && marker(t, 'flag', x(pl.flag) + px / 2 - 9, 18, `due ${dayInline(pl.flag, day.today)}`)}
                      {pl.diamond && marker(t, 'diamond', x(pl.diamond) + px / 2 - 10, 20, `milestone ${dayInline(pl.diamond, day.today)}`)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <p className="muted small tl-empty">Nothing here has a date yet. Give a task a scheduled day, a deadline, or a start and end, and it appears on the timeline.</p>
      )}

      {slipList.length > 0 && (
        <section className="tl-slips" aria-label="Likely to slip">
          <h3><TriangleAlert aria-hidden />Likely to slip</h3>
          <ul>{slipList.map((t) => (
            <li key={String(t.id)}><button className="link" onClick={() => openTask(t.id)}>{t.title}</button>: {(slips.get(String(t.id)) ?? []).map((s) => slipText(s, day.today)).join('; ')}.</li>
          ))}</ul>
        </section>
      )}

      {undated.length > 0 && (
        <section className="tl-undated" aria-label="No dates yet">
          <h3><CalendarOff aria-hidden />No dates yet <span className="lane-count tnum">{undated.length}</span></h3>
          <p className="muted small">These aren’t on the timeline: nothing is placed on a date it doesn’t have. Open one to give it a day, a deadline, or a start and end.</p>
          <Rows tasks={undated} day={day} opts={{ hideProject: true }} />
        </section>
      )}

      <Dialog open={!!ask} onClose={() => setAsk(null)} title={ask ? `Move ${quote(ask.t.title)} ${ask.days > 0 ? 'later' : 'earlier'} by ${plural(Math.abs(ask.days), 'day')}?` : ''}
        sub={ask ? `${plural(ask.affected.length, 'task')} ${ask.affected.length === 1 ? 'waits' : 'wait'} for it and would start before it’s done:` : undefined}
        footer={<>
          <Button variant="primary" onClick={() => confirm(true)}>Move them too</Button>
          <Button onClick={() => confirm(false)}>Just this one</Button>
          <Button variant="ghost" onClick={() => setAsk(null)}>Cancel</Button>
        </>}>
        <ul className="plain-list">{ask?.affected.map((t) => <li key={String(t.id)}>{t.title} <span className="dim small">({plannedStart(t) ? `starts ${dayInline(plannedStart(t)!, day.today)}` : `due ${dayInline(t.deadlineDate!, day.today)}`})</span></li>)}</ul>
      </Dialog>
    </div>
  );
}

