// The calendar: Day, Week, Month and Agenda, with each kind of thing drawn as
// itself (events, appointments, scheduled tasks, deadlines, time blocks,
// routines, prep and follow-ups) and any of them hidden from Show.
//
// On a computer, Day and Week are time grids: drag across empty time to block
// it for a task (or make an appointment), drag a block to move it, its lower
// edge to resize it; Alt+↑/↓ moves a focused block by a quarter hour. On a
// phone, Day is a grid with the week above it to jump between days, Week is
// the week's days as a list (with each day's capacity), and Month is a compact
// month with dots: tap a day to see it below. Tapping empty time makes
// something there; every change can also be made in its sheet.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarDays, CalendarHeart, ChevronLeft, ChevronRight, CircleCheck, Eye, Flag, Link2, Plus, Repeat, Timer } from 'lucide-react';
import { addDays, type CivilDate, isRealDate, parts, weekdayOf } from '../../../shared/time/civil';
import { civilOf } from '../../../shared/time/zone';
import type { Ref } from '../../../shared/tasks/model';
import { CALENDAR_KINDS, CALENDAR_VIEWS, type CalendarKind, type CalendarView } from '../../../shared/calendar/model';
import { type CalItem, KIND_LABELS, itemsOn, layoutDay, minutesIn, rangeOf, slotAt, step } from '../../../shared/calendar/view';
import type { DayCapacity } from '../../../shared/calendar/capacity';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay, useNow } from '../store/react';
import { ago, clock, dayHeading, dayLabel, minutesLabel, shortDay } from '../format';
import { blockOf, liveCalendars, prefsOf, useCalendarItems, useCapacity } from '../calendar/use';
import { itemWhen } from '../calendar/text';
import { BlockSheet, CapacityCard, EventSheet, LinkQuestions, NewSheet } from '../components/CalendarSheets';
import { Popover, usePhone, usePopover } from '../components/Popover';
import { useOpenTask } from '../components/TaskRow';
import { Button, Empty, PageHead, useOnline } from '../components/ui';

const HOUR = 48; // px per hour in the time grid
const PX = HOUR / 60;
const VIEW_KEY = 'ash.calendar.view';
const VIEW_LABEL: Record<CalendarView, string> = { day: 'Day', week: 'Week', month: 'Month', agenda: 'Agenda' };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const KIND_ICON: Record<CalendarKind, ReactNode> = {
  events: <CalendarDays aria-hidden />, appointments: <CalendarHeart aria-hidden />, tasks: <CircleCheck aria-hidden />, deadlines: <Flag aria-hidden />,
  blocks: <Timer aria-hidden />, routines: <Repeat aria-hidden />, linked: <Link2 aria-hidden />,
};

type Sheet = { kind: 'event'; ref: Ref } | { kind: 'block'; ref: Ref } | { kind: 'new'; date: CivilDate; time: string | null; endTime?: string | null; tab?: 'block' | 'appointment' };

const remembered = (): CalendarView | null => {
  try { const v = localStorage.getItem(VIEW_KEY); return (CALENDAR_VIEWS as readonly string[]).includes(v ?? '') ? (v as CalendarView) : null; } catch { return null; }
};

