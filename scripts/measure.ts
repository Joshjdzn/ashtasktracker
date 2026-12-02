// Server-side timings on a seeded history (scripts/seed-history.ts), for
// docs/performance.md. Every request goes through the real app (routing, the
// session check, validation, the queries, JSON) in this process, without the
// network; the device's own work (Today, Overview, suggestions) is timed by
// running the same shared code over the same records.
//
//   DATABASE_URL=postgres://…/ashtasks_perf_10y npm run measure -- --runs 30
//
// It writes a few tasks (the create and edit timings) and one backup; run it on
// a seeded copy, never a real account.

import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../server/app';
import { loadConfig } from '../server/config';
import { openDb } from '../server/db/db';
import { createSession } from '../server/auth/sessions';
import { createSnapshot } from '../server/backup/snapshot';
import { materializeUser } from '../server/routines/engine';
import { loadWorld } from '../server/intel/world';
import { detect } from '../shared/intel/detect';
import { recommend } from '../shared/intel/focus';
import { briefing } from '../shared/intel/briefing';
import { CSRF_HEADER, SESSION_COOKIE } from '../shared/api';
import { addDays } from '../shared/time/civil';
import { civilOf } from '../shared/time/zone';

const args = process.argv.slice(2);
const RUNS = Number(args[args.indexOf('--runs') + 1] ?? 20) || 20;

interface Row { name: string; p50: number; p95: number; max: number; bytes: number | null; runs: number }
const out: Row[] = [];
const ms = (n: number) => Math.round(n * 10) / 10;
const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!; };

async function time(name: string, fn: () => Promise<number | null>, runs = RUNS, warm = 2) {
  for (let i = 0; i < warm; i++) await fn();
  const t: number[] = [];
  let bytes: number | null = null;
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    bytes = await fn();
    t.push(performance.now() - s);
  }
  const r = { name, p50: ms(quantile(t, 0.5)), p95: ms(quantile(t, 0.95)), max: ms(Math.max(...t)), bytes, runs };
  out.push(r);
  console.error(`${name.padEnd(46)} p50 ${String(r.p50).padStart(7)} ms   p95 ${String(r.p95).padStart(7)} ms${bytes !== null ? `   ${(bytes / 1024).toFixed(0)} KB` : ''}`);
}

