// The nightly off-site copy: the newest encrypted snapshot, uploaded to an
// S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3) with AWS Signature
// Version 4. The file is already encrypted with BACKUP_ENCRYPTION_KEY, so the
// storage provider only ever holds ciphertext. Tested against a signature
// generated independently by botocore (test/offsite.test.ts).

import { createHash, createHmac } from 'node:crypto';
import type { OffsiteConfig } from '../config';
import type { Db } from '../db/db';

const sha256hex = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding per path segment, as S3 expects ('/' kept). */
const encodePath = (path: string) =>
  path.split('/').map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** The headers that sign a request (SigV4, path-style, no query string). */
export function signS3(o: {
  method: string; url: string; region: string; accessKeyId: string; secretAccessKey: string;
  body: Buffer; contentType?: string; now: Date;
}): Record<string, string> {
  const u = new URL(o.url);
  const date = amzDate(o.now), day = date.slice(0, 8);
  const payloadHash = sha256hex(o.body);
  const headers: Record<string, string> = { host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': date };
  if (o.contentType) headers['content-type'] = o.contentType;
  const names = Object.keys(headers).sort();
  const canonical = [
    o.method, encodePath(decodeURIComponent(u.pathname)), '',
    ...names.map((n) => `${n}:${headers[n]!.trim()}`), '',
    names.join(';'), payloadHash,
  ].join('\n');
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256hex(canonical)].join('\n');
  const kDate = hmac(`AWS4${o.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, o.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  const { host: _host, ...rest } = headers;
  return { ...rest, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

/**
 * A snapshot's object: under snapshots/, apart from the attachment files (files/, uploaded once each and needed for
 * as long as you keep them), so a bucket lifecycle rule can expire old snapshots without touching the files.
 */
export function objectKey(cfg: OffsiteConfig, id: number, createdAt: string): string {
  const d = new Date(createdAt);
  const stamp = amzDate(d);
  return `${cfg.prefix}/snapshots/${stamp.slice(0, 4)}/${stamp.slice(4, 6)}/ash-tasks-${stamp}-${id}.atb`;
}

export async function putObject(cfg: OffsiteConfig, key: string, body: Buffer, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `${cfg.endpoint}/${cfg.bucket}/${encodePath(key)}`;
  const headers = signS3({ method: 'PUT', url, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, body, contentType: 'application/octet-stream', now });
  const res = await fetchImpl(url, { method: 'PUT', headers, body: new Uint8Array(body), signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`storage answered ${res.status}${text ? `: ${text}` : ''}`);
  }
}

/** Fetch an object (null if it isn't there). */
export async function getObject(cfg: OffsiteConfig, key: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<Buffer | null> {
  const url = `${cfg.endpoint}/${cfg.bucket}/${encodePath(key)}`;
  const headers = signS3({ method: 'GET', url, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, body: Buffer.alloc(0), now });
  const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(120_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`storage answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Upload the newest snapshot that isn't off-site yet. */
export async function copyNewestOffsite(db: Db, cfg: OffsiteConfig | null, now: Date, fetchImpl: typeof fetch = fetch)
  : Promise<{ configured: false } | { configured: true; uploaded: number | null; key?: string }> {
  if (!cfg) return { configured: false };
  const row = await db.one<{ id: number; created_at: string; data: Buffer; offsite_at: string | null }>(
    `SELECT id, created_at, data, offsite_at FROM backups ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  if (!row || row.offsite_at) return { configured: true, uploaded: null };
  const key = objectKey(cfg, row.id, row.created_at);
  try {
    await putObject(cfg, key, row.data, now, fetchImpl);
  } catch (err) {
    await db.query(`UPDATE backups SET offsite_error = $2 WHERE id = $1`, [row.id, String((err as Error).message).slice(0, 500)]);
    throw err;
  }
  await db.query(`UPDATE backups SET offsite_key = $2, offsite_at = now(), offsite_error = NULL WHERE id = $1`, [row.id, key]);
  return { configured: true, uploaded: row.id, key };
}
