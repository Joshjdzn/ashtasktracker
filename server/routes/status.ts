// Settings → Status (server/status.ts): yours only, read when you open it.
import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../app';
import { requireUser } from '../auth/guard';
import { systemStatus } from '../status';

export function registerStatus(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/status', async (req) => {
    const { user } = requireUser(req);
    return systemStatus(ctx.db, ctx.config, user.id, ctx.now());
  });
}
