// Insights (Phase 7): your history, counted (shared/intel/insights.ts). The
// server has more history than a device keeps, so it works these out; each
// section comes with how it was counted and a table (the page saves it as CSV).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { parse } from '../http';
import { requireScope } from '../auth/guard';
import { insights } from '../../shared/intel/insights';
import { addDays, weekStartOf } from '../../shared/time/civil';
import { logicalDate } from '../../shared/time/logicalday';
import { resolve } from '../../shared/time/zone';
import { userTime } from '../routines/engine';
import { loadAreas, loadPeople, loadProjects, loadSettings, loadTasks } from '../tasks/load';
import { loadRoutines } from '../routines/load';

export function registerInsights(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/insights', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({ weeks: z.coerce.number().int().min(1).max(52).default(8) }), req.query);
    const u = await userTime(ctx.db, userId);
    const now = ctx.now();
    const today = logicalDate(now, u.zone, u.rollover);
    const from = addDays(weekStartOf(today, u.weekStart), -7 * (q.weeks - 1));
    const since = resolve(addDays(from, -1), '00:00', u.zone).toISOString();
    const [tasks, projects, areas, people, routines, settings, entries] = await Promise.all([
      // open tasks, and anything finished, planned, due or occurring in the range
      loadTasks(ctx.db, userId, `deleted_at IS NULL AND (completed_at IS NULL OR completed_at >= $2::timestamptz OR scheduled_date >= $3::date OR deadline_date >= $3::date)`, [since, from]),
      loadProjects(ctx.db, userId, 'deleted_at IS NULL'),
      loadAreas(ctx.db, userId, 'deleted_at IS NULL'),
      loadPeople(ctx.db, userId, 'is_self'),
      loadRoutines(ctx.db, userId, 'deleted_at IS NULL'),
      loadSettings(ctx.db, userId),
      ctx.db.query<{ task_id: number; started_at: string; ended_at: string }>(
        `SELECT task_id, started_at, ended_at FROM time_entries WHERE user_id = $1 AND ended_at IS NOT NULL AND ended_at >= $2`, [userId, since]),
    ]);
    return {
      from, to: today, weeks: q.weeks,
      sections: insights({
        today, zone: u.zone, rollover: u.rollover, weekStart: u.weekStart, weeks: q.weeks, selfId: people[0]?.id ?? null, tasks, projects, areas, routines, health: settings.projectHealth ?? null,
        timeEntries: entries.map((e) => ({ taskId: Number(e.task_id), startedAt: String(e.started_at), endedAt: String(e.ended_at) })),
      }),
    };
  });
}
