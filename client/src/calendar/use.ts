// The calendar in React: your prefs and hours (with their defaults), the items
// for a range (from this device's copy; events further out than it keeps are
// fetched while you're online), each day's capacity, and the questions about
// appointments that moved or were cancelled.

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, type CivilDate } from '../../../shared/time/civil';
import type { Ref } from '../../../shared/tasks/model';
import { DEFAULT_AVAILABILITY, DEFAULT_CALENDAR_PREFS, type Availability, type CalendarPrefs, type CalEvent } from '../../../shared/calendar/model';
import { type CalItem, calendarItems } from '../../../shared/calendar/view';
import { type DayCapacity, dayCapacity, tasksForDay } from '../../../shared/calendar/capacity';
import { type LinkQuestion, linkQuestions } from '../../../shared/calendar/links';
import { api } from '../api';
import { canon, find, type Data } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { useAgenda } from '../store/routines';

export const prefsOf = (d: Data): CalendarPrefs => ({ ...DEFAULT_CALENDAR_PREFS, ...(d.settings.calendar ?? {}) });
export const availabilityOf = (d: Data): Availability => d.settings.availability ?? DEFAULT_AVAILABILITY;

/** How far this device keeps events (server/calendar/load.ts EVENT_WINDOW), a little inside it to be safe. */
const KEPT_BACK = 30, KEPT_AHEAD = 185;

export const liveCalendars = (d: Data) => [...d.calendars.values()].filter((c) => !c.deletedAt);
export const eventOf = (d: Data, ref: Ref | null | undefined) => find(d, d.events, ref);
export const blockOf = (d: Data, ref: Ref | null | undefined) => find(d, d.blocks, ref);
export const linksOfEvent = (d: Data, ref: Ref) => [...d.links.values()].filter((l) => !l.deletedAt && String(canon(d, l.eventId)) === String(canon(d, ref)));
export const linksOfTask = (d: Data, ref: Ref) => [...d.links.values()].filter((l) => !l.deletedAt && String(canon(d, l.taskId)) === String(canon(d, ref)));
export const blocksOfTask = (d: Data, ref: Ref) => [...d.blocks.values()].filter((b) => !b.deletedAt && String(canon(d, b.taskId)) === String(canon(d, ref)))
  .sort((a, b) => a.startAt.localeCompare(b.startAt));

/** Events beyond what this device keeps, for a range you've moved to (online only; nothing is fetched inside the kept range). */
function useFarEvents(from: CivilDate, to: CivilDate, today: CivilDate): CalEvent[] {
  const far = from < addDays(today, -KEPT_BACK) || to > addDays(today, KEPT_AHEAD);
  const q = useQuery({
    queryKey: ['calendar-events', from, to],
    queryFn: () => api<{ events: CalEvent[] }>(`/api/calendar/events?from=${from}&to=${to}`),
    enabled: far && typeof navigator !== 'undefined' && navigator.onLine,
    staleTime: 60_000,
  });
  return far ? (q.data?.events ?? []) : [];
}

/** Everything the calendar draws in [from, to). */
export function useCalendarItems(from: CivilDate, to: CivilDate): CalItem[] {
  const data = useData();
  const day = useDay();
  const occ = useAgenda(from, addDays(to, -1));
  const far = useFarEvents(from, to, day.today);
  const prefs = prefsOf(data);
  return useMemo(() => {
    const events = [...data.events.values()];
    const known = new Set(events.map((e) => String(e.id)));
    for (const e of far) if (!known.has(String(e.id))) events.push(e);
    return calendarItems({
      calendars: liveCalendars(data), events, tasks: liveTasks(data), blocks: [...data.blocks.values()], links: [...data.links.values()],
      occurrences: occ.map((o) => ({ routineId: o.routine.id, task: o.task, planned: o.planned })), key: (r) => String(canon(data, r)),
    }, from, to, day.tz, prefs.hidden);
  }, [data, far, occ, from, to, day.tz, prefs.hidden]);
}

/** Capacity for one day (the Day view, Today) or several (the Week view). */
export function capacityFor(data: Data, date: CivilDate, zone: string, fromMinute?: number): DayCapacity {
  const busyCals = new Set(liveCalendars(data).filter((c) => c.countsAsBusy).map((c) => String(canon(data, c.id))));
  return dayCapacity({
    date, zone, availability: availabilityOf(data),
    events: [...data.events.values()].filter((e) => busyCals.has(String(canon(data, e.calendarId)))),
    blocks: [...data.blocks.values()], tasks: tasksForDay(liveTasks(data), date), fromMinute,
  });
}

export function useCapacity(dates: CivilDate[]): Map<CivilDate, DayCapacity> {
  const data = useData();
  const day = useDay();
  const key = dates.join(',');
  // today: what's left of it (to the quarter hour, so it doesn't recompute every minute)
  const nowMin = Math.floor((Number(day.time.slice(0, 2)) * 60 + Number(day.time.slice(3, 5))) / 15) * 15;
  return useMemo(() => new Map(key ? key.split(',').map((d) => [d, capacityFor(data, d, day.tz, d === day.today ? nowMin : undefined)] as const) : []), [data, day.tz, day.today, nowMin, key]);
}

/** Tasks tied to appointments that moved or were cancelled, set to ask you. */
export function useLinkQuestions(): LinkQuestion[] {
  const data = useData();
  const day = useDay();
  return useMemo(() => linkQuestions([...data.links.values()], (id) => find(data, data.tasks, id), (id) => find(data, data.events, id), day.tz), [data, day.tz]);
}
