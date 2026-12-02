// Attachment content: stored once per account by its SHA-256 (two tasks with
// the same file share it), outside the snapshots. A snapshot carries the
// attachment rows, which name their content by hash; the content is kept for as
// long as any snapshot could need it:
//
//   · every snapshot marks the content its rows name (last_backed_up_at);
//   · content no attachment names any more is deleted only once it's older
//     than the oldest snapshot kept, so restoring any of them finds its files.
//
// Off-site, each file is uploaded once, encrypted with BACKUP_ENCRYPTION_KEY,
// under a name derived from its hash with that key (so the storage provider
// can't tell which files you have). After a restore into a new database, the
// files are fetched back from there.

import { createHash, createHmac } from 'node:crypto';
import type { Config, OffsiteConfig } from '../config';
import type { Db } from '../db/db';
import { decryptBackup, encryptBackup } from './crypto';
import { getObject, putObject } from './offsite';

export const sha256hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** Store a file's content (once per account) and return its hash. */
export async function storeBlob(db: Db, userId: number, bytes: Buffer): Promise<string> {
  const sha = sha256hex(bytes);
  await db.query(`INSERT INTO blobs (user_id, sha256, bytes, size_bytes) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, sha256) DO NOTHING`, [userId, sha, bytes, bytes.length]);
  return sha;
}

export async function readBlob(db: Db, userId: number, sha: string): Promise<Buffer | null> {
  const row = await db.one<{ bytes: Buffer | Uint8Array }>(`SELECT bytes FROM blobs WHERE user_id = $1 AND sha256 = $2`, [userId, sha]);
  return row ? Buffer.from(row.bytes) : null;
}

/** How much you've attached, each distinct file once. */
export async function bytesUsed(db: Db, userId: number): Promise<number> {
  const row = await db.one<{ n: number | null }>(
    `SELECT coalesce(sum(b.size_bytes), 0) AS n FROM blobs b WHERE b.user_id = $1 AND EXISTS (SELECT 1 FROM attachments a WHERE a.user_id = b.user_id AND a.sha256 = b.sha256)`, [userId]);
  return Number(row?.n ?? 0);
}

/** A snapshot was taken: the content its rows name (`refs`, from the snapshot itself) must outlive it. */
export async function markBackedUp(db: Db, at: Date, refs: string[]): Promise<void> {
  if (!refs.length) return;
  await db.query(`UPDATE blobs SET last_backed_up_at = $1 WHERE sha256 = ANY($2::text[])`, [at.toISOString(), refs]);
}

/**
 * Content no attachment names, and no snapshot kept could need: gone. A day's
 * grace covers an upload whose row isn't committed yet.
 */
export async function collectBlobs(db: Db): Promise<number> {
  const rows = await db.query(
    `DELETE FROM blobs b
      WHERE NOT EXISTS (SELECT 1 FROM attachments a WHERE a.user_id = b.user_id AND a.sha256 = b.sha256)
        AND b.created_at < now() - interval '1 day'
        AND (b.last_backed_up_at IS NULL OR b.last_backed_up_at < coalesce((SELECT min(created_at) FROM backups), now()))
      RETURNING b.id`);
  return rows.length;
}

/** The off-site object for a file: named by a keyed hash of its content, so the name gives nothing away. */
export function blobKey(cfg: OffsiteConfig, backupKey: Buffer, sha: string): string {
  return `${cfg.prefix}/files/${createHmac('sha256', backupKey).update(`blob:${sha}`).digest('hex')}.atb`;
}

/** Upload, encrypted, each file not yet off-site (a few at a time; the next run carries on). */
export async function copyBlobsOffsite(db: Db, config: Config, now: Date, fetchImpl: typeof fetch = fetch, limit = 50): Promise<number> {
  const cfg = config.offsite;
  if (!cfg) return 0;
  const rows = await db.query<{ id: number; sha256: string; bytes: Buffer | Uint8Array }>(
    `SELECT id, sha256, bytes FROM blobs WHERE offsite_at IS NULL ORDER BY id LIMIT ${Math.max(1, Math.min(limit, 500))}`);
  let n = 0;
  for (const r of rows) {
    const body = encryptBackup(Buffer.from(r.bytes), config.backupKey, config.backupKeyId);
    await putObject(cfg, blobKey(cfg, config.backupKey, r.sha256), body, now, fetchImpl);
    await db.query(`UPDATE blobs SET offsite_at = $2 WHERE id = $1`, [r.id, now.toISOString()]);
    n++;
  }
  return n;
}

/** Files your attachments name that aren't here (after a restore into a new database), fetched back from off-site storage. */
export async function fetchMissingBlobs(db: Db, config: Config, now: Date, fetchImpl: typeof fetch = fetch): Promise<{ fetched: number; missing: number }> {
  const missing = await db.query<{ user_id: number; sha256: string }>(
    `SELECT DISTINCT a.user_id, a.sha256 FROM attachments a WHERE NOT EXISTS (SELECT 1 FROM blobs b WHERE b.user_id = a.user_id AND b.sha256 = a.sha256)`);
  const cfg = config.offsite;
  if (!cfg) return { fetched: 0, missing: missing.length };
  let fetched = 0;
  for (const m of missing) {
    const file = await getObject(cfg, blobKey(cfg, config.backupKey, m.sha256), now, fetchImpl);
    if (!file) continue;
    const bytes = decryptBackup(file, config.backupKey, config.backupKeyId);
    if (sha256hex(bytes) !== m.sha256) continue;
    await db.query(`INSERT INTO blobs (user_id, sha256, bytes, size_bytes, offsite_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, sha256) DO NOTHING`,
      [m.user_id, m.sha256, bytes, bytes.length, now.toISOString()]);
    fetched++;
  }
  return { fetched, missing: missing.length - fetched };
}