export function CalendarPage() {
  const phone = usePhone();
  const day = useDay();
  const online = useOnline();
  const [params, setParams] = useSearchParams();
  const qv = params.get('view'), qd = params.get('date');
  const view: CalendarView = (CALENDAR_VIEWS as readonly string[]).includes(qv ?? '') ? (qv as CalendarView) : remembered() ?? (phone ? 'day' : 'week');
  const date: CivilDate = qd && isRealDate(qd) ? qd : day.today;
  const go = (v: CalendarView, d: CivilDate) => {
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* remembered for this visit only */ }
    setParams((p) => { const n = new URLSearchParams(p); n.set('view', v); n.set('date', d); return n; }, { replace: true });
  };
  const { from, to, days } = rangeOf(view, date, day.weekStart);
  const items = useCalendarItems(from, to);
  const caps = useCapacity(view === 'day' || view === 'week' ? days : []);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const openTask = useOpenTask();
  const nav = useNavigate();

  const open = (it: CalItem) => {
    if (it.eventId != null) setSheet({ kind: 'event', ref: it.eventId });
    else if (it.blockId != null) setSheet({ kind: 'block', ref: it.blockId });
    else if (it.taskId != null) openTask(it.taskId);
    else if (it.routineId != null) nav(`/routines/${String(it.routineId)}`);
  };
  const make = (d: CivilDate, time: string | null, endTime?: string | null) => setSheet({ kind: 'new', date: d, time, endTime });

  // keys: t today, d/w/m/a views, ← → move (not while typing)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest('input, textarea, select, [contenteditable], dialog')) return;
      const k = e.key.toLowerCase();
      if (k === 't') go(view, day.today);
      else if (k === 'd' || k === 'w' || k === 'm' || k === 'a') go(({ d: 'day', w: 'week', m: 'month', a: 'agenda' } as const)[k], date);
      else if (e.key === 'ArrowLeft') go(view, step(view, date, -1));
      else if (e.key === 'ArrowRight') go(view, step(view, date, 1));
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const title = view === 'day' ? dayHeading(date, day.today) : view === 'month' ? `${MONTHS[parts(date).m - 1]} ${parts(date).y}`
    : `${shortDay(days[0]!)} – ${shortDay(days[days.length - 1]!)}`;
  const far = from < addDays(day.today, -30) || to > addDays(day.today, 185);

  return (
    <div className="cal-page">
      <PageHead title="Calendar" sub={<SyncLine />} tools={
        <Button variant="primary sm" icon={<Plus aria-hidden />} onClick={() => make(date === day.today ? day.today : date, nextHour(day.time, date === day.today))}>New</Button>
      } />
      <div className="cal-bar">
        <div className="seg" role="group" aria-label="View">
          {CALENDAR_VIEWS.map((v) => <button key={v} className={v === view ? 'on' : ''} aria-pressed={v === view} onClick={() => go(v, date)}>{VIEW_LABEL[v]}</button>)}
        </div>
        <div className="cal-nav">
          <button className="icon-btn" aria-label={`Previous ${view === 'agenda' ? 'two weeks' : view}`} onClick={() => go(view, step(view, date, -1))}><ChevronLeft aria-hidden /></button>
          <Button variant="sm" onClick={() => go(view, day.today)} disabled={date === day.today}>Today</Button>
          <button className="icon-btn" aria-label={`Next ${view === 'agenda' ? 'two weeks' : view}`} onClick={() => go(view, step(view, date, 1))}><ChevronRight aria-hidden /></button>
          <h2 className="cal-title" aria-live="polite">{title}</h2>
        </div>
        <ShowMenu />
      </div>
      <GoogleNotice />
      {far && !online && <p className="cal-help cal-far">This device keeps events from a month back to six months ahead. Further out, Google events show when you’re online.</p>}
      <LinkQuestions limit={5} />

      {view === 'day' && (
        <div className={`cal-day-layout ${phone ? 'phone' : ''}`}>
          <div className="cal-main">
            {phone && <WeekStrip date={date} onPick={(d) => go('day', d)} />}
            <TimeGrid days={days} items={items} caps={caps} onItem={open} onMake={make} />
          </div>
          {caps.get(date) && <aside className="cal-side" aria-label="This day’s time"><h2 className="cal-h">This day</h2><CapacityCard date={date} cap={caps.get(date)!} /></aside>}
        </div>
      )}
      {view === 'week' && (phone ? <DayList days={days} items={items} caps={caps} onItem={open} onDay={(d) => go('day', d)} showEmpty /> : <TimeGrid days={days} items={items} caps={caps} onItem={open} onMake={make} onDay={(d) => go('day', d)} />)}
      {view === 'month' && <MonthGrid days={days} month={parts(date).m} items={items} compact={phone} onItem={open} onDay={(d) => go('day', d)} />}
      {view === 'agenda' && <DayList days={days} items={items} caps={caps} onItem={open} onDay={(d) => go('day', d)} more={() => go('agenda', step('agenda', date, 1))} />}

      {sheet?.kind === 'event' && <EventSheet eventRef={sheet.ref} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'block' && <BlockSheet blockRef={sheet.ref} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'new' && <NewSheet date={sheet.date} time={sheet.time} endTime={sheet.endTime} tab={sheet.tab} onClose={() => setSheet(null)} onMade={(ref) => setSheet({ kind: 'event', ref })} />}
    </div>
  );
}

