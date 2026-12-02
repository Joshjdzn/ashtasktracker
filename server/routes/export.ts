// Settings → Data → Export everything (R30): one .zip of all your data
// (server/export/zip.ts). It holds everything you've written, so it needs a
// recent second factor, like a backup download. The client asks first
// (POST /api/export/check, which can prompt for a code), then lets the browser
// download GET /api/export straight to a file, so a large export never sits in
// the page's memory.

import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { AppCtx } from '../app';
import { requireRecentMfa } from '../auth/guard';
import { newBatch, record } from '../activity/record';
import { exportZip } from '../export/zip';
import { civilOf } from '../../shared/time/zone';

export function registerExport(app: FastifyInstance, ctx: AppCtx) {
  app.post('/api/export/check', async (req) => {
    requireRecentMfa(req);
    return { ok: true };
  });

  app.get('/api/export', async (req, reply) => {
    const { user } = requireRecentMfa(req);
    const now = ctx.now();
    const name = `ash-tasks-export-${civilOf(now, user.current_tz).date}.zip`;
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'exported' });
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${name}"`)
      .header('cache-control', 'no-store').send(Readable.from(exportZip(ctx.db, user.id, now)));
  });
}
