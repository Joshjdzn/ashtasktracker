// Off-site retention (plan.md R33). Ash Tasks keeps its off-site snapshots for
// the retention you set (BACKUP_OFFSITE_RETENTION_DAYS, 90 by default), and
// deletes an attachment file from the bucket only when it can show nothing kept
// needs it:
//
//   · not an attachment here (active, or in the trash, which keeps rows 30 days);
//   · not named by any snapshot kept here, or by any snapshot still in the
//     bucket (what each names is recorded when it's uploaded, or read back from
//     the snapshot itself; never assumed from its age or a bucket rule);
//   · not uploaded here in the last SAFETY_DAYS (a row not committed yet);
//   · and unneeded for SAFETY_DAYS already, checked on each run since.
//
// Nothing is deleted while a snapshot, restore or upload is in progress, and
// the check is made again before each deletion. Whenever it can't be sure (the
// bucket can't be listed, a snapshot can't be read or was made with another
// key), it deletes no file and records why. A dry run decides and records the
// same way and deletes nothing. Every run is audited in offsite_cleanup_runs;
// a deletion that fails is retried, then left for the next run.

import type { Config } from '../config';
import type { Db } from '../db/db';
import { blobKey } from './blobs';
import { deleteObject, getObject, listObjects, type ListedObject } from './offsite';
import { readBackupFile } from './restore';
import { blobRefsOf } from './snapshot';

export const SAFETY_DAYS = 7;
/** the newest few off-site snapshots are never removed, however old (backups may have stopped) */
export const NEWEST_KEPT = 3;
/** an operation marker older than this is taken to have died with its process */
const OP_STALE_HOURS = 6;
const DAY = 86_400_000;

export type CleanupAction = 'deleted' | 'would_delete' | 'kept' | 'failed';
export interface CleanupDecision { key: string; kind: 'snapshot' | 'file'; action: CleanupAction; reason: string }
export interface CleanupReport {
  outcome: 'done' | 'kept_all' | 'failed' | 'skipped';
  mode: 'on' | 'dry-run' | null;
  reason: string | null;
  counts: Record<string, number>;
  decisions: CleanupDecision[];
}

const message = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 300);
const stampOf = (o: ListedObject): Date => {
  const m = /ash-tasks-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(o.key);
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : o.lastModified;
};
const day = (d: Date) => d.toISOString().slice(0, 10);

