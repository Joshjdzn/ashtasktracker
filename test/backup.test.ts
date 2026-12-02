// Phase 0 acceptance 9: encrypted snapshots, restore round trips (including
// into a brand-new database), refusal of tampered files and wrong keys, a
// safety snapshot before every restore, and the retention ladder.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { SCHEMA_VERSION } from '../server/db/migrate';
import { createSnapshot, exportTables, BACKUP_TABLES, NOT_BACKED_UP } from '../server/backup/snapshot';
import { readBackupFile, restoreBackup } from '../server/backup/restore';
import { decryptBackup } from '../server/backup/crypto';
import { snapshotsToKeep } from '../server/backup/retention';
import { Clock, OWNER, call, freshDb, nextCode, signInFully, testApp, testConfig } from './helpers';

let t: Awaited<ReturnType<typeof testApp>>;
let full: Awaited<ReturnType<typeof signInFully>>;
beforeAll(async () => {
  t = await testApp();
  full = await signInFully(t);
  await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'Ash', currentTz: 'Europe/London' }, cookie: full.cookie });
  await t.db.query(`INSERT INTO user_settings (user_id, key, value) VALUES (1, 'nav', '{"order":["today","inbox"]}'), (1, 'secret-thing', '"sealed"')`);
  await t.db.query(`UPDATE user_settings SET secret = true WHERE key = 'secret-thing'`);
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const latestFile = async () => (await t.db.one<{ data: Buffer }>(`SELECT data FROM backups ORDER BY id DESC LIMIT 1`))!.data;

