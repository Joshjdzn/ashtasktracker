// The task API: changes (POST /api/ops), the working set a device keeps
// (GET /api/sync), search, a task's history, the archive and trash, and
// capture from outside (POST /api/capture: Shortcuts, Siri, scripts).

import { randomUUID } from 'node:crypto';
import { uuidFrom } from '../ids';
import { refFrom } from '../tasks/load';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import type { Db } from '../db/db';
import { badRequest, parse } from '../http';
import { requireScope } from '../auth/guard';
import { IDEMPOTENCY_HEADER } from '../../shared/api';
import { MAX_OPS_PER_REQUEST, type Op } from '../../shared/ops';
import type { TaskPerson, WorkingSet } from '../../shared/tasks/model';
import { parseCapture } from '../../shared/capture/parse';
import { fieldsFromCapture } from '../../shared/capture/fields';
import { logicalDate } from '../../shared/time/logicalday';
import { civilOf } from '../../shared/time/zone';
import { loadAreas, loadFields, loadNav, loadNotes, loadPeople, loadProjects, loadReviews, loadSettings, loadTasks, loadTemplates, loadViews, resolveRef } from '../tasks/load';
import { BLOCK_WINDOW, EVENT_WINDOW, loadBlocks, loadCalendars, loadEvents, loadGoogleStatus, loadLinks } from '../calendar/load';
import { runOps } from '../ops/run';
import { loadGroups, loadPauses, loadRoutines, loadTimer, resolveRoutineRef } from '../routines/load';
import '../tasks/specs';
import { loadSuggestionStates } from '../intel/load';

/** Recently finished work stays on the device (Done today, quick undo); older work is in the archive. */
const KEEP_DONE_DAYS = 14;
/** Weekly reviews a device keeps: this one and the last few (to resume, and to say when you last did one). */
const KEEP_REVIEW_DAYS = 35;
/** Deltas overlap by this much, so a slow transaction that committed late is never missed. */
const OVERLAP_SECONDS = 60;
const ARCHIVE_PAGE = 60;

/**
 * Run `fn` in a transaction where pg_trgm's fuzzy-match operators use these thresholds: `q <% text` (a word of
 * the text is close to q) at 0.45 and `name % q` at 0.35. Written as operators, the trigram indexes answer them;
 * the same test written as `word_similarity(q, text) > 0.45` reads every row (117 ms → 4 ms on ten years of tasks).
 */
function fuzzy<T>(db: Db, fn: (t: Db) => Promise<T>): Promise<T> {
  return db.tx(async (t) => {
    await t.query(`SELECT set_config('pg_trgm.word_similarity_threshold', '0.45', true), set_config('pg_trgm.similarity_threshold', '0.35', true)`);
    return fn(t);
  });
}

/** The most individual changes one /api/ops request may make, counting every item inside proposals and bulk edits. */
export const MAX_CHANGES_PER_REQUEST = 2000;
/** How many changes an op makes (read from what was sent, before it's checked). */
function weightOf(raw: unknown, depth = 0): number {
  if (!raw || typeof raw !== 'object' || depth > 2) return 1;
  const o = raw as Record<string, unknown>;
  const len = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]).length : 0);
  if (Array.isArray(o.ops)) return Math.max(1, (o.ops as unknown[]).reduce<number>((n, x) => n + weightOf(x, depth + 1), 0));
  return Math.max(1, len('refs'), len('tasks'), len('items'));
}