export async function cleanOffsite(db: Db, config: Config, now: Date, opts: {
  fetchImpl?: typeof fetch; mode?: 'on' | 'dry-run'; retries?: number; pause?: (ms: number) => Promise<void>;
} = {}): Promise<CleanupReport> {
  const cfg = config.offsite;
  const counts = { snapshotsListed: 0, snapshotsDeleted: 0, snapshotsKept: 0, filesListed: 0, filesNeeded: 0, filesDeleted: 0, filesKept: 0, filesFailed: 0 };
  const decisions: CleanupDecision[] = [];
  if (!cfg) return { outcome: 'skipped', mode: null, reason: 'Off-site backups aren’t set up.', counts, decisions };
  const mode = opts.mode ?? (cfg.cleanup === 'off' ? null : cfg.cleanup);
  if (!mode) return { outcome: 'skipped', mode: null, reason: 'Off-site cleanup is off (BACKUP_OFFSITE_CLEANUP=off).', counts, decisions };
  const fetchImpl = opts.fetchImpl ?? fetch;
  const retries = opts.retries ?? 3;
  const pause = opts.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const live = mode === 'on';
  const safetyCut = new Date(now.getTime() - SAFETY_DAYS * DAY);
  const runStart = (await db.one<{ at: string }>(`SELECT now() AS at`))!.at;

  const finish = async (outcome: CleanupReport['outcome'], reason: string | null): Promise<CleanupReport> => {
    await db.query(
      `INSERT INTO offsite_cleanup_runs (started_at, finished_at, mode, retention_days, safety_days, outcome, reason, counts, details)
       VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8)`,
      [runStart, mode, cfg.retentionDays, SAFETY_DAYS, outcome === 'skipped' ? 'kept_all' : outcome, reason, JSON.stringify(counts), JSON.stringify(decisions.slice(0, 500))]);
    return { outcome, mode, reason, counts, decisions };
  };
  // a backup, restore or upload open now, or begun since this run started: nothing more is deleted
  const busy = async () => !!(await db.one(
    `SELECT 1 FROM backup_ops WHERE (finished_at IS NULL AND started_at > now() - make_interval(hours => ${OP_STALE_HOURS})) OR started_at >= $1 LIMIT 1`, [runStart]));
  const withRetries = async (fn: () => Promise<void>) => {
    let last: unknown = null;
    for (let i = 0; i < Math.max(1, retries); i++) {
      try { await fn(); return null; } catch (err) { last = err; if (i < retries - 1) await pause(1000 * 2 ** i); }
    }
    return message(last);
  };

  if (await busy()) return finish('kept_all', 'A backup, restore or upload was in progress, so nothing was deleted.');

  // ── the bucket as it is ──
  let snaps: ListedObject[], files: ListedObject[];
  try {
    snaps = await listObjects(cfg, `${cfg.prefix}/snapshots/`, now, fetchImpl);
    files = await listObjects(cfg, `${cfg.prefix}/files/`, now, fetchImpl);
  } catch (err) {
    return finish('kept_all', `The bucket couldn’t be listed (${message(err)}), so nothing was deleted.`);
  }
  counts.snapshotsListed = snaps.length;
  counts.filesListed = files.length;

  // ── snapshots past retention (never the newest few) ──
  const cutoff = new Date(now.getTime() - cfg.retentionDays * DAY);
  const ordered = [...snaps].sort((a, b) => stampOf(b).getTime() - stampOf(a).getTime());
  const retained: ListedObject[] = [];
  for (const [i, s] of ordered.entries()) {
    if (i < NEWEST_KEPT || stampOf(s) >= cutoff) { retained.push(s); continue; }
    const why = `taken ${day(stampOf(s))}, past the ${cfg.retentionDays}-day retention`;
    if (!live) { decisions.push({ key: s.key, kind: 'snapshot', action: 'would_delete', reason: why }); counts.snapshotsDeleted++; continue; }
    if (await busy()) { retained.push(s); return finish('kept_all', 'A backup, restore or upload began during cleanup, so it stopped.'); }
    const failed = await withRetries(() => deleteObject(cfg, s.key, now, fetchImpl));
    if (failed) {
      retained.push(s);
      decisions.push({ key: s.key, kind: 'snapshot', action: 'failed', reason: `${why}; deleting it failed (${failed}), so it's kept and tried again next run` });
      continue;
    }
    await db.query(`UPDATE offsite_snapshots SET deleted_at = $2 WHERE key = $1`, [s.key, now.toISOString()]);
    decisions.push({ key: s.key, kind: 'snapshot', action: 'deleted', reason: why });
    counts.snapshotsDeleted++;
  }
  counts.snapshotsKept = retained.length;

  // ── what each kept snapshot names: recorded at upload, or read from the snapshot itself ──
  const needed = new Set<string>();
  for (const s of retained) {
    const known = await db.one<{ blob_refs: string[] }>(`SELECT blob_refs FROM offsite_snapshots WHERE key = $1 AND deleted_at IS NULL`, [s.key]);
    if (known) { for (const r of known.blob_refs) needed.add(r); continue; }
    try {
      const local = await db.one<{ data: Buffer | Uint8Array }>(`SELECT data FROM backups WHERE offsite_key = $1`, [s.key]);
      const file = local ? Buffer.from(local.data) : await getObject(cfg, s.key, now, fetchImpl);
      if (!file) throw new Error('it disappeared while being read');
      const refs = blobRefsOf(readBackupFile(file, config).tables);
      await db.query(`INSERT INTO offsite_snapshots (key, created_at, blob_refs, refs_from) VALUES ($1, $2, $3, 'read') ON CONFLICT (key) DO UPDATE SET blob_refs = $3, deleted_at = NULL`,
        [s.key, stampOf(s).toISOString(), refs]);
      for (const r of refs) needed.add(r);
    } catch (err) {
      return finish('kept_all', `The off-site snapshot ${s.key} couldn’t be read to see which files it needs (${message(err)}), so no file was deleted.`);
    }
  }

  // ── what's kept here: attachments (the trash too), local snapshots, recent uploads ──
  for (const r of await db.query<{ sha256: string }>(`SELECT DISTINCT sha256 FROM attachments`)) needed.add(r.sha256);
  for (const b of await db.query<{ id: number; blob_refs: string[] | null; data: Buffer | Uint8Array }>(`SELECT id, blob_refs, data FROM backups`)) {
    if (b.blob_refs) { for (const r of b.blob_refs) needed.add(r); continue; }
    try {
      const refs = blobRefsOf(readBackupFile(Buffer.from(b.data), config).tables);
      await db.query(`UPDATE backups SET blob_refs = $2 WHERE id = $1`, [b.id, refs]);
      for (const r of refs) needed.add(r);
    } catch (err) {
      return finish('kept_all', `The snapshot kept here (#${b.id}) couldn’t be read to see which files it needs (${message(err)}), so no file was deleted.`);
    }
  }
  for (const r of await db.query<{ sha256: string }>(`SELECT sha256 FROM blobs WHERE created_at > $1`, [safetyCut.toISOString()])) needed.add(r.sha256);
  const neededKeys = new Set([...needed].map((sha) => blobKey(cfg, config.backupKey, sha)));

  // ── each file in the bucket ──
  const listedKeys = new Set(files.map((f) => f.key));
  for (const f of files) {
    if (neededKeys.has(f.key)) {
      counts.filesNeeded++;
      if (live) await db.query(`INSERT INTO offsite_files (key, first_seen_at) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET unreferenced_since = NULL, deleted_at = NULL`, [f.key, now.toISOString()]);
      continue;
    }
    const row = await db.one<{ unreferenced_since: string | null }>(`SELECT unreferenced_since FROM offsite_files WHERE key = $1`, [f.key]);
    let since = row?.unreferenced_since ? new Date(row.unreferenced_since) : null;
    if (!since && live) {
      since = now;
      await db.query(`INSERT INTO offsite_files (key, first_seen_at, unreferenced_since) VALUES ($1, $2, $2) ON CONFLICT (key) DO UPDATE SET unreferenced_since = $2, deleted_at = NULL`, [f.key, now.toISOString()]);
    }
    const unneededSince = since ?? now;
    if (f.lastModified > safetyCut) {
      counts.filesKept++;
      decisions.push({ key: f.key, kind: 'file', action: 'kept', reason: `uploaded ${day(f.lastModified)}, within the ${SAFETY_DAYS}-day safety period` });
      continue;
    }
    if (unneededSince > safetyCut) {
      counts.filesKept++;
      decisions.push({ key: f.key, kind: 'file', action: 'kept', reason: `nothing kept has needed it since ${day(unneededSince)}; it goes after the ${SAFETY_DAYS}-day safety period` });
      continue;
    }
    const why = `nothing kept has needed it since ${day(unneededSince)}`;
    if (!live) { counts.filesDeleted++; decisions.push({ key: f.key, kind: 'file', action: 'would_delete', reason: why }); continue; }
    if (await busy()) return finish('kept_all', 'A backup, restore or upload began during cleanup, so it stopped; the remaining files were kept.');
    const failed = await withRetries(() => deleteObject(cfg, f.key, now, fetchImpl));
    if (failed) {
      counts.filesFailed++;
      await db.query(`UPDATE offsite_files SET attempts = attempts + 1, last_error = $2 WHERE key = $1`, [f.key, failed]);
      decisions.push({ key: f.key, kind: 'file', action: 'failed', reason: `${why}; deleting it failed (${failed}), so it's kept and tried again next run` });
      continue;
    }
    await db.query(`UPDATE offsite_files SET deleted_at = $2, attempts = attempts + 1, last_error = NULL WHERE key = $1`, [f.key, now.toISOString()]);
    counts.filesDeleted++;
    decisions.push({ key: f.key, kind: 'file', action: 'deleted', reason: why });
  }
  if (live) {
    // gone from the bucket some other way: noted, and any content still here is uploaded again if it's needed
    const gone = await db.query<{ key: string }>(`SELECT key FROM offsite_files WHERE deleted_at IS NULL`);
    for (const g of gone) if (!listedKeys.has(g.key)) await db.query(`UPDATE offsite_files SET deleted_at = $2 WHERE key = $1`, [g.key, now.toISOString()]);
    // (only copies made before this run: one uploaded since may not be in the listing yet)
    const local = await db.query<{ id: number; sha256: string }>(`SELECT id, sha256 FROM blobs WHERE offsite_at IS NOT NULL AND offsite_at < $1`, [now.toISOString()]);
    for (const b of local) if (!listedKeys.has(blobKey(cfg, config.backupKey, b.sha256)) || decisions.some((d) => d.action === 'deleted' && d.key === blobKey(cfg, config.backupKey, b.sha256))) {
      await db.query(`UPDATE blobs SET offsite_at = NULL WHERE id = $1`, [b.id]);
    }
  }
  return finish(counts.filesFailed || decisions.some((d) => d.action === 'failed') ? 'failed' : 'done', null);
}