describe('snapshots', () => {
  it('are encrypted at rest, with no readable personal data', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = Buffer.from(await latestFile());
    expect(file.subarray(0, 4).toString()).toBe('ATB1');
    expect(file.includes(Buffer.from(OWNER.email))).toBe(false);
    const data = JSON.parse(gunzipSync(decryptBackup(file, t.config.backupKey, t.config.backupKeyId)).toString());
    expect(data.tables.users[0]).toMatchObject({ email: OWNER.email, display_name: 'Ash' });
    // security material is never in a backup
    expect(JSON.stringify(data)).not.toMatch(/password_hash|totp_secret|recovery_codes|token_hash|sealed/);
  });

  it('are written a table at a time, byte for byte the JSON of every table, with the same hash as ever', async () => {
    const at = new Date('2026-12-01T15:00:00Z');
    const r = await createSnapshot(t.db, t.config, 'manual', { force: true, now: at });
    const row = (await t.db.one<{ data: Buffer; sha256: Buffer; table_counts: Record<string, number> }>(`SELECT data, sha256, table_counts FROM backups WHERE id = $1`, [r.id]))!;
    const tables = await exportTables(t.db);
    const plain = gunzipSync(decryptBackup(Buffer.from(row.data), t.config.backupKey, t.config.backupKeyId)).toString();
    expect(plain).toBe(JSON.stringify({ format: 'ash-tasks-backup', version: 1, schemaVersion: SCHEMA_VERSION, createdAt: at.toISOString(), tables }));
    expect(Buffer.from(row.sha256).toString('hex')).toBe(createHash('sha256').update(JSON.stringify({ schemaVersion: SCHEMA_VERSION, tables })).digest('hex'));
    expect(row.table_counts).toEqual(Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])));
  });

  it('are skipped when nothing changed (unless forced)', async () => {
    const a = await createSnapshot(t.db, t.config, 'scheduled');
    const b = await createSnapshot(t.db, t.config, 'scheduled');
    expect(b.skipped).toBe(true);
    expect(b.id).toBe(a.id);
  });

  it('can send queries together inside a transaction: they run in turn on its connection, in order', async () => {
    const warnings: string[] = [];
    const listen = (w: Error) => warnings.push(w.message);
    process.on('warning', listen);
    try {
      const got = await t.db.tx((x) => Promise.all(Array.from({ length: 20 }, (_, i) => x.one<{ n: number }>(`SELECT $1::int AS n, pg_sleep(0.001)::text AS s`, [i]))));
      expect(got.map((g) => g!.n)).toEqual(Array.from({ length: 20 }, (_, i) => i));
      // a failing one fails the transaction, and the connection is fine afterwards
      await expect(t.db.tx((x) => Promise.all([x.query(`SELECT 1`), x.query(`SELECT * FROM no_such_table`), x.query(`SELECT 2`)]))).rejects.toThrow();
      expect((await t.db.one<{ n: number }>(`SELECT 3::int AS n`))!.n).toBe(3);
      await new Promise((ok) => setTimeout(ok, 10));
      expect(warnings.filter((m) => /already executing a query/.test(m))).toEqual([]);
    } finally {
      process.off('warning', listen);
    }
  });

  it('cover every table: backed up, or deliberately left out', async () => {
    const tables = (await t.db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`)).map((r) => r.table_name);
    const known = new Set([...BACKUP_TABLES.map((s) => s.name), ...NOT_BACKED_UP]);
    expect(tables.filter((n) => !known.has(n))).toEqual([]);
  });
});

describe('restore', () => {
  it('puts everything back exactly, after snapshotting the present first', async () => {
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const snapId = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups`))!.id;
    const original = await exportTables(t.db);

    // change things, then restore
    await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'Someone else', weekStart: 0 }, cookie: full.cookie });
    await t.db.query(`DELETE FROM user_settings WHERE key = 'nav'`);
    const before = (await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM backups`))!.n;

    const r = await call(t.app, { url: `/api/backups/${snapId}/restore`, body: {}, cookie: full.cookie });
    expect(r.status).toBe(200);
    expect(r.json.accounts).toBe(1);
    // identical to the moment of the snapshot, plus one history entry recording the restore itself
    const now = await exportTables(t.db);
    const restoreEntries = now.activity_log!.filter((e) => e.entity === 'backup' && e.action === 'restored');
    expect(restoreEntries).toHaveLength(1);
    expect({ ...now, activity_log: now.activity_log!.filter((e) => !restoreEntries.includes(e)) }).toEqual(original);
    // the secret setting was left alone, not wiped
    expect(await t.db.one(`SELECT key FROM user_settings WHERE key = 'secret-thing'`)).toBeTruthy();
    const safety = await t.db.one<{ reason: string }>(`SELECT reason FROM backups WHERE id = $1`, [r.json.safetySnapshotId]);
    expect(safety?.reason).toBe('before_restore');
    expect((await t.db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM backups`))!.n).toBeGreaterThan(before);
  });

  it('works on a brand-new database whose account has a different id (disaster recovery)', async () => {
    await call(t.app, { method: 'PATCH', url: '/api/me/profile', body: { displayName: 'Ash', currentTz: 'Europe/London' }, cookie: full.cookie });
    await createSnapshot(t.db, t.config, 'manual', { force: true });
    const file = Buffer.from(await latestFile());
    const fresh = await freshDb();
    // a new server: the account is created from OWNER_EMAIL (here in capitals), after another row took id 1
    await fresh.query(`INSERT INTO users (email, password_hash) VALUES ('someone-first@example.com', 'x'), ($1, 'x')`, [OWNER.email.toUpperCase()]);
    const result = await restoreBackup(fresh, testConfig(), file, null);
    expect(result.accounts).toBe(1);
    const me = await fresh.one<{ id: number; display_name: string; current_tz: string }>(`SELECT id, display_name, current_tz FROM users WHERE lower(email) = $1`, [OWNER.email]);
    expect(me).toMatchObject({ display_name: 'Ash', current_tz: 'Europe/London' });
    expect(me!.id).not.toBe(1);
    const nav = await fresh.one<{ user_id: number }>(`SELECT user_id FROM user_settings WHERE key = 'nav'`);
    expect(nav?.user_id).toBe(me!.id); // re-pointed to the new account
    await fresh.close();
  });

  it('refuses a tampered file and a file made with another key', async () => {
    const file = Buffer.from(await latestFile());
    file[file.length - 5]! ^= 0xff;
    expect(() => readBackupFile(file, t.config)).toThrow(/damaged/);
    const other = testConfig({ BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64') });
    const intact = Buffer.from(await latestFile());
    expect(() => readBackupFile(intact, other)).toThrow(/different key/);
  });

  it('restores an uploaded file, and needs a recent code to download or restore', async () => {
    const id = (await t.db.one<{ id: number }>(`SELECT max(id) AS id FROM backups`))!.id;
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes'`);
    expect((await call(t.app, { url: `/api/backups/${id}/download`, cookie: full.cookie })).json).toMatchObject({ error: { code: 'reauth' } });
    await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, full.secret) }, cookie: full.cookie });
    const dl = await call(t.app, { url: `/api/backups/${id}/download`, cookie: full.cookie });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/attachment; filename="ash-tasks-\d{8}T\d{6}Z\.atb"/);
    const up = await t.app.inject({
      method: 'POST', url: '/api/backups/restore-upload', payload: dl.raw.rawPayload,
      headers: { 'content-type': 'application/octet-stream', 'x-ash-tasks': '1', cookie: `ash_tasks_session=${full.cookie}` },
    });
    expect(up.statusCode).toBe(200);
    const junk = await t.app.inject({
      method: 'POST', url: '/api/backups/restore-upload', payload: Buffer.from('not a backup'),
      headers: { 'content-type': 'application/octet-stream', 'x-ash-tasks': '1', cookie: `ash_tasks_session=${full.cookie}` },
    });
    expect(junk.statusCode).toBe(400);
    expect(junk.json().error.message).toMatch(/isn't an Ash Tasks backup/);
  });

  it('reports the list and off-site status', async () => {
    const r = await call(t.app, { url: '/api/backups', cookie: full.cookie });
    expect(r.json.offsite).toEqual({ configured: false, lastCopyAt: null, lastError: null, stale: false, retentionDays: null, safetyDays: 7, cleanup: null, lastCleanup: null });
    expect((r.json.backups as unknown[]).length).toBeGreaterThan(2);
  });
});

