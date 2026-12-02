// The same world the device builds (shared/intel/world.ts), loaded on the
// server for one account: for the morning agenda and the daily suggestions
// notice, so they say exactly what Today says. Everything is scoped to the
// user; the loaders take the user id from the caller, never from a request body.

import type { Db } from '../db/db';
import { world, type World } from '../../shared/intel/world';
import { logicalDate } from '../../shared/time/logicalday';
import { loadAreas, loadPeople, loadProjects, loadSettings, loadTasks } from '../tasks/load';
import { loadRoutines } from '../routines/load';
import { userTime } from '../routines/engine';
import { BLOCK_WINDOW, EVENT_WINDOW, loadBlocks, loadCalendars, loadEvents, loadLinks } from '../calendar/load';
import { loadSuggestionStates } from './load';
import type { SuggestionState } from '../../shared/intel/kinds';

/** Finished work is kept this long (as on the device): enough for two weeks of routine history and recent activity. */
const KEEP_DONE_DAYS = 14;

export async function loadWorld(db: Db, userId: number, now: Date): Promise<{ w: World; states: Map<string, SuggestionState> }> {
  const u = await userTime(db, userId);
  const [tasks, projects, areas, people, routines, settings, calendars, events, links, blocks, states] = await Promise.all([
    loadTasks(db, userId, `deleted_at IS NULL AND (completed_at IS NULL OR completed_at > $2::timestamptz - make_interval(days => ${KEEP_DONE_DAYS}))`, [now.toISOString()]),
    loadProjects(db, userId, 'deleted_at IS NULL'),
    loadAreas(db, userId, 'deleted_at IS NULL'),
    loadPeople(db, userId, 'deleted_at IS NULL'),
    loadRoutines(db, userId, 'deleted_at IS NULL'),
    loadSettings(db, userId),
    loadCalendars(db, userId, 'deleted_at IS NULL'),
    loadEvents(db, userId, EVENT_WINDOW),
    loadLinks(db, userId, 'l.deleted_at IS NULL'),
    loadBlocks(db, userId, BLOCK_WINDOW),
    loadSuggestionStates(db, userId),
  ]);
  const self = people.find((p) => p.isSelf);
  const w = world({
    day: { now, today: logicalDate(now, u.zone, u.rollover), tz: u.zone, rollover: u.rollover, selfId: self?.id ?? null, weekStart: u.weekStart },
    tasks, projects, areas, people, calendars, events, links, blocks, routines,
    availability: settings.availability ?? null, health: settings.projectHealth ?? null,
  });
  return { w, states: new Map(states.map((s) => [s.key, s])) };
}
