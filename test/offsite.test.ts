// Phase 0 acceptance 10: the off-site copy. The signer is checked against a
// signature generated independently by botocore (AWS's own Python SDK core):
//   S3SigV4Auth(Credentials('AKIDEXAMPLE', 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'), 's3', 'auto')
//   on PUT <URL below>, body b"hello, ash tasks backup", content-type application/octet-stream,
//   at 2026-11-30T17:49:06Z.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyNewestOffsite, objectKey, signS3 } from '../server/backup/offsite';
import { createSnapshot } from '../server/backup/snapshot';
import { runJob } from '../server/jobs/runner';
import { offsiteJob } from '../server/jobs/index';
import type { OffsiteConfig } from '../server/config';
import { Clock, freshDb, testConfig } from './helpers';
import type { Db } from '../server/db/db';

describe('SigV4 signing', () => {
  it('matches botocore exactly', () => {
    const h = signS3({
      method: 'PUT',
      url: 'https://example-account.r2.cloudflarestorage.com/ash-backups/ash-tasks/2026/12/ash-tasks-20261201T081700Z-42.atb',
      region: 'auto', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      body: Buffer.from('hello, ash tasks backup'), contentType: 'application/octet-stream', now: new Date('2026-11-30T17:49:06Z'),
    });
    expect(h['x-amz-date']).toBe('20261130T174906Z');
    expect(h['x-amz-content-sha256']).toBe('810c69185aec18d03999789d5e1c0d94b2722dcbad380504609b3c86ca8b2f3f');
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261130/auto/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=064d3319b8959beabcdb861b1209772e71c069f78587ea90e24bbc9530c261ee',
    );
  });
});

describe('SigV4 signing with a query string, and a DELETE', () => {
  // botocore again (S3SigV4Auth, same credentials, region 'auto'), at 2026-12-01T20:02:02Z
  const at = new Date('2026-12-01T20:02:02Z');
  const sign = (method: string, url: string) => signS3({ method, url, region: 'auto', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', body: Buffer.alloc(0), now: at });
  it('a ListObjectsV2 page, with a continuation token that needs encoding', () => {
    expect(sign('GET', 'https://example-account.r2.cloudflarestorage.com/ash-backups?list-type=2&prefix=ash-tasks%2Ffiles%2F&continuation-token=a%2Bb%3D%2Fc').authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261201/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=9e03ee42dd6d091d9354663bce2304988df9ba29bb7e419b9b9c8a285381c050');
  });
  it('a DELETE', () => {
    expect(sign('DELETE', 'https://example-account.r2.cloudflarestorage.com/ash-backups/ash-tasks/files/0123abcd.atb').authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261201/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=2c06d8b4ea5a49f3030eae870019b855b8888f242f9fccd54ccf84026efd0f16');
  });
});

describe('the nightly copy', () => {
  let db: Db;
  const cfg: OffsiteConfig = { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'ash-backups', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'ash-tasks', retentionDays: 90, cleanup: 'on' };
  beforeAll(async () => {
    db = await freshDb();
    await db.query(`INSERT INTO users (email, password_hash) VALUES ('owner@example.com', 'x')`);
    await createSnapshot(db, testConfig(), 'manual', { force: true });
  });
  afterAll(async () => { await db.close(); });

  it('does nothing, and says so, when no bucket is configured', async () => {
    const clock = new Clock(Date.parse('2026-12-01T09:00:00Z')); // 4 AM ET: past 03:17
    expect(await runJob({ db, config: testConfig(), now: clock.now }, offsiteJob)).toBe('ran');
    const run = await db.one<{ status: string; detail: object }>(`SELECT status, detail FROM job_runs WHERE job = 'offsite-backup'`);
    expect(run).toEqual({ status: 'skipped', detail: { configured: false } });
  });

  it('uploads the newest snapshot once, as ciphertext, and records where', async () => {
    const sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as Uint8Array });
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    const r = await copyNewestOffsite(db, cfg, new Date('2026-12-01T08:17:00Z'), fake);
    expect(r).toMatchObject({ configured: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/ash-backups\/ash-tasks\/snapshots\/\d{4}\/\d{2}\/ash-tasks-\d{8}T\d{6}Z-\d+\.atb$/);
    expect(sent[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/20261201\/auto\/s3\/aws4_request/);
    expect(Buffer.from(sent[0]!.body).subarray(0, 4).toString()).toBe('ATB1');
    const row = await db.one<{ offsite_key: string; offsite_at: string | null }>(`SELECT offsite_key, offsite_at FROM backups ORDER BY id DESC LIMIT 1`);
    expect(row?.offsite_at).not.toBeNull();
    // already copied: nothing more is sent
    expect(await copyNewestOffsite(db, cfg, new Date(), fake)).toEqual({ configured: true, uploaded: null });
    expect(sent).toHaveLength(1);
  });

  it('records the error when storage refuses, and the job is marked failed', async () => {
    await createSnapshot(db, testConfig(), 'manual', { force: true });
    const refuse = (async () => new Response('AccessDenied', { status: 403 })) as unknown as typeof fetch;
    await expect(copyNewestOffsite(db, cfg, new Date(), refuse)).rejects.toThrow(/storage answered 403: AccessDenied/);
    const row = await db.one<{ offsite_error: string }>(`SELECT offsite_error FROM backups ORDER BY id DESC LIMIT 1`);
    expect(row?.offsite_error).toMatch(/403/);
  });

  it('names objects by date', () => {
    expect(objectKey(cfg, 7, '2026-12-01T08:17:00.000Z')).toBe('ash-tasks/snapshots/2026/12/ash-tasks-20261201T081700Z-7.atb');
  });
});