const nextHour = (time: string, today: boolean) => {
  if (!today) return '09:00';
  const h = Math.min(23, Number(time.slice(0, 2)) + 1);
  return `${String(h).padStart(2, '0')}:00`;
};

function SyncLine() {
  const data = useData();
  const g = data.google;
  if (!g) return <>Your appointments, tasks and time blocks. <Link to="/settings/calendar">Connect Google Calendar</Link> to see your events too.</>;
  if (g.status === 'needs_reauth') return <>Google Calendar needs you to connect again.</>;
  return <>Google Calendar ({g.accountEmail}){g.lastSyncAt ? `, updated ${ago(g.lastSyncAt)}` : ', not updated yet'}.</>;
}

function GoogleNotice() {
  const data = useData();
  const day = useDay();
  const g = data.google;
  if (!g) return null;
  if (g.status === 'needs_reauth') {
    return <div className="cal-notice warn" role="status"><AlertTriangle aria-hidden /><div><b>Google stopped accepting Ash Tasks’ access, so your calendar isn’t updating.</b><p>Your events here are as they were. <Link to="/settings/calendar">Connect it again</Link> to carry on.</p></div></div>;
  }
  if (g.lastError) {
    return <div className="cal-notice" role="status"><AlertTriangle aria-hidden /><div><b>Google Calendar isn’t updating right now.</b><p>{g.lastError}{g.nextAttemptAt ? ` It tries again at ${clock(g.nextAttemptAt, day.tz)}.` : ''} What’s here is as it was last updated.</p></div></div>;
  }
  return null;
}

// ── Show: kinds and calendars ──

function ShowMenu() {
  const data = useData();
  const act = useActions();
  const m = usePopover();
  const prefs = prefsOf(data);
  const cals = liveCalendars(data).filter((c) => c.selected || c.source === 'local');
  const hidden = new Set(prefs.hidden);
  const toggle = (k: CalendarKind) => {
    const next = hidden.has(k) ? prefs.hidden.filter((x) => x !== k) : [...prefs.hidden, k];
    act.cal.setPrefs({ ...prefs, hidden: next }, hidden.has(k) ? `Showing ${KIND_LABELS[k].toLowerCase()}` : `Hid ${KIND_LABELS[k].toLowerCase()}`, true);
  };
  return (
    <>
      <Button ref={m.anchor} variant="sm" icon={<Eye aria-hidden />} aria-haspopup="dialog" aria-expanded={m.open} onClick={m.toggle}>Show{hidden.size ? ` (${CALENDAR_KINDS.length - hidden.size} of ${CALENDAR_KINDS.length})` : ''}</Button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="What the calendar shows" width={300}>
        <div className="cal-show">
          <b>Show</b>
          {CALENDAR_KINDS.map((k) => (
            <label key={k} className="check"><input type="checkbox" checked={!hidden.has(k)} onChange={() => toggle(k)} /><span className={`cal-sw k-${k}`}>{KIND_ICON[k]}</span>{KIND_LABELS[k]}</label>
          ))}
          {cals.length > 0 && <b>Calendars</b>}
          {cals.map((c) => (
            <label key={String(c.id)} className="check"><input type="checkbox" checked={c.shown} onChange={(e) => act.cal.updateCalendar(c, { shown: e.target.checked }, e.target.checked ? `Showing ${c.name}` : `Hid ${c.name}`)} />
              <span className="cal-dot" style={{ background: c.color ?? 'var(--neutral)' }} />{c.name}</label>
          ))}
          <Link to="/settings/calendar" onClick={m.hide}>Calendar settings</Link>
        </div>
      </Popover>
    </>
  );
}

