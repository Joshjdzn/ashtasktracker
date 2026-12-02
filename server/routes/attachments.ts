// Attachments: upload a file to a task or a project, and open it. Signed in
// only: there are no public links, and every request is checked against your
// account. Files are served so they can never run as part of the app: images
// may show inline, everything else downloads, all under a sandboxing CSP.
// Deleting and restoring are ops (attachment.delete / .restore), so Undo works.
//
// Uploads need the network (a file isn't queued on the device).

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { badRequest, HttpError, notFound, parse } from '../http';
import { requireScope } from '../auth/guard';
import { MAX_FILE_BYTES, QUOTA_BYTES, cleanFilename, cleanMime, isInline, sizeText } from '../../shared/attachments';
import { recordCreated } from '../activity/undo';
import { loadProjects, loadTasks, refFrom, resolveRef } from '../tasks/load';
import { bytesUsed, readBlob, sha256hex, storeBlob } from '../backup/blobs';
import '../tasks/specs';

const refParam = refFrom;

export function registerAttachments(app: FastifyInstance, ctx: AppCtx) {
  app.post('/api/attachments', { bodyLimit: MAX_FILE_BYTES + 1024 }, async (req) => {
    const { userId } = requireScope(req, 'write');
    const q = parse(z.object({
      task: z.string().max(40).optional(), project: z.string().max(40).optional(),
      name: z.string().min(1).max(1000), key: z.uuid(),
    }).refine((x) => !!x.task !== !!x.project, 'Attach it to a task or a project.'), req.query);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Send the file itself (application/octet-stream).');
    const bytes = req.body;
    if (!bytes.length) throw badRequest('That file is empty.');
    if (bytes.length > MAX_FILE_BYTES) throw new HttpError(413, `That file is too large: ${sizeText(MAX_FILE_BYTES)} at most.`);
    const mime = cleanMime(String(req.headers['x-file-type'] ?? ''));
    const filename = cleanFilename(q.name);
    const batchId = randomUUID();
    return ctx.db.tx(async (db) => {
      const taskId = q.task ? await resolveRef(db, userId, 'tasks', refParam(q.task)) : null;
      const projectId = q.project ? await resolveRef(db, userId, 'projects', refParam(q.project)) : null;
      const live = taskId
        ? await db.one(`SELECT 1 FROM tasks WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [taskId, userId])
        : await db.one(`SELECT 1 FROM projects WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [projectId, userId]);
      if (!live) throw notFound(taskId ? 'That task' : 'That project');
      // one upload at a time per account, so uploads sent all at once can't each pass the space check
      await db.tx(async (t) => {
        await t.query(`SELECT pg_advisory_xact_lock(hashtext('attachments:' || $1::text))`, [userId]);
        const existing = await t.one<{ id: number }>(`SELECT id FROM attachments WHERE user_id = $1 AND client_key = $2`, [userId, q.key]);
        if (existing) return;
        const sha = sha256hex(bytes);
        const have = await t.one(`SELECT 1 FROM blobs WHERE user_id = $1 AND sha256 = $2`, [userId, sha]);
        if (!have && (await bytesUsed(t, userId)) + bytes.length > QUOTA_BYTES) {
          throw new HttpError(413, `That would take your attachments past ${sizeText(QUOTA_BYTES)}. Remove some you no longer need (they leave for good after 30 days in the trash).`);
        }
        await storeBlob(t, userId, bytes);
        const row = await t.one<{ id: number }>(
          `INSERT INTO attachments (user_id, client_key, task_id, project_id, filename, mime, size_bytes, sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [userId, q.key, taskId, projectId, filename, mime, bytes.length, sha]);
        await recordCreated(t, { userId, actor: req.auth?.kind === 'token' ? 'api' : 'me', batchId, entity: 'attachment', id: row!.id });
      });
      return {
        batchId,
        tasks: taskId ? await loadTasks(db, userId, 'id = $2', [taskId]) : [],
        projects: projectId ? await loadProjects(db, userId, 'id = $2', [projectId]) : [],
      };
    });
  });

  app.get('/api/attachments/:id', async (req, reply) => {
    const { userId } = requireScope(req, 'read');
    const { id } = parse(z.object({ id: z.string().max(40) }), req.params);
    const attId = await resolveRef(ctx.db, userId, 'attachments', refParam(id));
    const a = await ctx.db.one<{ filename: string; mime: string; sha256: string; deleted: string | null }>(
      `SELECT filename, mime, sha256, deleted_at AS deleted FROM attachments WHERE id = $1 AND user_id = $2`, [attId, userId]);
    if (!a || a.deleted) throw notFound('That attachment');
    const bytes = await readBlob(ctx.db, userId, a.sha256);
    if (!bytes) throw new HttpError(404, 'That file’s content isn’t here. After a restore it comes back from your off-site backups on the next nightly run.', undefined, 'content_missing');
    const inline = isInline(a.mime) && (req.query as { inline?: string }).inline === '1';
    const ascii = a.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    reply.header('content-type', inline ? a.mime : 'application/octet-stream');
    reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    reply.header('cache-control', 'private, no-store');
    // whatever the file is, it can't run here: no scripts, no frames, no forms
    reply.header('x-attachment', '1');
    return reply.send(bytes);
  });
}