export function registerData(app: FastifyInstance, ctx: AppCtx) {
  app.post('/api/ops', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const { userId } = requireScope(req, 'write');
    const { ops } = parse(z.object({ ops: z.array(z.unknown()).min(1).max(MAX_OPS_PER_REQUEST) }), req.body);
    // a few ops can each carry many changes (a proposal, a bulk edit): the whole request has a budget
    if (ops.reduce<number>((n, o) => n + weightOf(o), 0) > MAX_CHANGES_PER_REQUEST) throw badRequest('That’s too many changes at once. Send them in smaller batches.');
    const results = await runOps(ctx.db, userId, ops, { now: ctx.now, actor: req.auth?.kind === 'token' ? 'api' : 'me' });
    // a token that may change things but not read them gets back only whether each change worked, not the records
    const reads = req.auth?.kind !== 'token' || req.auth.scopes.includes('read');
    return { results: reads ? results : results.map((r) => ({ id: r.id, ok: r.ok, ...(r.ok ? { batchId: r.batchId } : { error: r.error }) })) };
  });

  app.get('/api/sync', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({ since: z.iso.datetime().optional(), epoch: z.uuid().optional() }), req.query);
    const u = await ctx.db.one<{ epoch: string; now: string }>(`SELECT sync_epoch AS epoch, now() AS now FROM users WHERE id = $1`, [userId]);
    const full = !q.since || q.epoch !== u!.epoch;
    const since = q.since ? new Date(Date.parse(q.since) - OVERLAP_SECONDS * 1000).toISOString() : null;
    const [tasks, projects, areas, people, views, tags, nav, routines, groups, pauses, timer, settings, notes, fields, templates, reviews] = await Promise.all([
      full ? loadTasks(ctx.db, userId, `deleted_at IS NULL AND (completed_at IS NULL OR completed_at > now() - make_interval(days => ${KEEP_DONE_DAYS}))`)
        // written as a union so each part comes from its index (an OR with a subquery read every task: 24 ms → 0.1 ms)
        : loadTasks(ctx.db, userId, `id IN (SELECT id FROM tasks WHERE user_id = $1 AND updated_at > $2
                                     UNION ALL SELECT task_id FROM attachments WHERE user_id = $1 AND updated_at > $2 AND task_id IS NOT NULL)`, [since]),
      full ? loadProjects(ctx.db, userId, 'deleted_at IS NULL')
        : loadProjects(ctx.db, userId, `id IN (SELECT id FROM projects WHERE user_id = $1 AND updated_at > $2 UNION ALL SELECT project_id FROM project_sections WHERE updated_at > $2
                                           UNION ALL SELECT project_id FROM attachments WHERE user_id = $1 AND updated_at > $2 AND project_id IS NOT NULL)`, [since]),
      full ? loadAreas(ctx.db, userId, 'deleted_at IS NULL') : loadAreas(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadPeople(ctx.db, userId, 'deleted_at IS NULL') : loadPeople(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadViews(ctx.db, userId, 'deleted_at IS NULL') : loadViews(ctx.db, userId, 'updated_at > $2', [since]),
      ctx.db.query<{ name: string }>(`SELECT name FROM tags WHERE user_id = $1 ORDER BY lower(name)`, [userId]),
      loadNav(ctx.db, userId),
      full ? loadRoutines(ctx.db, userId, 'deleted_at IS NULL') : loadRoutines(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadGroups(ctx.db, userId, 'deleted_at IS NULL') : loadGroups(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadPauses(ctx.db, userId, 'deleted_at IS NULL') : loadPauses(ctx.db, userId, 'updated_at > $2', [since]),
      loadTimer(ctx.db, userId),
      loadSettings(ctx.db, userId),
      full ? loadNotes(ctx.db, userId, 'deleted_at IS NULL') : loadNotes(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadFields(ctx.db, userId, 'deleted_at IS NULL') : loadFields(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadTemplates(ctx.db, userId, 'deleted_at IS NULL') : loadTemplates(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadReviews(ctx.db, userId, `period_start > (now() - make_interval(days => ${KEEP_REVIEW_DAYS}))::date`) : loadReviews(ctx.db, userId, 'updated_at > $2', [since]),
    ]);
    // the calendar: your calendars, the events a device keeps (a month back to six months ahead, and any appointment or
    // event a task is tied to), links and blocks; Google's connection without anything secret
    const [calendars, events, links, blocks, google, suggestionStates] = await Promise.all([
      full ? loadCalendars(ctx.db, userId, 'deleted_at IS NULL') : loadCalendars(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadEvents(ctx.db, userId, EVENT_WINDOW) : loadEvents(ctx.db, userId, 'updated_at > $2', [since]),
      full ? loadLinks(ctx.db, userId, 'l.deleted_at IS NULL') : loadLinks(ctx.db, userId, 'l.updated_at > $2', [since]),
      full ? loadBlocks(ctx.db, userId, BLOCK_WINDOW) : loadBlocks(ctx.db, userId, 'updated_at > $2', [since]),
      loadGoogleStatus(ctx.db, userId),
      full ? loadSuggestionStates(ctx.db, userId) : loadSuggestionStates(ctx.db, userId, 'updated_at > $2', [since]),
    ]);
    return {
      tasks, projects, areas, people, notes, views, fields, templates, reviews, tags: tags.map((t) => t.name), nav, routines, groups, pauses, timer, settings,
      calendars, events, links, blocks, google, suggestionStates, cursor: u!.now, epoch: u!.epoch, full,
    } satisfies WorkingSet;
  });

  app.get('/api/search', async (req) => {
    const { userId } = requireScope(req, 'read');
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(200) }), req.query);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const { ids, projects, areas, people, notes } = await fuzzy(ctx.db, async (t) => {
      const named = 'deleted_at IS NULL AND (name ILIKE $2 OR name % $3)';
      const [ids, projects, areas, people, notes] = await Promise.all([
        t.query<{ id: number }>(
          `SELECT id FROM tasks
            WHERE user_id = $1 AND deleted_at IS NULL AND kind <> 'occurrence'
              AND (search @@ websearch_to_tsquery('english', $2) OR title ILIKE $3 OR $2 <% title)
            ORDER BY (completed_at IS NULL) DESC, ts_rank(search, websearch_to_tsquery('english', $2)) DESC, word_similarity($2, title) DESC, updated_at DESC
            LIMIT 40`, [userId, q, like]),
        loadProjects(t, userId, named, [like, q]),
        loadAreas(t, userId, named, [like, q]),
        loadPeople(t, userId, named, [like, q]),
        loadNotes(t, userId, 'deleted_at IS NULL AND (body ILIKE $2 OR $3 <% body)', [like, q]),
      ]);
      return { ids, projects, areas, people, notes };
    });
    const tasks = ids.length ? await loadTasks(ctx.db, userId, 'id = ANY($2::bigint[])', [ids.map((r) => r.id)]) : [];
    const order = new Map(ids.map((r, i) => [r.id, i]));
    tasks.sort((a, b) => order.get(a.id as number)! - order.get(b.id as number)!);
    return { tasks, projects: projects.slice(0, 10), areas: areas.slice(0, 10), people: people.slice(0, 10), notes: notes.slice(0, 20) };
  });

  // A project's history: the project, its sections, its tasks and its notes, newest first.
  app.get('/api/projects/:ref/history', async (req) => {
    const { userId } = requireScope(req, 'read');
    const { ref } = parse(z.object({ ref: z.string().max(40) }), req.params);
    const q = parse(z.object({ before: z.iso.datetime().optional() }), req.query);
    const id = await resolveRef(ctx.db, userId, 'projects', refFrom(ref));
    const rows = await ctx.db.query<{ at: string; actor: string; action: string; entity: string; entity_id: number; before: object | null; after: object | null; undone_at: string | null; batch_id: string; title: string | null }>(
      `SELECT a.at, a.actor, a.action, a.entity, a.entity_id, a.before, a.after, a.undone_at, a.batch_id, t.title
         FROM activity_log a LEFT JOIN tasks t ON a.entity = 'task' AND t.id = a.entity_id AND t.user_id = $1
        WHERE a.user_id = $1 AND ($3::timestamptz IS NULL OR a.at < $3)
          -- each part from the index on (entity, entity_id), rather than reading the whole history backwards
          AND a.id IN (SELECT l.id FROM activity_log l WHERE l.entity = 'project' AND l.entity_id = $2
             UNION ALL SELECT l.id FROM project_sections x JOIN activity_log l ON l.entity = 'section' AND l.entity_id = x.id WHERE x.project_id = $2
             UNION ALL SELECT l.id FROM tasks x JOIN activity_log l ON l.entity = 'task' AND l.entity_id = x.id WHERE x.user_id = $1 AND x.project_id = $2
             UNION ALL SELECT l.id FROM notes x JOIN activity_log l ON l.entity = 'note' AND l.entity_id = x.id WHERE x.user_id = $1 AND x.project_id = $2)
        ORDER BY a.at DESC, a.id DESC LIMIT 100`, [userId, id, q.before ?? null]);
    return { history: rows.map((r) => ({ at: r.at, actor: r.actor, action: r.action, entity: r.entity, entityId: Number(r.entity_id), title: r.title, before: r.before, after: r.after, undone: !!r.undone_at, batchId: r.batch_id })) };
  });

  // Everything finished with someone (the device keeps only recent finished tasks): for a person's page.
  app.get('/api/people/:ref/done', async (req) => {
    const { userId } = requireScope(req, 'read');
    const { ref } = parse(z.object({ ref: z.string().max(40) }), req.params);
    const id = await resolveRef(ctx.db, userId, 'people', refFrom(ref));
    const ids = await ctx.db.query<{ id: number }>(
      `SELECT t.id FROM tasks t WHERE t.user_id = $1 AND t.deleted_at IS NULL AND t.completed_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM task_people p WHERE p.task_id = t.id AND p.person_id = $2)
        ORDER BY t.completed_at DESC LIMIT 200`, [userId, id]);
    const tasks = ids.length ? await loadTasks(ctx.db, userId, 'id = ANY($2::bigint[])', [ids.map((r) => Number(r.id))]) : [];
    return { tasks: tasks.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '')) };
  });

  // Kept and cancelled commitments, all of them (the device keeps two weeks): newest first, a page at a time,
  // by words in the title, by person, by which side owes, and kept or cancelled.
  app.get('/api/commitments/history', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({
      q: z.string().trim().max(200).optional(), person: z.string().max(40).optional(),
      side: z.enum(['mine', 'theirs']).optional(), state: z.enum(['fulfilled', 'cancelled']).optional(),
      before: z.string().regex(/^[^~]{10,40}~\d{1,18}$/, 'That page link is out of date.').optional(),
    }), req.query);
    const [beforeAt, beforeId] = q.before ? q.before.split('~') : [null, null];
    if (beforeAt && Number.isNaN(Date.parse(beforeAt))) throw badRequest('That page link is out of date.');
    const personId = q.person ? await resolveRef(ctx.db, userId, 'people', refFrom(q.person)) : null;
    const self = await ctx.db.one<{ id: number }>(`SELECT id FROM people WHERE user_id = $1 AND is_self`, [userId]);
    // which roles make a commitment, by side: what you owe (promised, asked of you) and what you're owed (handed off, owed to you)
    const roles = q.side === 'mine' ? ['promised_to', 'requester'] : q.side === 'theirs' ? ['responsible', 'waiting_on'] : ['promised_to', 'requester', 'responsible', 'waiting_on'];
    const statuses = q.state === 'fulfilled' ? ['done'] : q.state === 'cancelled' ? ['canceled', 'skipped'] : ['done', 'canceled', 'skipped'];
    const words = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const ids = await fuzzy(ctx.db, (t) => t.query<{ id: number }>(
      `SELECT t.id FROM tasks t
        WHERE t.user_id = $1 AND t.deleted_at IS NULL AND t.kind <> 'occurrence' AND t.completed_at IS NOT NULL AND t.status = ANY($2::text[])
          AND EXISTS (SELECT 1 FROM task_people p WHERE p.task_id = t.id AND p.role = ANY($3::text[]) AND p.person_id IS DISTINCT FROM $4
                       AND ($5::bigint IS NULL OR p.person_id = $5))
          AND ($6::text IS NULL OR t.title ILIKE $6 OR $7 <% t.title)
          AND ($8::timestamptz IS NULL OR (t.completed_at, t.id) < ($8::timestamptz, $9::bigint))
        ORDER BY t.completed_at DESC, t.id DESC LIMIT ${ARCHIVE_PAGE + 1}`,
      [userId, statuses, roles, self?.id ?? null, personId, words, q.q ?? '', beforeAt, beforeId]));
    const page = ids.slice(0, ARCHIVE_PAGE).map((r) => Number(r.id));
    const tasks = page.length ? await loadTasks(ctx.db, userId, 'id = ANY($2::bigint[])', [page]) : [];
    const order = new Map(page.map((id, i) => [id, i]));
    tasks.sort((a, b) => order.get(Number(a.id))! - order.get(Number(b.id))!);
    const last = tasks[tasks.length - 1];
    return { tasks, next: ids.length > ARCHIVE_PAGE && last ? `${last.completedAt}~${String(last.id)}` : null };
  });

  app.get('/api/tasks/:ref/history', async (req) => {
    const { userId } = requireScope(req, 'read');
    const { ref } = parse(z.object({ ref: z.string().max(40) }), req.params);
    const id = await resolveRef(ctx.db, userId, 'tasks', refFrom(ref));
    const rows = await ctx.db.query<{ at: string; actor: string; action: string; entity: string; before: object | null; after: object | null; undone_at: string | null; batch_id: string }>(
      `SELECT at, actor, action, entity, before, after, undone_at, batch_id FROM activity_log
        WHERE user_id = $1 AND ((entity = 'task' AND entity_id = $2) OR (entity = 'checklist_item' AND entity_id IN (SELECT id FROM checklist_items WHERE task_id = $2)))
        ORDER BY at DESC, id DESC LIMIT 100`, [userId, id]);
    return { history: rows.map((r) => ({ at: r.at, actor: r.actor, action: r.action, entity: r.entity, before: r.before, after: r.after, undone: !!r.undone_at, batchId: r.batch_id })) };
  });

  // A routine's occurrences over a stretch of days (history beyond what devices keep, which is two weeks).
  app.get('/api/routines/:ref/history', async (req) => {
    const { userId } = requireScope(req, 'read');
    const { ref } = parse(z.object({ ref: z.string().max(40) }), req.params);
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(400).default(90) }), req.query);
    const id = await resolveRoutineRef(ctx.db, userId, 'routines', refFrom(ref));
    const occurrences = await loadTasks(ctx.db, userId,
      `routine_id = $2 AND deleted_at IS NULL AND window_start > $3::timestamptz - make_interval(days => $4) AND window_start <= $3::timestamptz + interval '1 day'`,
      [id, ctx.now().toISOString(), q.days]);
    return { occurrences };
  });

  app.get('/api/archive', async (req) => {
    const { userId } = requireScope(req, 'read');
    const q = parse(z.object({ view: z.enum(['done', 'trash']).default('done'), before: z.string().regex(/^[^~]{10,40}~\d{1,18}$/, 'That page link is out of date.').optional() }), req.query);
    // newest first, a page at a time; the cursor is (time, id), because things
    // finished together share a time. The ids come first, so only one page is
    // loaded with its children.
    const col = q.view === 'done' ? 'completed_at' : 'deleted_at';
    const [beforeAt, beforeId] = q.before ? q.before.split('~') : [null, null];
    if (beforeAt && Number.isNaN(Date.parse(beforeAt))) throw badRequest('That page link is out of date.');
    const ids = await ctx.db.query<{ id: number }>(
      `SELECT id FROM tasks WHERE user_id = $1 AND kind <> 'occurrence' AND ${q.view === 'done' ? 'deleted_at IS NULL AND completed_at IS NOT NULL' : 'deleted_at IS NOT NULL'}
          AND ($2::timestamptz IS NULL OR (${col}, id) < ($2::timestamptz, $3::bigint))
        ORDER BY ${col} DESC, id DESC LIMIT ${ARCHIVE_PAGE + 1}`, [userId, beforeAt, beforeId]);
    const page = ids.slice(0, ARCHIVE_PAGE).map((r) => r.id);
    const tasks = page.length ? await loadTasks(ctx.db, userId, 'id = ANY($2::bigint[])', [page]) : [];
    const order = new Map(page.map((id, i) => [id, i]));
    tasks.sort((a, b) => order.get(Number(a.id))! - order.get(Number(b.id))!);
    const last = tasks[tasks.length - 1];
    return { tasks, next: ids.length > ARCHIVE_PAGE && last ? `${q.view === 'done' ? last.completedAt : last.deletedAt}~${String(last.id)}` : null };
  });

  // Capture from outside the app: { text } parsed exactly as quick add does.
  app.post('/api/capture', async (req) => {
    const { userId } = requireScope(req, 'capture');
    const body = parse(z.object({ text: z.string().trim().min(1, 'Send the task as text.').max(2000), notes: z.string().max(20000).optional() }), req.body);
    const seed = String(req.headers[IDEMPOTENCY_HEADER] ?? '') || randomUUID();
    // ids come from what each op is for, not its position: on a retry, a person
    // the first try created already exists, so fewer ops are sent, and the task's
    // op must still have the same id to be recognised as a replay
    // (and from whose they are: another account sending the same key makes different ops)
    const idFor = (what: string) => uuidFrom(`${userId}:${seed}:${what}`);
    const user = await ctx.db.one<{ tz: string; roll: string; week: number }>(`SELECT current_tz AS tz, to_char(day_rollover, 'HH24:MI') AS roll, week_start AS week FROM users WHERE id = $1`, [userId]);
    const [projects, areas, people] = await Promise.all([loadProjects(ctx.db, userId, 'deleted_at IS NULL'), loadAreas(ctx.db, userId, 'deleted_at IS NULL'), loadPeople(ctx.db, userId, 'deleted_at IS NULL')]);
    const now = ctx.now();
    const parsed = parseCapture(body.text.split('\n')[0]!, {
      today: logicalDate(now, user!.tz, user!.roll), now: civilOf(now, user!.tz).time, weekStart: user!.week,
      projects: projects.map((p) => ({ id: p.id, name: p.name })), areas: areas.map((a) => ({ id: a.id, name: a.name })), people: people.map((p) => ({ id: p.id, name: p.name })),
    });
    const ops: Op[] = [];
    const project = parsed.project ? parsed.project.id ?? (() => { const key = idFor(`project:${parsed.project!.name}`); ops.push({ id: idFor(`op:project:${parsed.project!.name}`), type: 'project.create', key, fields: { name: parsed.project!.name } }); return `k:${key}` as const; })() : null;
    const area = parsed.area ? parsed.area.id ?? (() => { const key = idFor(`area:${parsed.area!.name}`); ops.push({ id: idFor(`op:area:${parsed.area!.name}`), type: 'area.create', key, fields: { name: parsed.area!.name } }); return `k:${key}` as const; })() : null;
    const roles: TaskPerson[] = parsed.people.map((p) => {
      if (p.id != null) return { personId: p.id, role: p.role };
      const key = idFor(`person:${p.name.toLowerCase()}`);
      ops.push({ id: idFor(`op:person:${p.name.toLowerCase()}`), type: 'person.create', key, fields: { name: p.name } });
      return { personId: `k:${key}` as const, role: p.role };
    });
    const key = idFor('task');
    const extra = body.text.split('\n').slice(1).join('\n').trim();
    const description = [extra, body.notes ?? ''].filter(Boolean).join('\n\n');
    ops.push({ id: idFor('op:task'), type: 'task.create', key, fields: fieldsFromCapture(parsed, { project, area, people: roles }, description ? { description } : {}) });
    const results = await runOps(ctx.db, userId, ops, { now: ctx.now, actor: req.auth?.kind === 'token' ? 'api' : 'me' });
    const failed = results.find((r) => !r.ok);
    if (failed) throw badRequest(failed.error?.message ?? 'That couldn’t be added.');
    const task = results[results.length - 1]!.tasks![0]!;
    return { task, understood: parsed.tokens.map((t) => ({ kind: t.kind, text: t.text })) };
  });
}


