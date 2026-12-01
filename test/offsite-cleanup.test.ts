// Off-site retention (plan.md R33), against an in-memory bucket that speaks the
// S3 calls Ash Tasks uses (PUT, GET, DELETE, ListObjectsV2 a page at a time):
// a file is deleted only when nothing kept needs it, after the safety period;
// shared content, the trash and backups here and off-site keep it; a dry run
// deletes nothing; failures are retried and audited; a backup or restore in
// progress, an unreadable snapshot or a failed listing keep everything.

import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../server/config';
import type { Db } from '../server/db/db';
import { copyBlobsOffsite, blobKey, storeBlob } from '../server/backup/blobs';
import { copyNewestOffsite } from '../server/backup/offsite';
import { createSnapshot } from '../server/backup/snapshot';
import { encryptBackup } from '../server/backup/crypto';
import { SAFETY_DAYS, cleanOffsite } from '../server/backup/offsite-cleanup';
import { freshDb, testConfig } from './helpers';

const DAY = 86_400_000;

class FakeBucket {
  objects = new Map<string, { body: Buffer; lastModified: Date }>();
  now = new Date('2026-12-01T15:00:00Z');
  failDeletes = new Map<string, number>();
  failList = false;
  deleted: string[] = [];
  onDelete: ((key: string) => Promise<void>) | null = null;
  fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const [, , ...rest] = u.pathname.split('/');
    const key = rest.map(decodeURIComponent).join('/');
    if (init.method === 'PUT') { this.objects.set(key, { body: Buffer.from(init.body as Uint8Array), lastModified: this.now }); return new Response('', { status: 200 }); }
    if (init.method === 'DELETE') {
      const left = this.failDeletes.get(key) ?? 0;
      if (left > 0) { this.failDeletes.set(key, left - 1); return new Response('<Error>SlowDown</Error>', { status: 503 }); }
      if (this.onDelete) await this.onDelete(key);
      this.objects.delete(key); this.deleted.push(key);
      return new Response(null, { status: 204 });
    }
    if (u.searchParams.get('list-type') === '2') {
      if (this.failList) return new Response('<Error>InternalError</Error>', { status: 500 });
      const prefix = u.searchParams.get('prefix') ?? '';
      const all = [...this.objects.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b));
      const start = Number(Buffer.from(u.searchParams.get('continuation-token') ?? 'MA==', 'base64').toString());
      const page = all.slice(start, start + 2);
      const more = start + 2 < all.length;
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${page.map(([k, o]) =>
        `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`).join('')}${
        more ? `<NextContinuationToken>${Buffer.from(String(start + 2)).toString('base64')}</NextContinuationToken>` : ''}</ListBucketResult>`, { status: 200 });
    }
    const o = this.objects.get(key);
    return o ? new Response(new Uint8Array(o.body), { status: 200 }) : new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  files() { return [...this.objects.keys()].filter((k) => k.includes('/files/')); }
  snapshots() { return [...this.objects.keys()].filter((k) => k.includes('/snapshots/')); }
}

let db: Db;
let config: Config;
let bucket: FakeBucket;
let userId: number;
let taskId: number;
let now: Date;
const offsite = (over: Partial<NonNullable<Config['offsite']>> = {}) => ({
  ...config, offsite: { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'b', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'ash', retentionDays: 90, cleanup: 'on' as const, ...over },
});
const at = (d: Date) => { now = d; bucket.now = d; };
const later = (days: number) => at(new Date(now.getTime() + days * DAY));
const attach = async (content: string, task = taskId) => {
  const sha = await storeBlob(db, userId, Buffer.from(content));
  const row = await db.one<{ id: number }>(`INSERT INTO attachments (user_id, client_key, task_id, filename, mime, size_bytes, sha256) VALUES ($1, $2, $3, $4, 'text/plain', $5, $6) RETURNING id`,
    [userId, randomUUID(), task, `${content}.txt`, content.length, sha]);
  return { sha, id: row!.id, key: blobKey(offsite().offsite, config.backupKey, sha) };
};
/** a snapshot taken now and copied off-site with its files, as the nightly jobs do */
const backUp = async (cfg = offsite()) => {
  await createSnapshot(db, cfg, 'manual', { force: true, now });
  await copyNewestOffsite(db, cfg.offsite, now, bucket.fetch);
  await copyBlobsOffsite(db, cfg, now, bucket.fetch);
};
const clean = (cfg = offsite(), opts: Parameters<typeof cleanOffsite>[3] = {}) => cleanOffsite(db, cfg, now, { fetchImpl: bucket.fetch, pause: async () => {}, ...opts });

beforeEach(async () => {
  db = await freshDb();
  config = testConfig();
  bucket = new FakeBucket();
  at(new Date('2026-12-01T15:00:00Z'));
  userId = (await db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('owner@example.com', 'x') RETURNING id`))!.id;
  taskId = (await db.one<{ id: number }>(`INSERT INTO tasks (user_id, title) VALUES ($1, 'Order panels') RETURNING id`, [userId]))!.id;
});

