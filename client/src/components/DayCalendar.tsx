// The calendar where you plan: Today (what's on today, the time it leaves,
// prep for what's coming, appointments that changed), the end of the day
// (tomorrow), the weekly review (next week) and the Overview (this week's
// load against your time). Read-only summaries: changes happen in their sheets
// or the calendar, and only when you choose them.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CalendarDays } from 'lucide-react';
import { addDays, type CivilDate } from '../../../shared/time/civil';
import { TERMINAL, type Task } from '../../../shared/tasks/model';
import { civilOf } from '../../../shared/time/zone';
import type { CalItem } from '../../../shared/calendar/view';
import type { DayCapacity } from '../../../shared/calendar/capacity';
import { canon, find } from '../store/local';
import { useData, useDay } from '../store/react';
import { itemsOn } from '../../../shared/calendar/view';
import { useCalendarItems, useCapacity } from '../calendar/use';
import { itemWhen } from '../calendar/text';
import { dayHeading, dayInline, dayLabel, minutesLabel } from '../format';
import { BlockSheet, CapacityCard, EventSheet, LinkQuestions, eventWhen } from './CalendarSheets';
import { Lane, Rows } from './Lists';

type Sheet = { kind: 'event' | 'block'; ref: CalItem['eventId'] } | null;
const SHOWN = new Set(['events', 'appointments', 'blocks']);

/** Timed things on a day, and its all-day events (not tasks: those are in their own lanes). */
function dayItems(items: CalItem[], date: CivilDate, zone: string): CalItem[] {
  const on = itemsOn(items, date, zone);
  return [...on.allDay, ...on.timed].filter((i) => SHOWN.has(i.kind) && !i.cancelled);
}

