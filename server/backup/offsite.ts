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

/** RFC 3986 encoding (everything but unreserved characters), as SigV4 expects. */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** Per path segment ('/' kept). */
const encodePath = (path: string) => path.split('/').map(encode).join('/');
/** A query string as SigV4 signs it: each name and value encoded, sorted by name then value. */
const canonicalQuery = (search: string) => search.replace(/^\?/, '').split('&').filter(Boolean)
  .map((pair) => { const i = pair.indexOf('='); return [decodeURIComponent(i < 0 ? pair : pair.slice(0, i)), i < 0 ? '' : decodeURIComponent(pair.slice(i + 1))] as const; })
  .map(([k, v]) => [encode(k), encode(v)] as const)
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  .map(([k, v]) => `${k}=${v}`).join('&');
/** Build a query string the way it's signed. */
const queryString = (params: Record<string, string>) => Object.entries(params).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');

export function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** The headers that sign a request (SigV4, path-style; a query string is signed in canonical form). */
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
    o.method, encodePath(decodeURIComponent(u.pathname)), canonicalQuery(u.search),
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
  const res = await fetchImpl(url, { method: 'PUT', headers, body: new Uint8Array(body), signal: AbortSignal.timeout(120_000), redirect: 'error' });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`storage answered ${res.status}${text ? `: ${text}` : ''}`);
  }
}

/** The largest object read back (a snapshot or an attachment file is far smaller): anything bigger isn't ours. */
export const MAX_OBJECT_BYTES = 300 * 1024 * 1024;

/** Fetch an object (null if it isn't there). Refuses one larger than MAX_OBJECT_BYTES, without reading it all. */
export async function getObject(cfg: OffsiteConfig, key: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<Buffer | null> {
  const url = `${cfg.endpoint}/${cfg.bucket}/${encodePath(key)}`;
  const headers = signS3({ method: 'GET', url, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, body: Buffer.alloc(0), now });
  const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(120_000), redirect: 'error' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`storage answered ${res.status}`);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_OBJECT_BYTES) throw new Error(`that object is ${declared} bytes, more than any backup file`);
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const parts: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_OBJECT_BYTES) { await reader.cancel(); throw new Error('that object is larger than any backup file'); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

/** Delete an object (a missing one counts as deleted, as S3 itself answers). */
export async function deleteObject(cfg: OffsiteConfig, key: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `${cfg.endpoint}/${cfg.bucket}/${encodePath(key)}`;
  const headers = signS3({ method: 'DELETE', url, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, body: Buffer.alloc(0), now });
  const res = await fetchImpl(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(60_000), redirect: 'error' });
  if (!res.ok && res.status !== 404) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`storage answered ${res.status}${text ? `: ${text}` : ''}`);
  }
}

export interface ListedObject { key: string; lastModified: Date; size: number }

const xmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return m ? xmlText(m[1]!) : null; };

/** Every object under a prefix (ListObjectsV2, page by page). Throws if the listing can't be completed. */
export async function listObjects(cfg: OffsiteConfig, prefix: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<ListedObject[]> {
  const out: ListedObject[] = [];
  let token: string | null = null;
  for (let page = 0; page < 1000; page++) {
    const q: Record<string, string> = { 'list-type': '2', prefix };
    if (token) q['continuation-token'] = token;
    const url = `${cfg.endpoint}/${cfg.bucket}?${queryString(q)}`;
    const headers = signS3({ method: 'GET', url, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, body: Buffer.alloc(0), now });
    const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(60_000), redirect: 'error' });
    if (!res.ok) throw new Error(`storage answered ${res.status} to a listing`);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = tag(m[1]!, 'Key'), modified = tag(m[1]!, 'LastModified');
      if (!key || !modified || Number.isNaN(Date.parse(modified))) throw new Error('storage sent a listing that can’t be read');
      out.push({ key, lastModified: new Date(modified), size: Number(tag(m[1]!, 'Size') ?? 0) });
    }
    if (tag(xml, 'IsTruncated') !== 'true') return out;
    token = tag(xml, 'NextContinuationToken');
    if (!token) throw new Error('storage said there was more, but gave no way to get it');
  }
  throw new Error('the listing never ended');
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
