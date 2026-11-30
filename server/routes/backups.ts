// Backups in Settings → Data: the list and off-site status, Back up now,
// download (encrypted), pin, restore a snapshot, and restore an uploaded file.
// Downloads and restores need a recent second factor.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BackupInfo, BackupStatus } from '../../shared/api';
import type { AppCtx } from '../app';
import { badRequest, notFound, parse } from '../http';
import { requireRecentMfa, requireScope, requireUser } from '../auth/guard';
import { createSnapshot } from '../backup/snapshot';
import { restoreBackup } from '../backup/restore';

type BackupRow = { id: number; created_at: string; reason: string; size_bytes: number; pinned: boolean; key_id: string; offsite_at: string | null; offsite_error: string | null };
const toInfo = (r: BackupRow): BackupInfo => ({
  id: r.id, createdAt: r.created_at, reason: r.reason, sizeBytes: r.size_bytes, pinned: r.pinned, keyId: r.key_id, offsiteAt: r.offsite_at, offsiteError: r.offsite_error,
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });

export function registerBackups(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/backups', async (req) => {
    requireUser(req);
    const rows = await ctx.db.query<BackupRow>(
      `SELECT id, created_at, reason, size_bytes, pinned, key_id, offsite_at, offsite_error FROM backups ORDER BY created_at DESC, id DESC`);
    const last = await ctx.db.one<{ at: string | null; error: string | null }>(
      `SELECT max(offsite_at) AS at, (SELECT offsite_error FROM backups WHERE offsite_error IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS error FROM backups`);
    const configured = !!ctx.config.offsite;
    const lastCopyAt = last?.at ?? null;
    const stale = configured && (!lastCopyAt || ctx.now().getTime() - Date.parse(lastCopyAt) > 48 * 3_600_000);
    return { backups: rows.map(toInfo), offsite: { configured, lastCopyAt, lastError: last?.error ?? null, stale } } satisfies BackupStatus;
  });

  app.post('/api/backups', async (req) => {
    requireUser(req);
    const r = await createSnapshot(ctx.db, ctx.config, 'manual', { force: true, now: ctx.now() });
    return { id: r.id };
  });

  app.patch('/api/backups/:id', async (req) => {
    requireUser(req);
    const { id } = parse(IdParam, req.params);
    const { pinned } = parse(z.object({ pinned: z.boolean() }), req.body);
    const rows = await ctx.db.query(`UPDATE backups SET pinned = $2 WHERE id = $1 RETURNING id`, [id, pinned]);
    if (!rows.length) throw notFound('That backup');
    return { ok: true };
  });

  // a session with a recent code, or an API token with the backup permission (an off-site fetcher)
  app.get('/api/backups/:id/download', async (req, reply) => {
    if (req.auth?.kind === 'token') requireScope(req, 'backup');
    else requireRecentMfa(req);
    const { id } = parse(IdParam, req.params);
    const row = await ctx.db.one<{ data: Buffer; created_at: string }>(`SELECT data, created_at FROM backups WHERE id = $1`, [id]);
    if (!row) throw notFound('That backup');
    const name = `ash-tasks-${row.created_at.replace(/[-:]/g, '').replace(/\.\d+/, '')}.atb`;
    return reply.header('content-type', 'application/octet-stream').header('content-disposition', `attachment; filename="${name}"`)
      .header('cache-control', 'no-store').send(Buffer.from(row.data));
  });

  app.post('/api/backups/:id/restore', async (req) => {
    const { user } = requireRecentMfa(req);
    const { id } = parse(IdParam, req.params);
    const row = await ctx.db.one<{ data: Buffer }>(`SELECT data FROM backups WHERE id = $1`, [id]);
    if (!row) throw notFound('That backup');
    return restoreBackup(ctx.db, ctx.config, Buffer.from(row.data), user.id);
  });

  app.post('/api/backups/restore-upload', { bodyLimit: 250 * 1024 * 1024 }, async (req) => {
    const { user } = requireRecentMfa(req);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Choose a backup file (.atb) to restore.');
    return restoreBackup(ctx.db, ctx.config, req.body, user.id);
  });
}