function ItemRows({ items, onOpen, past, withDay }: { items: CalItem[]; onOpen: (s: Sheet) => void; past?: (it: CalItem) => boolean; withDay?: boolean }) {
  const day = useDay();
  const dayOf = (it: CalItem) => (it.allDay ? it.startDate! : civilOf(new Date(it.start!), day.tz).date);
  return (
    <ul className="cal-digest">
      {items.map((it) => (
        <li key={it.id}>
          <button className={`cal-row k-${it.kind} ${past?.(it) ? 'done' : ''}`} style={it.color ? { ['--cal' as string]: it.color } : undefined}
            onClick={() => onOpen(it.blockId != null ? { kind: 'block', ref: it.blockId } : { kind: 'event', ref: it.eventId })}>
            <span className="when">{withDay ? `${dayLabel(dayOf(it), day.today)}, ` : ''}{itemWhen(it, day.tz, day.today)}</span>
            <span className="what"><span className="n">{it.title}</span>{it.detail && <span className="cal-meta">{it.kind === 'blocks' ? 'Time block' : it.detail}</span>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Sheets({ sheet, close }: { sheet: Sheet; close: () => void }) {
  if (!sheet || sheet.ref == null) return null;
  return sheet.kind === 'event' ? <EventSheet eventRef={sheet.ref} onClose={close} /> : <BlockSheet blockRef={sheet.ref} onClose={close} />;
}

/** Tasks tied to appointments in the next `days` days that aren't done: the preparation still to do. */
function usePrep(from: CivilDate, days: number): { t: Task; why: string }[] {
  const data = useData();
  const day = useDay();
  return useMemo(() => {
    const end = addDays(from, days);
    const out: { t: Task; why: string; at: string }[] = [];
    for (const l of data.links.values()) {
      if (l.deletedAt || l.relation !== 'prep') continue;
      const e = find(data, data.events, l.eventId), t = find(data, data.tasks, l.taskId);
      if (!e || !t || e.deletedAt || e.status === 'cancelled' || t.deletedAt || TERMINAL.has(t.status)) continue;
      const start = e.allDay ? e.startDate! : e.startAt!;
      const startDay = e.allDay ? e.startDate! : civilOf(new Date(e.startAt!), day.tz).date;
      if (startDay < from || startDay >= end) continue;
      out.push({ t, why: `For ${e.title}, ${eventWhen(e, day.tz, day.today)}`, at: start });
    }
    return out.sort((a, b) => a.at.localeCompare(b.at)).map(({ t, why }) => ({ t, why }));
  }, [data, from, days, day.tz, day.today]);
}

/** "An overlap", "A block outside your hours", "2 overlaps and a block outside your hours". */
export function flagWords(c: DayCapacity): string {
  const over = c.conflicts.filter((x) => x.kind !== 'block_outside_hours').length, out = c.conflicts.length - over;
  const parts = [over ? (over === 1 ? 'an overlap' : `${over} overlaps`) : '', out ? (out === 1 ? 'a block outside your hours' : `${out} blocks outside your hours`) : ''].filter(Boolean);
  const s = parts.join(' and ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const relevant = (c: DayCapacity | undefined) => !!c && (c.blockedMin > 0 || c.estimatedMin > 0 || c.busyMin > 0 || c.conflicts.length > 0);

// ── Today ──

export function TodayCalendar() {
  const day = useDay();
  const data = useData();
  const tomorrow = addDays(day.today, 1);
  const items = useCalendarItems(day.today, tomorrow);
  const today = useMemo(() => dayItems(items, day.today, day.tz), [items, day.today, day.tz]);
  const caps = useCapacity([day.today]);
  const cap = caps.get(day.today);
  const prep = usePrep(day.today, 3);
  const [sheet, setSheet] = useState<Sheet>(null);
  const hasCalendar = data.google || [...data.events.values()].some((e) => !e.deletedAt) || [...data.blocks.values()].some((b) => !b.deletedAt);
  if (!hasCalendar && !relevant(cap)) return <LinkQuestions limit={3} />;
  const now = day.now.getTime();
  return (
    <>
      <LinkQuestions limit={3} />
      <Lane title="On your calendar" tone="cyan" count={today.length} id="lane-calendar"
        sub={today.length ? undefined : 'Nothing booked today.'} tools={<Link className="link small" to={`/calendar?view=day&date=${day.today}`}>Calendar</Link>}>
        <div className="stack s3">
          {today.length > 0 && <ItemRows items={today} onOpen={setSheet} past={(it) => !it.allDay && Date.parse(it.end ?? it.start!) < now} />}
          {cap && relevant(cap) && <CapacityCard date={day.today} cap={cap} compact />}
          {cap && cap.conflicts.length > 0 && <p className="cal-help"><AlertTriangle aria-hidden className="cal-inline-ic" />{flagWords(cap)} today. <Link to={`/calendar?view=day&date=${day.today}`}>See the day</Link></p>}
          {prep.length > 0 && (
            <div className="stack s2">
              <b className="cal-sub">Preparation for the next three days</b>
              <Rows tasks={prep.map((p) => p.t)} day={day} reasons={new Map(prep.map((p) => [p.t, p.why]))} />
            </div>
          )}
        </div>
      </Lane>
      <Sheets sheet={sheet} close={() => setSheet(null)} />
    </>
  );
}

// ── the end of the day: tomorrow ──

export function TomorrowCalendar() {
  const day = useDay();
  const tomorrow = addDays(day.today, 1);
  const items = useCalendarItems(tomorrow, addDays(tomorrow, 1));
  const list = useMemo(() => dayItems(items, tomorrow, day.tz), [items, tomorrow, day.tz]);
  const cap = useCapacity([tomorrow]).get(tomorrow);
  const prep = usePrep(tomorrow, 1).filter((p) => !p.t.completedAt);
  const [sheet, setSheet] = useState<Sheet>(null);
  if (!list.length && !relevant(cap) && !prep.length) return null;
  return (
    <section className="panel" aria-label="Tomorrow on your calendar">
      <div className="panel-head"><h2>Tomorrow on your calendar</h2><p className="sub">{dayHeading(tomorrow, day.today)}</p></div>
      <div className="stack s3">
        {list.length ? <ItemRows items={list} onOpen={setSheet} /> : <p className="muted">Nothing booked.</p>}
        {cap && relevant(cap) && <CapacityCard date={tomorrow} cap={cap} />}
        {prep.length > 0 && (
          <div className="stack s2">
            <b className="cal-sub">Still to prepare</b>
            <Rows tasks={prep.map((p) => p.t)} day={day} reasons={new Map(prep.map((p) => [p.t, p.why]))} />
          </div>
        )}
      </div>
      <Sheets sheet={sheet} close={() => setSheet(null)} />
    </section>
  );
}

// ── the weekly review: next week ──

/** How many things next week has on the calendar (for whether the step shows). */
export function useWeekCount(from: CivilDate): number {
  const items = useCalendarItems(from, addDays(from, 7));
  const prep = usePrep(from, 7);
  return useMemo(() => items.filter((i) => SHOWN.has(i.kind) && !i.cancelled).length, [items]) + prep.length;
}

export function WeekCalendar({ from }: { from: CivilDate }) {
  const day = useDay();
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(from, i)), [from]);
  const items = useCalendarItems(from, addDays(from, 7));
  const caps = useCapacity(days);
  const prep = usePrep(from, 7);
  const [sheet, setSheet] = useState<Sheet>(null);
  const over = days.filter((d) => caps.get(d)?.overloaded);
  return (
    <div className="stack s3">
      <p className="muted">From {dayInline(from, day.today)} to {dayInline(addDays(from, 6), day.today)}: what’s booked, how full each day is, and what to prepare.{over.length ? ` ${over.length === 1 ? 'One day is' : `${over.length} days are`} fuller than your time.` : ''}</p>
      {days.map((d) => {
        const list = dayItems(items, d, day.tz);
        const c = caps.get(d);
        if (!list.length && !(c && (c.overloaded || c.conflicts.length))) return null;
        return (
          <div key={d} className="cal-week-day">
            <div className="cal-week-head"><b>{dayHeading(d, day.today)}</b>{c && <LoadLine c={c} />}</div>
            {list.length > 0 && <ItemRows items={list} onOpen={setSheet} />}
            {c && c.conflicts.length > 0 && <p className="cal-help"><AlertTriangle aria-hidden className="cal-inline-ic" />{flagWords(c)}. <Link to={`/calendar?view=day&date=${d}`}>See the day</Link></p>}
          </div>
        );
      })}
      {prep.length > 0 && (
        <div className="stack s2">
          <b className="cal-sub">Preparation for the week’s appointments</b>
          <Rows tasks={prep.map((p) => p.t)} day={day} reasons={new Map(prep.map((p) => [p.t, p.why]))} />
        </div>
      )}
      <Link className="btn sm" to={`/calendar?view=week&date=${from}`}><CalendarDays aria-hidden />Open the week</Link>
      <Sheets sheet={sheet} close={() => setSheet(null)} />
    </div>
  );
}

function LoadLine({ c }: { c: DayCapacity }) {
  const scale = Math.max(c.availableMin, c.blockedMin + c.estimatedMin, 1);
  const words = c.overloaded ? `${minutesLabel(-c.freeMin)} more than your time` : c.workingMin === 0 ? 'Not a working day' : `${minutesLabel(Math.max(0, c.freeMin))} free`;
  return (
    <span className={`cal-load ${c.overloaded ? 'over' : ''}`}>
      <span className="cal-meter" aria-hidden><i className="known" style={{ width: `${(c.blockedMin / scale) * 100}%` }} /><i className="est" style={{ width: `${(c.estimatedMin / scale) * 100}%` }} /></span>
      <span>{words}</span>
    </span>
  );
}

// ── the Overview: this week's time ──

export function WeekLoadWidget() {
  const day = useDay();
  const data = useData();
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(day.today, i)), [day.today]);
  const caps = useCapacity(days);
  const items = useCalendarItems(day.today, addDays(day.today, 7));
  const next = useMemo(() => items.filter((i) => i.kind === 'appointments' && !i.cancelled && (i.allDay || Date.parse(i.end ?? i.start!) > day.now.getTime())).slice(0, 4), [items, day.now]);
  const over = days.filter((d) => caps.get(d)?.overloaded).length;
  const [sheet, setSheet] = useState<Sheet>(null);
  const known = [...caps.values()].reduce((n, c) => n + c.blockedMin, 0), est = [...caps.values()].reduce((n, c) => n + c.estimatedMin, 0);
  const free = [...caps.values()].reduce((n, c) => n + c.availableMin, 0);
  const unsized = new Set([...caps.values()].flatMap((c) => c.unestimated.map((t) => String(canon(data, t.id))))).size;
  return (
    <div className="stack s3">
      <p className="muted small">{minutesLabel(known)} blocked and about {minutesLabel(est)} estimated, of {minutesLabel(free)} free in the next seven days{unsized ? `; ${unsized} task${unsized === 1 ? '' : 's'} with no estimate not counted` : ''}.{over ? ` ${over === 1 ? 'One day is' : `${over} days are`} fuller than your time.` : ''}</p>
      <ul className="cal-week-load">
        {days.map((d) => { const c = caps.get(d)!; return <li key={d}><Link to={`/calendar?view=day&date=${d}`}>{dayLabel(d, day.today)}</Link><LoadLine c={c} /></li>; })}
      </ul>
      {next.length > 0 && (
        <>
          <b className="cal-sub">Next appointments</b>
          <ItemRows items={next} onOpen={setSheet} withDay />
        </>
      )}
      <Sheets sheet={sheet} close={() => setSheet(null)} />
    </div>
  );
}
