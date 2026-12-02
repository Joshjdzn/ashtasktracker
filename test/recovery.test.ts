// Phase 8 #5: backup and disaster recovery, end to end. The server and its
// database are lost: a fresh database, the off-site snapshot and files, and the
// backup key bring back everything, attachments byte for byte. A damaged,
// truncated or wrongly keyed file changes nothing; a restore that fails partway
// leaves everything as it was; a backup that fails leaves no half-made backup;
// a backup taken while you're working is consistent; an older backup restores
// into a newer schema; a device offline during a restore reloads, and its
// changes to things the restore took away are refused, not half-applied;
// missing attachment files are reported, never fatal. (Calendars after a
// restore: test/google.test.ts; off-site retention and safe deletion:
// test/offsite-cleanup.test.ts.)

import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOps } from '../server/ops/run';
import { createSnapshot, exportTables, type BackupData } from '../server/backup/snapshot';
import { readBackupFile, restoreBackup } from '../server/backup/restore';
import { decryptBackup, encryptBackup } from '../server/backup/crypto';
import { copyBlobsOffsite, fetchMissingBlobs, readBlob } from '../server/backup/blobs';
import { copyNewestOffsite, getObject } from '../server/backup/offsite';
import { ensureOwner } from '../server/owner';
import type { Config } from '../server/config';
import { FakeBucket } from './fake-bucket';
import { OWNER, call, freshDb, signInFully, testApp, testConfig } from './helpers';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7 the lease '), Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 256))]);
const offsite = (config: Config): Config => ({
  ...config, offsite: { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'b', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'ash', retentionDays: 90, cleanup: 'on' },
});
const ownerId = async (db: { one: <T>(q: string, p?: unknown[]) => Promise<T | undefined> }) => (await db.one<{ id: number }>(`SELECT id FROM users WHERE lower(email) = $1`, [OWNER.email]))!.id;
const fileOf = async (db: { one: <T>(q: string) => Promise<T | undefined> }) => Buffer.from((await db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data);
/** A table's rows without the account's id, which differs on a new database. */
const strip = (rows: Record<string, unknown>[] = []) => rows.map(({ user_id: _u, ...r }) => r);

let t: Awaited<ReturnType<typeof testApp>>;
let cookie: string;
let me: number;
beforeAll(async () => {
  t = await testApp();
  ({ cookie } = await signInFully(t));
  me = await ownerId(t.db);
  const k = randomUUID();
  await runOps(t.db, me, [
    { id: randomUUID(), type: 'project.create', key: k, fields: { name: 'Move house' } },
    { id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Sign the lease', projectId: `k:${k}`, deadlineDate: '2026-12-15' } },
    { id: randomUUID(), type: 'person.create', key: randomUUID(), fields: { name: 'Priya Navarro' } },
  ], { now: t.clock.now });
  const lease = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE title = 'Sign the lease'`))!.id;
  const up = await t.app.inject({ method: 'POST', url: `/api/attachments?task=${lease}&name=lease.pdf&key=${randomUUID()}`, payload: PDF,
    headers: { 'content-type': 'application/octet-stream', 'x-file-type': 'application/pdf', 'x-ash-tasks': '1', cookie: `ash_tasks_session=${cookie}` } });
  expect(up.statusCode).toBe(200);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('disaster recovery', () => {
  it('the server and database are gone: a fresh database, the off-site copy and the key bring everything back, attachments byte for byte', async () => {
    const bucket = new FakeBucket();
    const cfg = offsite(t.config);
    await createSnapshot(t.db, cfg, 'manual', { force: true });
    const original = await exportTables(t.db);
    expect((await copyNewestOffsite(t.db, cfg.offsite, t.clock.now(), bucket.fetch))).toMatchObject({ configured: true });
    expect(await copyBlobsOffsite(t.db, cfg, t.clock.now(), bucket.fetch)).toBe(1);
    // nothing readable in the bucket: the snapshot and the file are both ciphertext
    for (const o of bucket.objects.values()) expect(o.body.includes(Buffer.from('Sign the lease'))).toBe(false);
    expect([...bucket.objects.values()].some((o) => o.body.includes(PDF.subarray(0, 200)))).toBe(false);

    // a new server: an empty database, the account from OWNER_EMAIL (another row took id 1 first)
    const fresh = await freshDb();
    await fresh.query(`INSERT INTO users (email, password_hash) VALUES ('first@example.com', 'x'), ($1, 'x')`, [OWNER.email]);
    const key = bucket.snapshots()[0]!;
    const file = (await getObject(cfg.offsite!, key, t.clock.now(), bucket.fetch))!;
    const r = await restoreBackup(fresh, cfg, file, null);
    expect(r.accounts).toBe(1);
    // the attachment's file comes back from the bucket, checked against its hash
    expect(await fetchMissingBlobs(fresh, cfg, t.clock.now(), bucket.fetch)).toEqual({ fetched: 1, missing: 0 });
    const freshMe = await ownerId(fresh);
    expect(freshMe).not.toBe(me);
    const sha = (await fresh.one<{ sha256: string }>(`SELECT sha256 FROM attachments`))!.sha256;
    expect((await readBlob(fresh, freshMe, sha))!.equals(PDF)).toBe(true);
    // every table deep-equal to what was backed up (the account's id apart)
    const back = await exportTables(fresh);
    for (const [name, rows] of Object.entries(original)) {
      if (name === 'users') continue;
      const restoredRows = name === 'activity_log' ? back[name]!.filter((e) => !(e.entity === 'backup' && e.action === 'restored')) : back[name];
      expect(strip(restoredRows), name).toEqual(strip(rows));
    }
    await fresh.close();
  });

  it('a damaged, truncated, empty or wrongly keyed file changes nothing (not even a safety copy)', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const good = await fileOf(t.db);
    const backups = (await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM backups`))!.n;
    const tasks = await t.db.query(`SELECT id, title FROM tasks ORDER BY id`);
    const flipped = Buffer.from(good); flipped[Math.floor(flipped.length / 2)]! ^= 1;
    const other = testConfig({ BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64') });
    for (const [file, cfg] of [[good.subarray(0, good.length - 40), t.config], [good.subarray(0, 30), t.config], [flipped, t.config], [Buffer.alloc(0), t.config], [Buffer.from('not a backup at all'), t.config], [good, other]] as const) {
      await expect(restoreBackup(t.db, cfg, file, me)).rejects.toThrow();
    }
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM backups`))!.n).toBe(backups);
    expect(await t.db.query(`SELECT id, title FROM tasks ORDER BY id`)).toEqual(tasks);
  });

  it('a restore that fails partway leaves everything as it was (and devices don’t reload)', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const data = JSON.parse(gunzipSync(decryptBackup(await fileOf(t.db), t.config.backupKey, t.config.backupKeyId)).toString()) as BackupData;
    // a row the database refuses, well after many tables were already replaced
    data.tables.events = [...(data.tables.events ?? []), { id: 999999, user_id: me, calendar_id: 424242, title: 'orphan', all_day: false, status: 'confirmed' }];
    const broken = encryptBackup(gzipSync(Buffer.from(JSON.stringify(data))), t.config.backupKey, t.config.backupKeyId);
    const before = await exportTables(t.db);
    const epoch = await t.db.one(`SELECT sync_epoch FROM users WHERE id = $1`, [me]);
    await expect(restoreBackup(t.db, t.config, broken, me)).rejects.toThrow();
    const after = await exportTables(t.db);
    expect({ ...after, activity_log: undefined }).toEqual({ ...before, activity_log: undefined });
    expect(await t.db.one(`SELECT sync_epoch FROM users WHERE id = $1`, [me])).toEqual(epoch);
    // the safety copy taken first is there, should you want it
    expect(await t.db.one(`SELECT reason FROM backups ORDER BY id DESC LIMIT 1`)).toEqual({ reason: 'before_restore' });
  });

  it('a backup that fails partway leaves no half-made backup, and nothing stuck', async () => {
    const backups = (await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM backups`))!.n;
    const broken = { ...t.config, backupKey: Buffer.alloc(5) } as Config;
    await runOps(t.db, me, [{ id: randomUUID(), type: 'task.create', key: randomUUID(), fields: { title: 'Something new' } }], { now: t.clock.now });
    await expect(createSnapshot(t.db, broken, 'manual', { force: true })).rejects.toThrow();
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM backups`))!.n).toBe(backups);
    // the "backup in progress" marker the off-site cleanup waits on is closed
    expect(await t.db.one(`SELECT count(*)::int AS n FROM backup_ops WHERE finished_at IS NULL`)).toEqual({ n: 0 });
    // the next one works
    expect((await createSnapshot(t.db, t.config, 'manual', { force: true })).skipped).toBe(false);
  });

  it('a backup taken while you’re working is consistent: every row it names is in it, and it restores', async () => {
    let running = true;
    const work = (async () => {
      let i = 0;
      while (running && i < 60) {
        const k = randomUUID();
        await runOps(t.db, me, [
          { id: randomUUID(), type: 'task.create', key: k, fields: { title: `Busy ${i}` } },
          { id: randomUUID(), type: 'checklist.add', taskRef: `k:${k}`, key: randomUUID(), text: `Step ${i}`, rank: 'a' },
        ], { now: t.clock.now });
        i++;
      }
    })();
    const snaps = [];
    for (let n = 0; n < 4; n++) snaps.push(await createSnapshot(t.db, t.config, 'manual', { force: true }));
    running = false;
    await work;
    for (const s of snaps) {
      const row = await t.db.one<{ data: Buffer }>(`SELECT data FROM backups WHERE id = $1`, [s.id]);
      const data = readBackupFile(Buffer.from(row!.data), t.config);
      const taskIds = new Set(data.tables.tasks!.map((x) => Number(x.id)));
      expect(data.tables.checklist_items!.filter((c) => !taskIds.has(Number(c.task_id)))).toEqual([]);
      const fresh = await freshDb();
      await ensureOwner(fresh, t.config);
      expect((await restoreBackup(fresh, t.config, Buffer.from(row!.data), null)).accounts).toBe(1);
      await fresh.close();
    }
  });

  it('an older backup restores into a newer schema (what it didn’t have starts empty or at its default)', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const data = JSON.parse(gunzipSync(decryptBackup(await fileOf(t.db), t.config.backupKey, t.config.backupKeyId)).toString()) as BackupData;
    // as a Phase 6 server would have written it: no suggestion decisions, and tasks without a later column
    data.schemaVersion = '12';
    delete data.tables.suggestion_states;
    data.tables.tasks = data.tables.tasks!.map(({ available_time: _a, ...r }) => r);
    const old = encryptBackup(gzipSync(Buffer.from(JSON.stringify(data))), t.config.backupKey, t.config.backupKeyId);
    const r = await restoreBackup(t.db, t.config, old, me);
    expect(r.restored.tasks).toBe(data.tables.tasks.length);
    expect(r.restored.suggestion_states).toBe(0);
    // and a backup from a newer server is refused before anything changes
    data.schemaVersion = '999';
    const newer = encryptBackup(gzipSync(Buffer.from(JSON.stringify(data))), t.config.backupKey, t.config.backupKeyId);
    await expect(restoreBackup(t.db, t.config, newer, me)).rejects.toThrow(/newer version/);
  });
});

describe('devices after a restore', () => {
  it('a device that was offline reloads everything; its changes to what the restore took away are refused, the rest apply', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const snap = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups`))!.id;
    const kept = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE title = 'Sign the lease'`))!.id;
    // made after the backup: the restore takes it away
    const later = randomUUID();
    await runOps(t.db, me, [{ id: randomUUID(), type: 'task.create', key: later, fields: { title: 'Made after the backup' } }], { now: t.clock.now });
    const sync1 = await call(t.app, { url: '/api/sync', cookie });
    const epoch = String(sync1.json.epoch);
    expect((await call(t.app, { url: `/api/backups/${snap}/restore`, body: {}, cookie })).status).toBe(200);
    // the device asks for what changed since: told to reload everything
    const sync2 = await call(t.app, { url: `/api/sync?since=${encodeURIComponent(String(sync1.json.cursor))}&epoch=${epoch}`, cookie });
    expect(sync2.json.full).toBe(true);
    expect((sync2.json.tasks as { title: string }[]).map((x) => x.title)).not.toContain('Made after the backup');
    // its queued changes: one to the vanished task is refused for good (not retried, nothing half-applied); one to a kept task applies
    const r = await call(t.app, { url: '/api/ops', body: { ops: [
      { id: randomUUID(), type: 'task.update', ref: `k:${later}`, changes: { title: 'Edited offline' }, base: {} },
      { id: randomUUID(), type: 'task.update', ref: kept, changes: { priority: 'high' }, base: {} },
    ] }, cookie });
    const results = r.json.results as { ok: boolean; error?: { retry: boolean } }[];
    expect(results[0]).toMatchObject({ ok: false, error: { retry: false } });
    expect(results[1]).toMatchObject({ ok: true });
  });

  it('missing attachment files are reported, never fatal: the rest restores, the file says it’s coming back', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = await fileOf(t.db);
    const fresh = await freshDb();
    await ensureOwner(fresh, t.config);
    expect((await restoreBackup(fresh, t.config, file, null)).accounts).toBe(1);
    // no off-site storage set up: the files can't be fetched, and that's said, not hidden
    expect(await fetchMissingBlobs(fresh, t.config, t.clock.now())).toEqual({ fetched: 0, missing: 1 });
    await fresh.close();
  });
});