// ── an item ──

function ItemChip({ it, onItem, when = true }: { it: CalItem; onItem: (it: CalItem) => void; when?: boolean }) {
  const day = useDay();
  const start = when && !it.allDay ? itemWhen(it, day.tz, day.today).split(' – ')[0] : null;
  // named by what it shows, in the same order ("Appointment: 2 PM Dentist, 2 PM – 3 PM"), so a spoken "2 PM Dentist" finds it
  const label = `${KIND_LABELS[it.kind].replace(/s$/, '')}: ${start ? `${start} ` : ''}${it.title}, ${itemWhen(it, day.tz, day.today)}${it.cancelled ? ', cancelled' : ''}${it.done ? ', done' : ''}`;
  return (
    <button className={`cal-chip-item k-${it.kind} ${it.done ? 'done' : ''} ${it.cancelled ? 'cancelled' : ''}`} style={it.color ? { ['--cal' as string]: it.color } : undefined}
      aria-label={label} title={label} onClick={() => onItem(it)}>
      {KIND_ICON[it.kind]}{start && <><span className="t">{start}</span>{' '}</>}<span className="n">{it.title}</span>
    </button>
  );
}

// ── the time grid (Day, and Week on a computer) ──

interface Drag { kind: 'move' | 'resize' | 'make'; id: string; dayIdx: number; y0: number; x0: number; top0: number; height0: number; top: number; height: number; dIdx: number; moved: boolean }

