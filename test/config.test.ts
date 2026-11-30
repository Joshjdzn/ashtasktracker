import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, ENV_VARS, loadConfig } from '../server/config';

describe('configuration', () => {
  it('refuses to start in production without what it needs, listing every problem', () => {
    try {
      loadConfig({ NODE_ENV: 'production' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      for (const name of ['DATABASE_URL', 'SESSION_SECRET', 'BACKUP_ENCRYPTION_KEY']) expect(msg).toContain(name);
    }
  });
  it('starts in production with just the five Phase 0 variables, warning about PUBLIC_URL', () => {
    const c = loadConfig({
      NODE_ENV: 'production', DATABASE_URL: 'postgres://x', SESSION_SECRET: 'z'.repeat(64), STATIC_DIR: '',
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), OWNER_EMAIL: 'me@example.com', OWNER_PASSWORD: 'a long passphrase here',
    });
    expect(c.publicUrl).toBeNull();
    expect(c.warnings.join(' ')).toMatch(/PUBLIC_URL/);
  });
  it('accepts a complete production configuration', () => {
    const c = loadConfig({
      NODE_ENV: 'production', DATABASE_URL: 'postgres://x', SESSION_SECRET: 'z'.repeat(64), PUBLIC_URL: 'https://tasks.example.com',
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), OWNER_EMAIL: 'me@example.com', OWNER_PASSWORD: 'a long passphrase here', STATIC_DIR: '',
    });
    expect(c.production).toBe(true);
    expect(c.host).toBe('0.0.0.0');
    expect(c.offsite).toBeNull();
    expect(c.backupKeyId).toMatch(/^[0-9a-f]{8}$/);
  });
  it('refuses half an off-site configuration, a short key, and a made-up time zone', () => {
    expect(() => loadConfig({ BACKUP_S3_BUCKET: 'b' })).toThrow(/all of BACKUP_S3_ENDPOINT/);
    expect(() => loadConfig({ BACKUP_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
    expect(() => loadConfig({ DEFAULT_TZ: 'Mars/Olympus' })).toThrow(/isn't a time zone/);
  });
  it('runs locally with nothing set, and says what it assumed', () => {
    const c = loadConfig({ STATIC_DIR: '' });
    expect(c.ownerEmail).toBe('owner@example.com');
    expect(c.warnings.join(' ')).toMatch(/SESSION_SECRET/);
  });
});

describe('environment variables', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)])).filter((f) => /\.tsx?$/.test(f));

  it('are all documented in .env.example', () => {
    const example = readFileSync('.env.example', 'utf8');
    const missing = ENV_VARS.filter((v) => !new RegExp(`^#?\\s*${v}=`, 'm').test(example));
    expect(missing).toEqual([]);
  });
  it('are read only in server/config.ts', () => {
    const offenders = files('server').filter((f) => !f.endsWith('config.ts') && /process\.env/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
