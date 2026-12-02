// Backups in Settings → Data: the list and off-site status (with its retention
// and the last cleanup), Back up now, download (encrypted), pin, restore a
// snapshot, restore an uploaded file, and a dry run of the off-site cleanup.
// Downloads and restores need a recent second factor.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BackupInfo, BackupStatus, CleanupRunInfo } from '../../shared/api';
import type { AppCtx } from '../app';
import { badRequest, notFound, parse } from '../http';
import { requireRecentMfa, requireScope, requireUser } from '../auth/guard';
import { createSnapshot } from '../backup/snapshot';
import { readBackupFile, restoreBackup } from '../backup/restore';
import { SAFETY_DAYS, cleanOffsite } from '../backup/offsite-cleanup';
import { fetchMissingBlobs } from '../backup/blobs';
import { errorSummary } from '../log';

type BackupRow = { id: number; created_at: string; reason: string; size_bytes: number; pinned: boolean; key_id: string; offsite_at: string | null; offsite_error: string | null };
const toInfo = (r: BackupRow): BackupInfo => ({
  id: r.id, createdAt: r.created_at, reason: r.reason, sizeBytes: r.size_bytes, pinned: r.pinned, keyId: r.key_id, offsiteAt: r.offsite_at, offsiteError: r.offsite_error,
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });

export function registerBackups(app: FastifyInstance, ctx: AppCtx) {
  // after a restore (into a new database, say), attachment files the restored rows name start coming back from
  // off-site storage at once, rather than at the next nightly run; anything left over, that run picks up
  const filesBack = () => {
    if (!ctx.config.offsite) return;
    void fetchMissingBlobs(ctx.db, ctx.config, ctx.now(), ctx.fetch).catch((err: unknown) => console.warn(`[backup] fetching files after a restore failed: ${errorSummary(err)}`));
  };
  app.get('/api/backups', async (req) => {
    requireUser(req);
    const rows = await ctx.db.query<BackupRow>(
      `SELECT id, created_at, reason, size_bytes, pinned, key_id, offsite_at, offsite_error FROM backups ORDER BY created_at DESC, id DESC`);
    const last = await ctx.db.one<{ at: string | null; error: string | null }>(
      `SELECT max(offsite_at) AS at, (SELECT offsite_error FROM backups WHERE offsite_error IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS error FROM backups`);
    const configured = !!ctx.config.offsite;
    const lastCopyAt = last?.at ?? null;
    const stale = configured && (!lastCopyAt || ctx.now().getTime() - Date.parse(lastCopyAt) > 48 * 3_600_000);
    const run = await ctx.db.one<{ started_at: string; mode: 'on' | 'dry-run'; outcome: CleanupRunInfo['outcome']; reason: string | null; counts: Record<string, number> }>(
      `SELECT started_at, mode, outcome, reason, counts FROM offsite_cleanup_runs ORDER BY started_at DESC, id DESC LIMIT 1`);
    return {
      backups: rows.map(toInfo),
      offsite: {
        configured, lastCopyAt, lastError: last?.error ?? null, stale,
        retentionDays: ctx.config.offsite?.retentionDays ?? null, safetyDays: SAFETY_DAYS, cleanup: ctx.config.offsite?.cleanup ?? null,
        lastCleanup: run ? { at: run.started_at, mode: run.mode, outcome: run.outcome, reason: run.reason, counts: run.counts } : null,
      },
    } satisfies BackupStatus;
  });

  // what the next off-site cleanup would do, decided the same way, deleting nothing (R33)
  app.post('/api/backups/offsite-cleanup/preview', async (req) => {
    requireUser(req);
    if (!ctx.config.offsite) throw badRequest('Off-site backups aren’t set up.');
    const r = await cleanOffsite(ctx.db, ctx.config, ctx.now(), { mode: 'dry-run' });
    return { at: ctx.now().toISOString(), mode: 'dry-run', outcome: r.outcome, reason: r.reason, counts: r.counts, decisions: r.decisions } satisfies CleanupRunInfo;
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
    const r = await restoreBackup(ctx.db, ctx.config, Buffer.from(row.data), user.id);
    filesBack();
    return r;
  });

  // what an uploaded file holds, before restoring it: when it was made, by which version, and how much is in it
  // (so a file that isn't what you think, such as an older copy under a newer name, is caught before it replaces anything)
  app.post('/api/backups/inspect-upload', { bodyLimit: 250 * 1024 * 1024 }, async (req) => {
    requireRecentMfa(req);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Choose a backup file (.atb) to restore.');
    const data = readBackupFile(req.body, ctx.config);
    const n = (t: string) => data.tables[t]?.length ?? 0;
    return { createdAt: data.createdAt, schemaVersion: data.schemaVersion, counts: { tasks: n('tasks'), projects: n('projects'), people: n('people'), routines: n('routines'), notes: n('notes'), events: n('events') } };
  });

  app.post('/api/backups/restore-upload', { bodyLimit: 250 * 1024 * 1024 }, async (req) => {
    const { user } = requireRecentMfa(req);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Choose a backup file (.atb) to restore.');
    const r = await restoreBackup(ctx.db, ctx.config, req.body, user.id);
    filesBack();
    return r;
  });
}