describe('off-site retention', () => {
  it('keeps every file something kept names (shared content too); deletes one only after the safety period, once no snapshot needs it', async () => {
    const quote = await attach('quote');
    const old = await attach('old invoice');
    const shared = await attach('floor plan');
    const other = (await db.one<{ id: number }>(`INSERT INTO tasks (user_id, title) VALUES ($1, 'Hang the panels') RETURNING id`, [userId]))!.id;
    const shared2 = await attach('floor plan', other);
    expect(shared2.sha).toBe(shared.sha);
    await backUp();
    expect(bucket.files().sort()).toEqual([quote.key, old.key, shared.key].sort());

    // the invoice and one of the two plans are removed and purged; a snapshot still names them
    await db.query(`DELETE FROM attachments WHERE id = ANY($1::bigint[])`, [[old.id, shared.id]]);
    later(10);
    let r = await clean();
    expect(r.outcome).toBe('done');
    expect(r.counts).toMatchObject({ filesListed: 3, filesNeeded: 3, filesDeleted: 0 });

    // the local snapshots are gone (as the ladder would drop them); the off-site one still names the invoice
    await db.query(`DELETE FROM backups`);
    r = await clean();
    expect(r.counts.filesNeeded).toBe(3);

    // three more nightly snapshots, then the first is past 90 days: it goes, and the invoice's clock starts
    for (const d of [20, 30, 40]) { at(new Date(Date.parse('2026-12-01T15:00:00Z') + d * DAY)); await backUp(); await db.query(`DELETE FROM backups`); }
    at(new Date(Date.parse('2026-12-01T15:00:00Z') + 95 * DAY));
    r = await clean();
    expect(r.decisions.filter((d) => d.kind === 'snapshot').map((d) => d.action)).toEqual(['deleted']);
    expect(r.decisions.find((d) => d.key === old.key)).toMatchObject({ action: 'kept', reason: expect.stringMatching(/safety period/) });
    expect(bucket.files()).toContain(old.key);
    // past the safety period: deleted; the shared plan (still on the other task) and the quote never are
    later(SAFETY_DAYS + 1);
    r = await clean();
    expect(r.decisions.filter((d) => d.kind === 'file')).toEqual([{ key: old.key, kind: 'file', action: 'deleted', reason: expect.stringMatching(/nothing kept has needed it since/) }]);
    expect(bucket.files().sort()).toEqual([quote.key, shared.key].sort());
    // and the audit says so, run by run
    const runs = await db.query<{ outcome: string; counts: { filesDeleted: number } }>(`SELECT outcome, counts FROM offsite_cleanup_runs ORDER BY id`);
    expect(runs.map((x) => `${x.outcome}:${x.counts.filesDeleted}`)).toEqual(['done:0', 'done:0', 'done:0', 'done:1']);
  });

  it('the trash keeps a file, and so does a snapshot kept here', async () => {
    const binned = await attach('receipt');
    const kept = await attach('warranty');
    await backUp();
    await db.query(`UPDATE attachments SET deleted_at = now() WHERE id = $1`, [binned.id]);   // in the trash: restorable
    await db.query(`DELETE FROM attachments WHERE id = $1`, [kept.id]);                       // purged, but a local snapshot names it
    for (const k of bucket.snapshots()) bucket.objects.delete(k);                              // (and nothing off-site does)
    later(200);
    await clean();
    later(SAFETY_DAYS + 1);
    const r = await clean();
    expect(r.counts).toMatchObject({ filesNeeded: 2, filesDeleted: 0 });
    expect(bucket.files().sort()).toEqual([binned.key, kept.key].sort());
  });

  it('a dry run decides and records the same, and deletes nothing', async () => {
    const gone = await attach('menu');
    await backUp();
    await db.query(`DELETE FROM attachments WHERE id = $1`, [gone.id]);
    await db.query(`DELETE FROM backups`);
    for (const k of bucket.snapshots()) bucket.objects.delete(k);
    later(30);
    await clean();             // the clock starts
    later(SAFETY_DAYS + 1);
    const dry = await clean(offsite({ cleanup: 'dry-run' }));
    expect(dry.mode).toBe('dry-run');
    expect(dry.decisions).toEqual([{ key: gone.key, kind: 'file', action: 'would_delete', reason: expect.any(String) }]);
    expect(bucket.files()).toEqual([gone.key]);
    expect(await db.one(`SELECT mode, outcome FROM offsite_cleanup_runs ORDER BY id DESC LIMIT 1`)).toEqual({ mode: 'dry-run', outcome: 'done' });
    // switched on, the same file goes
    expect((await clean()).counts.filesDeleted).toBe(1);
    // and off does nothing at all
    expect((await clean(offsite({ cleanup: 'off' }))).outcome).toBe('skipped');
  });

  it('a failed deletion is retried, recorded, and tried again on the next run; a file deleted re-uploads if it’s attached again', async () => {
    const gone = await attach('flyer');
    await backUp();
    await db.query(`DELETE FROM attachments WHERE id = $1`, [gone.id]);
    await db.query(`DELETE FROM backups`);
    for (const k of bucket.snapshots()) bucket.objects.delete(k);
    later(30);
    await clean();
    later(SAFETY_DAYS + 1);
    bucket.failDeletes.set(gone.key, 4);
    const r = await clean(offsite(), { retries: 3 });
    expect(r.outcome).toBe('failed');
    expect(r.decisions[0]).toMatchObject({ action: 'failed', reason: expect.stringMatching(/503.*tried again next run/) });
    expect(await db.one(`SELECT attempts, last_error IS NOT NULL AS err, deleted_at IS NULL AS here FROM offsite_files WHERE key = $1`, [gone.key])).toEqual({ attempts: 1, err: true, here: true });
    later(1);
    expect((await clean(offsite(), { retries: 3 })).counts.filesDeleted).toBe(1);
    expect(bucket.files()).toEqual([]);
    // the same content attached again goes off-site again
    await attach('flyer');
    later(1);
    await copyBlobsOffsite(db, offsite(), now, bucket.fetch);
    expect(bucket.files()).toEqual([gone.key]);
  });

  it('retention you change: longer keeps old snapshots and their files; shorter lets them go (never the newest three)', async () => {
    const gone = await attach('brochure');
    await backUp();
    await db.query(`DELETE FROM attachments WHERE id = $1`, [gone.id]);
    for (let i = 0; i < 3; i++) { later(10); await backUp(); }
    await db.query(`DELETE FROM backups`);
    at(new Date(Date.parse('2026-12-01T15:00:00Z') + 100 * DAY));
    let r = await clean(offsite({ retentionDays: 180 }));
    expect(r.counts).toMatchObject({ snapshotsDeleted: 0, filesNeeded: 1 });
    r = await clean(offsite({ retentionDays: 30 }));
    expect(r.counts.snapshotsDeleted).toBe(1);           // only the oldest: the newest three stay, however old
    expect(bucket.snapshots().length).toBe(3);
    later(SAFETY_DAYS + 1);
    expect((await clean(offsite({ retentionDays: 30 }))).counts.filesDeleted).toBe(1);
  });

  it('a backup, restore or upload in progress (or begun mid-run) stops it; nothing more is deleted', async () => {
    const a = await attach('a'), b = await attach('b');
    await backUp();
    await db.query(`DELETE FROM attachments`);
    await db.query(`DELETE FROM backups`);
    for (const k of bucket.snapshots()) bucket.objects.delete(k);
    later(30); await clean(); later(SAFETY_DAYS + 1);
    const op = await db.one<{ id: number }>(`INSERT INTO backup_ops (kind) VALUES ('restore') RETURNING id`);
    let r = await clean();
    expect(r).toMatchObject({ outcome: 'kept_all', reason: expect.stringMatching(/in progress/) });
    expect(bucket.files().length).toBe(2);
    await db.query(`UPDATE backup_ops SET finished_at = now() WHERE id = $1`, [op!.id]);
    // a snapshot starts while the first file is being deleted: the second is kept
    bucket.onDelete = async () => { bucket.onDelete = null; await db.query(`INSERT INTO backup_ops (kind) VALUES ('snapshot')`); };
    r = await clean();
    expect(r).toMatchObject({ outcome: 'kept_all', reason: expect.stringMatching(/began during cleanup/) });
    expect(bucket.files().length).toBe(1);
    expect([a.key, b.key]).toContain(bucket.files()[0]);
  });

  it('when it can’t be sure, it keeps every file and records why', async () => {
    const gone = await attach('poster');
    await backUp();
    await db.query(`DELETE FROM attachments WHERE id = $1`, [gone.id]);
    await db.query(`DELETE FROM backups`);
    // a snapshot no one here recorded (say, from before a restore) is read back to see what it names: it names the poster
    const [key] = bucket.snapshots();
    await db.query(`DELETE FROM offsite_snapshots`);
    later(30);
    let r = await clean();
    expect(r.counts.filesNeeded).toBe(1);
    expect(await db.one(`SELECT refs_from FROM offsite_snapshots WHERE key = $1`, [key])).toEqual({ refs_from: 'read' });
    // one that can't be read (another key): nothing is deleted
    bucket.objects.set('ash/snapshots/2027/01/ash-tasks-20270101T000000Z-99.atb', { body: encryptBackup(Buffer.from('{}'), Buffer.alloc(32, 9), 'other'), lastModified: now });
    for (const k of bucket.snapshots().filter((k) => k !== 'ash/snapshots/2027/01/ash-tasks-20270101T000000Z-99.atb')) bucket.objects.delete(k);
    await db.query(`DELETE FROM offsite_snapshots`);
    later(SAFETY_DAYS + 30);
    r = await clean();
    expect(r).toMatchObject({ outcome: 'kept_all', reason: expect.stringMatching(/couldn’t be read/) });
    expect(bucket.files()).toEqual([gone.key]);
    // and a bucket that can't be listed
    bucket.failList = true;
    r = await clean();
    expect(r).toMatchObject({ outcome: 'kept_all', reason: expect.stringMatching(/couldn’t be listed/) });
    expect(bucket.files()).toEqual([gone.key]);
  });
});

describe('Settings → Backups', () => {
  it('shows how long off-site copies are kept, the safety period, and the last cleanup', async () => {
    const { testApp, signInFully, call } = await import('./helpers');
    const t = await testApp({ config: { ...testConfig(), offsite: { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'b', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'ash', retentionDays: 120, cleanup: 'dry-run' } } });
    const { cookie } = await signInFully(t);
    await t.db.query(`INSERT INTO offsite_cleanup_runs (mode, retention_days, safety_days, outcome, reason) VALUES ('dry-run', 120, 7, 'kept_all', 'The bucket couldn’t be listed (storage answered 500 to a listing), so nothing was deleted.')`);
    const r = await call(t.app, { url: '/api/backups', cookie });
    expect(r.json.offsite).toMatchObject({ retentionDays: 120, safetyDays: SAFETY_DAYS, cleanup: 'dry-run', lastCleanup: { mode: 'dry-run', outcome: 'kept_all', reason: expect.stringMatching(/couldn’t be listed/) } });
    await t.app.close(); await t.db.close();
  });
});
