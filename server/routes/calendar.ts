// The calendar's reads beyond what a device keeps (a month back to six months
// ahead, server/calendar/load.ts EVENT_WINDOW): the events in a range you've
// moved to, while you're online. Changes go through ops like everything else.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { badRequest, parse } from '../http';
import { requireScope } from '../auth/guard';
import { isRealDate } from '../../shared/time/civil';
import { resolve } from '../../shared/time/zone';
import { loadEvents } from '../calendar/load';

const date = z.string().refine(isRealDate, 'Use a date like 2026-12-01.');

export function registerCalendar(app: FastifyInstance, ctx: AppCtx) {
  /** Events in [from, to) where you are: at most about three months at a time. */
  app.get('/api/calendar/events', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({ from: date, to: date }), req.query);
    if (q.to <= q.from) throw badRequest('The end has to be after the start.');
    const tz = (await ctx.db.one<{ tz: string }>(`SELECT current_tz AS tz FROM users WHERE id = $1`, [userId]))!.tz;
    const a = resolve(q.from, '00:00', tz), b = resolve(q.to, '00:00', tz);
    if (b.getTime() - a.getTime() > 100 * 86_400_000) throw badRequest('Ask for about three months at most.');
    const events = await loadEvents(ctx.db, userId,
      `deleted_at IS NULL AND ((all_day AND start_date < $3::date AND end_date > $2::date) OR (NOT all_day AND start_at < $5 AND end_at > $4))`,
      [q.from, q.to, a.toISOString(), b.toISOString()]);
    return { events };
  });
}