describe('retention', () => {
  const clock = new Clock(Date.parse('2026-12-01T12:00:00Z'));
  const ago = (h: number) => new Date(clock.t - h * 3_600_000).toISOString();
  it('keeps the last 2 days, one a day for 30 days, one a week for 6 months, and pinned ones', () => {
    const list = [
      ...Array.from({ length: 16 }, (_, i) => ({ id: 100 + i, createdAt: ago(i * 3), pinned: false })), // every 3 h for 2 days
      ...Array.from({ length: 28 * 8 }, (_, i) => ({ id: 1000 + i, createdAt: ago(48 + 3 + i * 3), pinned: false })), // every 3 h, days 2–30
      ...Array.from({ length: 300 }, (_, i) => ({ id: 5000 + i, createdAt: ago(24 * 31 + i * 12), pinned: false })), // twice a day, 31–180 days
      { id: 9000, createdAt: ago(24 * 400), pinned: true },
      { id: 9001, createdAt: ago(24 * 400), pinned: false },
    ];
    const keep = snapshotsToKeep(list, clock.now(), 'America/New_York');
    expect(list.slice(0, 16).every((s) => keep.has(s.id))).toBe(true);
    const dailies = list.filter((s) => s.id >= 1000 && s.id < 5000 && keep.has(s.id));
    expect(dailies.length).toBeGreaterThanOrEqual(27);
    expect(dailies.length).toBeLessThanOrEqual(29);
    const weeklies = list.filter((s) => s.id >= 5000 && s.id < 9000 && keep.has(s.id));
    expect(weeklies.length).toBeGreaterThanOrEqual(20);
    expect(weeklies.length).toBeLessThanOrEqual(23);
    expect(keep.has(9000)).toBe(true);
    expect(keep.has(9001)).toBe(false);
  });
});