async function main() {
  const config = loadConfig({
    ...process.env, NODE_ENV: 'test', STATIC_DIR: '', SESSION_SECRET: process.env.SESSION_SECRET ?? 'm'.repeat(48),
    BACKUP_ENCRYPTION_KEY: process.env.BACKUP_ENCRYPTION_KEY ?? Buffer.alloc(32, 9).toString('base64'),
  });
  const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir, ssl: config.pgSsl });
  const me = (await db.one<{ id: number; tz: string }>(`SELECT id, current_tz AS tz FROM users ORDER BY id LIMIT 1`))!;
  const app = await buildApp({ db, config, ai: null });
  const token = await createSession(db, me.id, { trusted: true, ip: '127.0.0.1', userAgent: 'measure', deviceHash: null }, true);
  const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: '1' };
  const get = async (url: string) => {
    const r = await app.inject({ method: 'GET', url, headers });
    if (r.statusCode !== 200) throw new Error(`${url}: ${r.statusCode} ${r.body.slice(0, 200)}`);
    return r.rawPayload.length;
  };
  const ops = async (list: unknown[]) => {
    const r = await app.inject({ method: 'POST', url: '/api/ops', headers, payload: { ops: list } });
    const body = r.json<{ results: { ok: boolean; error?: unknown }[] }>();
    if (r.statusCode !== 200 || !body.results.every((x) => x.ok)) throw new Error(`ops: ${r.statusCode} ${r.body.slice(0, 300)}`);
    return r.rawPayload.length;
  };

  const counts = Object.fromEntries((await db.query<{ t: string; n: number }>(
    `SELECT 'tasks' AS t, count(*)::int AS n FROM tasks WHERE kind <> 'occurrence' UNION ALL SELECT 'occurrences', count(*)::int FROM tasks WHERE kind = 'occurrence'
     UNION ALL SELECT 'events', count(*)::int FROM events UNION ALL SELECT 'notes', count(*)::int FROM notes UNION ALL SELECT 'activity_log', count(*)::int FROM activity_log`)).map((c) => [c.t, Number(c.n)]));
  const size = db.kind === 'postgres' ? (await db.one<{ s: string }>(`SELECT pg_size_pretty(pg_database_size(current_database())) AS s`))!.s : 'n/a';
  console.error(`dataset: ${JSON.stringify(counts)}  database ${size}  engine ${db.kind}  runs ${RUNS}`);

  // what a device asks for: opening the app, a new device's first load, the background sync
  await time('GET /api/bootstrap', () => get('/api/bootstrap'));
  await time('GET /api/sync (full: a new device)', () => get('/api/sync'));
  const first = (await app.inject({ method: 'GET', url: '/api/sync', headers })).json<{ cursor: string; epoch: string }>();
  await time('GET /api/sync (incremental, nothing new)', () => get(`/api/sync?since=${encodeURIComponent(first.cursor)}&epoch=${first.epoch}`));

  // search: a common word, a two-word phrase, a person, something that isn't there
  for (const q of ['dentist', 'boiler service', 'Priya', 'zebra']) await time(`GET /api/search?q=${q}`, () => get(`/api/search?q=${encodeURIComponent(q)}`));

  // writing: a new task, an edit, finishing it (each its own request, as the device sends them)
  const created: number[] = [];
  await time('POST /api/ops task.create', async () => {
    const key = randomUUID();
    const n = await ops([{ id: randomUUID(), type: 'task.create', key, fields: { title: `Measure ${key.slice(0, 6)}` } }]);
    created.push((await db.one<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND idempotency_key = $2`, [me.id, key]))!.id);
    return n;
  });
  let i = 0;
  await time('POST /api/ops task.update (title)', async () => {
    const id = created[i++ % created.length]!;
    const t = (await db.one<{ title: string }>(`SELECT title FROM tasks WHERE id = $1`, [id]))!;
    return ops([{ id: randomUUID(), type: 'task.update', ref: id, changes: { title: `${t.title}.` }, base: { title: t.title } }]);
  });
  let j = 0;
  await time('POST /api/ops task.update (done)', () => {
    const id = created[j++ % created.length]!;
    return ops([{ id: randomUUID(), type: 'task.update', ref: id, changes: { status: 'done' }, base: {} }]);
  }, Math.min(RUNS, created.length), 0);
  await time('GET /api/sync (incremental, after edits)', () => get(`/api/sync?since=${encodeURIComponent(first.cursor)}&epoch=${first.epoch}`));

  // history and reports
  const busy = (await db.one<{ id: number }>(`SELECT entity_id AS id FROM activity_log WHERE entity = 'task' GROUP BY entity_id ORDER BY count(*) DESC LIMIT 1`))!.id;
  const project = (await db.one<{ id: number }>(`SELECT id FROM projects WHERE user_id = $1 ORDER BY id LIMIT 1`, [me.id]))!.id;
  const person = (await db.one<{ id: number }>(`SELECT person_id AS id FROM task_people GROUP BY person_id ORDER BY count(*) DESC LIMIT 1`))!.id;
  const routine = (await db.one<{ id: number }>(`SELECT id FROM routines WHERE user_id = $1 ORDER BY id LIMIT 1`, [me.id]))!.id;
  await time('GET /api/tasks/:ref/history', () => get(`/api/tasks/${busy}/history`));
  await time('GET /api/projects/:ref/history', () => get(`/api/projects/${project}/history`));
  await time('GET /api/routines/:ref/history', () => get(`/api/routines/${routine}/history`));
  await time('GET /api/people/:ref/done', () => get(`/api/people/${person}/done`));
  await time('GET /api/commitments/history', () => get('/api/commitments/history'));
  await time('GET /api/commitments/history?q=call', () => get('/api/commitments/history?q=call'));
  await time('GET /api/archive (done, first page)', () => get('/api/archive?view=done'));
  await time('GET /api/insights (8 weeks)', () => get('/api/insights?weeks=8'));
  await time('GET /api/insights (52 weeks)', () => get('/api/insights?weeks=52'));

  // the calendar: a week and a month, as navigating loads them
  const today = civilOf(new Date(), me.tz).date;
  await time('GET /api/calendar/events (a week)', () => get(`/api/calendar/events?from=${addDays(today, -3)}&to=${addDays(today, 4)}`));
  await time('GET /api/calendar/events (a month)', () => get(`/api/calendar/events?from=${addDays(today, -400)}&to=${addDays(today, -369)}`));

  // the device's own work, here with the same code: Today's recommendations, suggestions, the briefing
  const { w, states } = await loadWorld(db, me.id, new Date());
  console.error(`world: ${w.tasks.length} tasks kept on a device, ${w.events.length} events, ${w.open.length} open`);
  await time('server: load the device\'s records (loadWorld)', async () => { await loadWorld(db, me.id, new Date()); return null; });
  await time('shared: recommend (Today, Focus)', async () => { recommend(w); return null; });
  await time('shared: detect (suggestions)', async () => { detect(w); return null; });
  await time('shared: briefing', async () => { briefing(w, states); return null; });

  // background work
  await time('job: routines (materialize, nothing new)', async () => { await materializeUser(db, me.id, new Date()); return null; });
  await time('GET /api/export (the whole zip)', () => get('/api/export'), Math.min(RUNS, 5), 1);
  await time('backup: encrypted snapshot', async () => {
    const r = await createSnapshot(db, config, 'manual', { force: true });
    const row = await db.one<{ size: number }>(`SELECT size_bytes AS size FROM backups WHERE id = $1`, [r.id]);
    return row?.size ?? null;
  }, Math.min(RUNS, 5), 1);

  const mem = process.memoryUsage();
  console.error(`memory after: rss ${(mem.rss / 1048576).toFixed(0)} MB, heap used ${(mem.heapUsed / 1048576).toFixed(0)} MB`);
  console.log(JSON.stringify({ counts, size, engine: db.kind, runs: RUNS, results: out, memory: { rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576) } }));
  await app.close();
  await db.close();
}

main().catch((err: unknown) => { console.error(err); process.exit(1); });