function TimeGrid({ days, items, caps, onItem, onMake, onDay }: {
  days: CivilDate[]; items: CalItem[]; caps: Map<CivilDate, DayCapacity>; onItem: (it: CalItem) => void; onMake: (d: CivilDate, time: string | null, end?: string | null) => void; onDay?: (d: CivilDate) => void;
}) {
  const day = useDay();
  const data = useData();
  const act = useActions();
  const now = useNow(60_000);
  const scroll = useRef<HTMLDivElement>(null);
  const cols = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const perDay = useMemo(() => days.map((d) => { const on = itemsOn(items, d, day.tz); return { d, allDay: on.allDay, placed: layoutDay(on.timed, d, day.tz) }; }), [days, items, day.tz]);
  const nowMin = minutesIn(day.today, now.toISOString(), day.tz);
  const key = days.join(',');

  // start the day in view: now (today), or the first thing, or 8 AM
  const scrolledFor = useRef('');
  useLayoutEffect(() => {
    const el = scroll.current;
    // only when the days change, not on every data update
    if (!el || scrolledFor.current === key) return;
    scrolledFor.current = key;
    const first = Math.min(...perDay.flatMap((p) => p.placed.map((x) => x.top)), 24 * 60);
    const target = days.includes(day.today) ? nowMin - 90 : first < 24 * 60 ? first - 30 : 8 * 60;
    el.scrollTop = Math.max(0, Math.min(target, 22 * 60)) * PX;
  }, [key, perDay, days, day.today, nowMin]);

  const timeOf = (min: number) => civilOf(new Date(slotAt(days[0]!, min, day.tz)), day.tz).time;
  const colWidth = () => (cols.current ? cols.current.getBoundingClientRect().width / days.length : 1);
  const minuteAt = (e: PointerEvent, el: HTMLElement) => (e.clientY - el.getBoundingClientRect().top) / PX;

  const start = (e: PointerEvent<HTMLElement>, d: Drag) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = d;
    setDrag(d);
  };
  const moveTo = (e: PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dy = (e.clientY - d.y0) / PX;
    const q = (m: number) => Math.round(m / 15) * 15;
    const next = { ...d, moved: d.moved || Math.abs(e.clientY - d.y0) > 4 || Math.abs(e.clientX - d.x0) > 4 };
    if (d.kind === 'move') {
      next.top = Math.max(0, Math.min(1440 - d.height0, q(d.top0 + dy)));
      next.dIdx = Math.max(0, Math.min(days.length - 1, d.dayIdx + Math.round((e.clientX - d.x0) / colWidth())));
    } else if (d.kind === 'resize') next.height = Math.max(15, Math.min(1440 - d.top0, q(d.height0 + dy)));
    else { const end = q(d.top0 + dy); next.top = Math.min(d.top0, end); next.height = Math.max(15, Math.abs(end - d.top0)); }
    dragRef.current = next;
    setDrag(next);
  };
  const end = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'make') { onMake(days[d.dayIdx]!, timeOf(d.top), d.moved ? timeOf(d.top + d.height) : null); return; }
    const it = perDay[d.dayIdx]!.placed.find((p) => p.item.id === d.id)?.item;
    if (!it) return;
    if (!d.moved) { onItem(it); return; }
    const b = blockOf(data, it.blockId);
    if (!b) return;
    const t = find(data, data.tasks, b.taskId);
    const s = d.kind === 'move' ? slotAt(days[d.dIdx]!, d.top, day.tz) : b.startAt;
    const len = d.kind === 'resize' ? d.height : (Date.parse(b.endAt) - Date.parse(b.startAt)) / 60_000;
    act.cal.moveBlock(b, s, new Date(Date.parse(s) + len * 60_000).toISOString(), t?.title ?? 'the task');
  };
  const nudge = (e: KeyboardEvent, it: CalItem) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !it.blockId) return;
    e.preventDefault();
    const b = blockOf(data, it.blockId);
    if (!b) return;
    const by = (e.key === 'ArrowUp' ? -15 : 15) * 60_000;
    const t = find(data, data.tasks, b.taskId);
    if (e.shiftKey) { if (Date.parse(b.endAt) + by > Date.parse(b.startAt)) act.cal.moveBlock(b, b.startAt, new Date(Date.parse(b.endAt) + by).toISOString(), t?.title ?? 'the task'); }
    else act.cal.moveBlock(b, new Date(Date.parse(b.startAt) + by).toISOString(), new Date(Date.parse(b.endAt) + by).toISOString(), t?.title ?? 'the task');
  };

  const multi = days.length > 1;
  return (
    <div className={`cal-grid ${multi ? 'multi' : 'single'}`} style={{ ['--days' as string]: days.length }}>
      {multi && (
        <div className="cal-head">
          <div className="cal-gutter" />
          {days.map((d) => {
            const c = caps.get(d);
            return (
              <button key={d} className={`cal-dayhead ${d === day.today ? 'today' : ''}`} onClick={() => onDay?.(d)}>
                <span className="dow">{DOW[weekdayOf(d)]}</span> <span className="num">{parts(d).d}</span>
                <span className="sr-only">: {dayHeading(d, day.today)}{c ? `, ${capWords(c)}` : ''}</span>
                {c && <CapMeter c={c} />}
              </button>
            );
          })}
        </div>
      )}
      <div className="cal-allday">
        <div className="cal-gutter"><span>All day</span></div>
        {perDay.map((p) => <div key={p.d} className="cal-allday-cell">{p.allDay.map((it) => <ItemChip key={it.id} it={it} onItem={onItem} when={false} />)}</div>)}
      </div>
      {/* scrolls the hours: focusable, so the keyboard can scroll it too */}
      <div className="cal-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Hours of the day">
        <div className="cal-body" style={{ height: 24 * HOUR }}>
          <div className="cal-gutter cal-hours" aria-hidden>{Array.from({ length: 23 }, (_, h) => <span key={h} style={{ top: (h + 1) * HOUR }}>{hourLabel(h + 1)}</span>)}</div>
          <div className="cal-cols" ref={cols}>
            {perDay.map((p, i) => (
              <div key={p.d} className={`cal-col ${p.d === day.today ? 'today' : ''}`} role="group" aria-label={dayHeading(p.d, day.today)}
                onPointerDown={(e) => { if (e.target === e.currentTarget) { const m = Math.floor(minuteAt(e, e.currentTarget) / 15) * 15; start(e, { kind: 'make', id: '', dayIdx: i, y0: e.clientY, x0: e.clientX, top0: m, height0: 15, top: m, height: 15, dIdx: i, moved: false }); } }}
                onPointerMove={moveTo} onPointerUp={end} onPointerCancel={() => { dragRef.current = null; setDrag(null); }}
                onClick={(e) => { if (e.target === e.currentTarget && !dragRef.current && (e.nativeEvent as globalThis.PointerEvent).pointerType !== 'mouse') onMake(p.d, timeOf(Math.floor(minuteAt(e as unknown as PointerEvent, e.currentTarget) / 30) * 30)); }}>
                {p.placed.map((x) => {
                  const dragging = drag && drag.id === x.item.id && drag.kind !== 'make' ? drag : null;
                  if (dragging && dragging.kind === 'move' && dragging.dIdx !== i) return null;
                  const top = dragging ? dragging.top : x.top, height = dragging ? dragging.height : x.height;
                  const block = x.item.kind === 'blocks';
                  return (
                    <button key={x.item.id} className={`cal-ev k-${x.item.kind} ${x.item.done ? 'done' : ''} ${x.item.cancelled ? 'cancelled' : ''} ${x.item.noLength ? 'mark' : ''} ${x.item.attention ? 'attention' : ''} ${dragging ? 'dragging' : ''}`}
                      style={{ top: top * PX, height: Math.max(height * PX, 18), left: `calc(${(x.col / x.cols) * 100}% + 1px)`, width: `calc(${100 / x.cols}% - 3px)`, ...(x.item.color ? { ['--cal' as string]: x.item.color } : {}) }}
                      aria-label={`${KIND_LABELS[x.item.kind].replace(/s$/, '')}: ${x.item.title}, ${itemWhen(x.item, day.tz, day.today)}${x.item.detail ? ` · ${x.item.detail}` : ''}${x.item.attention === 'conflict' ? ', changed here and in Google' : ''}${block ? '. Alt+arrow keys move it' : ''}`}
                      onClick={(e) => { if (e.detail === 0 || !(e.nativeEvent as globalThis.PointerEvent).pointerType || (e.nativeEvent as globalThis.PointerEvent).pointerType !== 'mouse' || !block) onItem(x.item); }}
                      onKeyDown={(e) => nudge(e, x.item)}
                      onPointerDown={block ? (e) => start(e, { kind: 'move', id: x.item.id, dayIdx: i, y0: e.clientY, x0: e.clientX, top0: x.top, height0: x.height, top: x.top, height: x.height, dIdx: i, moved: false }) : undefined}
                      onPointerMove={block ? moveTo : undefined} onPointerUp={block ? end : undefined}>
                      <span className="n">{KIND_ICON[x.item.kind]}{x.item.title}</span>{' '}
                      {height >= 40 && <span className="t">{itemWhen(x.item, day.tz, day.today)}{x.item.detail ? ` · ${x.item.detail}` : ''}</span>}
                      {block && <span className="grip" aria-hidden onPointerDown={(e) => { e.stopPropagation(); start(e, { kind: 'resize', id: x.item.id, dayIdx: i, y0: e.clientY, x0: e.clientX, top0: x.top, height0: x.height, top: x.top, height: x.height, dIdx: i, moved: false }); }}
                        onPointerMove={moveTo} onPointerUp={end} />}
                    </button>
                  );
                })}
                {drag && drag.kind === 'move' && drag.dIdx === i && drag.dayIdx !== i && (() => {
                  const it = perDay[drag.dayIdx]!.placed.find((p2) => p2.item.id === drag.id)?.item;
                  return it ? <div className="cal-ev k-blocks dragging ghost" style={{ top: drag.top * PX, height: drag.height * PX, left: 1, width: 'calc(100% - 3px)' }}><span className="n">{it.title}</span></div> : null;
                })()}
                {drag && drag.kind === 'make' && drag.dayIdx === i && <div className="cal-make" style={{ top: drag.top * PX, height: drag.height * PX }}>{timeOf(drag.top)}</div>}
                {p.d === day.today && <div className="cal-now" style={{ top: nowMin * PX }} aria-hidden />}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;
const capWords = (c: DayCapacity) => (c.overloaded ? `${minutesLabel(-c.freeMin)} more than your free time` : c.workingMin === 0 ? 'Not a working day' : `${minutesLabel(Math.max(0, c.freeMin))} free`);

function CapMeter({ c }: { c: DayCapacity }) {
  const scale = Math.max(c.availableMin, c.blockedMin + c.estimatedMin, 1);
  return (
    <span className={`cal-meter ${c.overloaded ? 'over' : ''}`} title={`${capWords(c)}: ${minutesLabel(c.blockedMin)} blocked, ${minutesLabel(c.estimatedMin)} estimated, of ${minutesLabel(c.availableMin)} free`}>
      <i className="known" style={{ width: `${(c.blockedMin / scale) * 100}%` }} /><i className="est" style={{ width: `${(c.estimatedMin / scale) * 100}%` }} />
    </span>
  );
}

// ── a phone's week strip, above the Day view ──

function WeekStrip({ date, onPick }: { date: CivilDate; onPick: (d: CivilDate) => void }) {
  const day = useDay();
  const { days } = rangeOf('week', date, day.weekStart);
  const items = useCalendarItems(days[0]!, addDays(days[6]!, 1));
  return (
    <div className="cal-strip" role="group" aria-label="This week">
      {days.map((d) => {
        const on = itemsOn(items, d, day.tz);
        const n = on.allDay.length + on.timed.length;
        return (
          <button key={d} className={`${d === date ? 'on' : ''} ${d === day.today ? 'today' : ''}`} aria-pressed={d === date} onClick={() => onPick(d)}>
            <span className="dow">{DOW[weekdayOf(d)]!.slice(0, 1)}</span> <span className="num">{parts(d).d}</span>{n > 0 && <span className="dot" aria-hidden />}
            <span className="sr-only">: {dayHeading(d, day.today)}, {n} on the calendar</span>
          </button>
        );
      })}
    </div>
  );
}

// ── the days as a list (Agenda, and Week on a phone) ──

function DayList({ days, items, caps, onItem, onDay, showEmpty = false, more }: {
  days: CivilDate[]; items: CalItem[]; caps: Map<CivilDate, DayCapacity>; onItem: (it: CalItem) => void; onDay: (d: CivilDate) => void; showEmpty?: boolean; more?: () => void;
}) {
  const day = useDay();
  const list = days.map((d) => { const on = itemsOn(items, d, day.tz); return { d, items: [...on.allDay, ...on.timed] }; }).filter((x) => showEmpty || x.items.length);
  if (!list.length) {
    return <div className="panel"><Empty icon={<CalendarDays aria-hidden />} title="Nothing on the calendar for these days" action={more ? <Button onClick={more}>The next two weeks</Button> : undefined}>Appointments, time blocks and tasks with a day show here.</Empty></div>;
  }
  return (
    <div className="cal-list">
      {list.map(({ d, items: its }) => {
        const c = caps.get(d);
        return (
          <section key={d} className={`cal-list-day ${d === day.today ? 'today' : ''}`} aria-label={dayHeading(d, day.today)}>
            <button className="cal-list-head" onClick={() => onDay(d)}>
              <span>{dayHeading(d, day.today)}</span>{c && <span className={`cal-list-cap ${c.overloaded ? 'over' : ''}`}>{capWords(c)}</span>}
            </button>
            {its.length ? (
              <ul>
                {its.map((it) => (
                  <li key={it.id}>
                    <button className={`cal-row k-${it.kind} ${it.done ? 'done' : ''} ${it.cancelled ? 'cancelled' : ''}`} style={it.color ? { ['--cal' as string]: it.color } : undefined} onClick={() => onItem(it)}>
                      <span className="when">{itemWhen(it, day.tz, day.today)}</span>
                      <span className="what"><span className="n">{KIND_ICON[it.kind]}{it.title}</span>{it.detail && <span className="cal-meta">{it.detail}</span>}</span>
                      {it.attention && <AlertTriangle className="warn" aria-label={it.attention === 'conflict' ? 'Changed here and in Google' : 'Not in Google Calendar yet'} />}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="cal-help cal-none">Nothing planned.</p>}
          </section>
        );
      })}
      {more && <Button variant="ghost" onClick={more}>The next two weeks</Button>}
    </div>
  );
}

// ── the month ──

function MonthGrid({ days, month, items, compact, onItem, onDay }: { days: CivilDate[]; month: number; items: CalItem[]; compact: boolean; onItem: (it: CalItem) => void; onDay: (d: CivilDate) => void }) {
  const day = useDay();
  const [picked, setPicked] = useState<CivilDate | null>(null);
  const per = useMemo(() => new Map(days.map((d) => { const on = itemsOn(items, d, day.tz); return [d, [...on.allDay, ...on.timed]] as const; })), [days, items, day.tz]);
  const sel = picked && per.has(picked) ? picked : days.includes(day.today) ? day.today : days.find((d) => parts(d).m === month)!;
  return (
    <>
      <div className={`cal-month ${compact ? 'compact' : ''}`} role="grid" aria-label="Month">
        <div className="cal-month-head" role="row">{days.slice(0, 7).map((d) => <span key={d} role="columnheader">{compact ? DOW[weekdayOf(d)]!.slice(0, 1) : DOW[weekdayOf(d)]}</span>)}</div>
        <div className="cal-month-body">
          {/* each week is a row for screen readers; display: contents keeps the cells in the body's grid */}
          {Array.from({ length: Math.ceil(days.length / 7) }, (_, w) => days.slice(w * 7, w * 7 + 7)).map((week) => <div key={week[0]} className="cal-mweek" role="row">{week.map((d) => {
            const its = per.get(d)!;
            const out = parts(d).m !== month;
            if (compact) {
              const kinds = [...new Set(its.map((i) => i.kind))].slice(0, 3);
              return (
                <button key={d} role="gridcell" className={`cal-mcell ${out ? 'out' : ''} ${d === day.today ? 'today' : ''} ${d === sel ? 'on' : ''}`} aria-selected={d === sel}
                  aria-label={`${dayHeading(d, day.today)}, ${its.length} on the calendar`} onClick={() => setPicked(d)}>
                  <span className="num">{parts(d).d}</span><span className="dots" aria-hidden>{kinds.map((k) => <i key={k} className={`k-${k}`} />)}</span>
                </button>
              );
            }
            return (
              <div key={d} role="gridcell" className={`cal-mcell ${out ? 'out' : ''} ${d === day.today ? 'today' : ''}`}>
                <button className="num" onClick={() => onDay(d)} aria-label={`${dayHeading(d, day.today)}: open the day`}>{parts(d).d}</button>
                {its.slice(0, 3).map((it) => <ItemChip key={it.id} it={it} onItem={onItem} />)}
                {its.length > 3 && <button className="cal-more" onClick={() => onDay(d)}>{its.length - 3} more</button>}
              </div>
            );
          })}</div>)}
        </div>
      </div>
      {compact && (
        <section className="cal-list-day" aria-label={dayHeading(sel, day.today)}>
          <button className="cal-list-head" onClick={() => onDay(sel)}><span>{dayHeading(sel, day.today)}</span><span className="cal-meta">Open the day</span></button>
          {per.get(sel)!.length ? (
            <ul>{per.get(sel)!.map((it) => (
              <li key={it.id}><button className={`cal-row k-${it.kind} ${it.done ? 'done' : ''} ${it.cancelled ? 'cancelled' : ''}`} style={it.color ? { ['--cal' as string]: it.color } : undefined} onClick={() => onItem(it)}>
                <span className="when">{itemWhen(it, day.tz, day.today)}</span><span className="what"><span className="n">{KIND_ICON[it.kind]}{it.title}</span>{it.detail && <span className="cal-meta">{it.detail}</span>}</span>
              </button></li>
            ))}</ul>
          ) : <p className="cal-help cal-none">Nothing on {dayLabel(sel, day.today) === 'Today' ? 'today' : shortDay(sel)}.</p>}
        </section>
      )}
    </>
  );
}
