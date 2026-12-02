// Every environment variable the server reads, validated once at start. A bad
// value stops the process with a message saying what to fix. Server code reads
// settings from here, never from process.env (a test checks), and every name
// below is documented in .env.example (another test checks).

import { createHash, hkdfSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { isValidZone } from '../shared/time/zone';

export const ENV_VARS = [
  'NODE_ENV', 'PORT', 'HOST', 'DATABASE_URL', 'PGSSL', 'DATA_DIR', 'STATIC_DIR', 'PUBLIC_URL', 'TRUST_PROXY_HOPS',
  'SESSION_SECRET', 'OWNER_EMAIL', 'OWNER_PASSWORD', 'OWNER_PASSWORD_RESET',
  'BACKUP_ENCRYPTION_KEY', 'DEFAULT_TZ', 'JOBS',
  'BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_REGION', 'BACKUP_S3_ACCESS_KEY_ID',
  'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_S3_PREFIX', 'BACKUP_OFFSITE_RETENTION_DAYS', 'BACKUP_OFFSITE_CLEANUP',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_BASE_URL',
  'AI_PROVIDER', 'ANTHROPIC_API_KEY', 'AI_MODEL', 'AI_EFFORT', 'AI_DAILY_LIMIT', 'AI_MONTHLY_LIMIT', 'AI_TIMEOUT_MS', 'AI_MAX_INPUT_CHARS', 'AI_MAX_OUTPUT_TOKENS',
  'RAILWAY_GIT_COMMIT_SHA',
] as const;

export interface OffsiteConfig {
  endpoint: string; // https://<account>.r2.cloudflarestorage.com
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  /** how long an off-site snapshot is kept; attachment files only one still needs are kept that long, plus SAFETY_DAYS */
  retentionDays: number;
  /** removing what retention no longer needs: on, a dry run (decides and records, deletes nothing), or off */
  cleanup: 'on' | 'dry-run' | 'off';
}

/** Google Calendar (Phase 6): the OAuth client you made, and where Google is (a stand-in in tests, never in production). */
export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiBase: string;
}

/**
 * An AI provider (Phase 7), used only when you ask (reading pasted text, a free-form question) and only once you've
 * turned it on in Settings. Off unless AI_PROVIDER is set. The key is a secret: never logged, never sent to a device.
 */
export interface AiConfig {
  provider: 'anthropic';
  apiKey: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** requests a day and a month, across capture and questions (the limits you set; they stop requests, never charge more) */
  dailyLimit: number;
  monthlyLimit: number;
  timeoutMs: number;
  /** pasted text longer than this isn't sent (read by the rules instead) */
  maxInputChars: number;
  maxOutputTokens: number;
}

export interface Config {
  production: boolean;
  port: number;
  host: string;
  databaseUrl: string | null;
  /** TLS to Postgres: off, encrypted without checking the certificate (PGSSL=1), or checked (PGSSL=verify) */
  pgSsl: 'off' | 'encrypt' | 'verify';
  /** how many proxies in front of the server to believe X-Forwarded-For from (Railway: 1) */
  trustProxyHops: number;
  dataDir: string;
  staticDir: string | null;
  publicUrl: string | null;
  sessionSecret: string;
  ownerEmail: string | null;
  ownerPassword: string | null;
  ownerPasswordReset: boolean;
  backupKey: Buffer;
  backupKeyId: string;
  defaultTz: string;
  jobs: boolean;
  offsite: OffsiteConfig | null;
  /** null until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set */
  google: GoogleConfig | null;
  ai: AiConfig | null;
  version: string;
  warnings: string[];
}

export class ConfigError extends Error {}

const DEV_SECRET = 'ash-tasks-local-development-secret-not-for-production';
const flag = (v: string | undefined) => ['1', 'true', 'yes', 'on'].includes((v ?? '').trim().toLowerCase());

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const problems: string[] = [];
  const warnings: string[] = [];
  const get = (k: (typeof ENV_VARS)[number]) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };

  const port = Number(get('PORT') ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('PORT must be a port number.');

  const databaseUrl = get('DATABASE_URL') ?? null;
  if (production && !databaseUrl) problems.push('DATABASE_URL is required in production (its own Railway PostgreSQL).');

  let sessionSecret = get('SESSION_SECRET');
  if (!sessionSecret) {
    if (production) problems.push('SESSION_SECRET is required in production (64 random characters).');
    else warnings.push('SESSION_SECRET is not set: using a fixed development secret.');
    sessionSecret = DEV_SECRET;
  } else if (sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters.');

  let backupKey: Buffer;
  const rawKey = get('BACKUP_ENCRYPTION_KEY');
  if (rawKey) {
    backupKey = Buffer.from(rawKey, 'base64');
    if (backupKey.length !== 32) problems.push('BACKUP_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).');
  } else {
    if (production) problems.push('BACKUP_ENCRYPTION_KEY is required in production (openssl rand -base64 32). Keep a copy in your password manager.');
    else warnings.push('BACKUP_ENCRYPTION_KEY is not set: backups use a key derived from the development secret.');
    backupKey = Buffer.from(hkdfSync('sha256', sessionSecret, 'ash-tasks', 'dev-backup-key', 32));
  }
  const backupKeyId = createHash('sha256').update(backupKey).digest('hex').slice(0, 8);

  const pgSslRaw = (get('PGSSL') ?? '').toLowerCase();
  const pgSsl = pgSslRaw === 'verify' ? 'verify' : flag(pgSslRaw) ? 'encrypt' : 'off';
  const trustProxyHops = Number(get('TRUST_PROXY_HOPS') ?? 1);
  if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 5) problems.push('TRUST_PROXY_HOPS must be a whole number from 0 to 5.');
  const publicUrl = get('PUBLIC_URL') ?? null;
  if (publicUrl && !/^https?:\/\/[^\s/]+/.test(publicUrl)) problems.push('PUBLIC_URL must be a full URL, like https://tasks.example.com.');
  // needed from Phase 3 (push) and Phase 6 (Google sign-in); until then a first deploy shouldn't wait on a domain
  if (production && !publicUrl) warnings.push('PUBLIC_URL is not set. Set it to the address you use before turning on notifications or Google Calendar.');

  const defaultTz = get('DEFAULT_TZ') ?? 'America/New_York';
  if (!isValidZone(defaultTz)) problems.push(`DEFAULT_TZ "${defaultTz}" isn't a time zone (use a name like America/New_York).`);

  // an AI provider: off unless set; when set, it needs its key, and limits that are numbers
  let ai: AiConfig | null = null;
  const aiProvider = get('AI_PROVIDER');
  if (aiProvider && aiProvider !== 'off') {
    const num = (k: (typeof ENV_VARS)[number], dflt: number, min: number, max: number) => {
      const v = Number(get(k) ?? dflt);
      if (!Number.isInteger(v) || v < min || v > max) problems.push(`${k} must be a whole number from ${min} to ${max}.`);
      return v;
    };
    const effort = get('AI_EFFORT') ?? 'low';
    if (aiProvider !== 'anthropic') problems.push('AI_PROVIDER must be "anthropic" or "off".');
    if (!['low', 'medium', 'high'].includes(effort)) problems.push('AI_EFFORT must be low, medium or high.');
    const apiKey = get('ANTHROPIC_API_KEY');
    if (!apiKey) problems.push('AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY (from the Claude Console).');
    ai = {
      provider: 'anthropic', apiKey: apiKey ?? '', model: get('AI_MODEL') ?? 'claude-opus-5-5', effort: effort as AiConfig['effort'],
      dailyLimit: num('AI_DAILY_LIMIT', 20, 0, 10_000), monthlyLimit: num('AI_MONTHLY_LIMIT', 300, 0, 100_000),
      timeoutMs: num('AI_TIMEOUT_MS', 45_000, 1_000, 300_000), maxInputChars: num('AI_MAX_INPUT_CHARS', 12_000, 200, 100_000),
      maxOutputTokens: num('AI_MAX_OUTPUT_TOKENS', 4_000, 256, 32_000),
    };
  }

  const ownerEmail = get('OWNER_EMAIL') ?? (production ? null : 'owner@example.com');
  const ownerPassword = get('OWNER_PASSWORD') ?? (production ? null : 'change-me-locally');
  if (ownerEmail && !/^[^\s@]+@[^\s@]+$/.test(ownerEmail)) problems.push('OWNER_EMAIL must be an email address.');
  if (ownerPassword && production && ownerPassword.length < 12) problems.push('OWNER_PASSWORD must be at least 12 characters.');

  const s3 = {
    endpoint: get('BACKUP_S3_ENDPOINT'), bucket: get('BACKUP_S3_BUCKET'), accessKeyId: get('BACKUP_S3_ACCESS_KEY_ID'),
    secretAccessKey: get('BACKUP_S3_SECRET_ACCESS_KEY'),
  };
  const s3Set = Object.values(s3).filter(Boolean).length;
  let offsite: OffsiteConfig | null = null;
  if (s3Set === 4) {
    if (!/^https:\/\//.test(s3.endpoint!)) problems.push('BACKUP_S3_ENDPOINT must be an https URL.');
    const days = get('BACKUP_OFFSITE_RETENTION_DAYS') ?? '90';
    const retentionDays = /^\d+$/.test(days) ? Number(days) : NaN;
    if (!(retentionDays >= 7 && retentionDays <= 3650)) problems.push('BACKUP_OFFSITE_RETENTION_DAYS must be a whole number of days from 7 to 3650.');
    const cleanup = (get('BACKUP_OFFSITE_CLEANUP') ?? 'on').toLowerCase();
    if (!['on', 'dry-run', 'off'].includes(cleanup)) problems.push('BACKUP_OFFSITE_CLEANUP must be on, dry-run or off.');
    offsite = {
      endpoint: s3.endpoint!.replace(/\/+$/, ''), bucket: s3.bucket!, accessKeyId: s3.accessKeyId!, secretAccessKey: s3.secretAccessKey!,
      region: get('BACKUP_S3_REGION') ?? 'auto', prefix: (get('BACKUP_S3_PREFIX') ?? 'ash-tasks').replace(/^\/+|\/+$/g, ''),
      retentionDays, cleanup: cleanup as OffsiteConfig['cleanup'],
    };
  } else if (s3Set > 0) {
    problems.push('Off-site backups need all of BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY.');
  }

  const gId = get('GOOGLE_CLIENT_ID'), gSecret = get('GOOGLE_CLIENT_SECRET'), gBase = get('GOOGLE_BASE_URL');
  let google: GoogleConfig | null = null;
  if (gId && gSecret) {
    if (!/\.apps\.googleusercontent\.com$/.test(gId) && !gBase) problems.push('GOOGLE_CLIENT_ID should end in .apps.googleusercontent.com (copy it from Google Cloud → Credentials).');
    if (gBase && production) problems.push('GOOGLE_BASE_URL is only for testing against a stand-in for Google; remove it in production.');
    const b = gBase?.replace(/\/+$/, '');
    google = b
      ? { clientId: gId, clientSecret: gSecret, authUrl: `${b}/o/oauth2/v2/auth`, tokenUrl: `${b}/token`, revokeUrl: `${b}/revoke`, apiBase: `${b}/calendar/v3` }
      : { clientId: gId, clientSecret: gSecret, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
        revokeUrl: 'https://oauth2.googleapis.com/revoke', apiBase: 'https://www.googleapis.com/calendar/v3' };
  } else if (gId || gSecret) {
    problems.push('Google Calendar needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
  }

  const staticSetting = env.STATIC_DIR;
  const defaultStatic = resolvePath('dist/client');
  const staticDir = staticSetting === '' ? null : staticSetting ? resolvePath(staticSetting) : existsSync(defaultStatic) ? defaultStatic : null;

  if (problems.length) throw new ConfigError(`Configuration problems:\n  · ${problems.join('\n  · ')}`);

  return {
    production, port, host: get('HOST') ?? (production ? '0.0.0.0' : '127.0.0.1'),
    databaseUrl, pgSsl, trustProxyHops, dataDir: get('DATA_DIR') ?? 'data/pglite', staticDir, publicUrl,
    sessionSecret, ownerEmail, ownerPassword, ownerPasswordReset: flag(get('OWNER_PASSWORD_RESET')),
    backupKey, backupKeyId, defaultTz, jobs: get('JOBS') !== 'off', offsite, google, ai,
    version: get('RAILWAY_GIT_COMMIT_SHA')?.slice(0, 7) ?? 'dev', warnings,
  };
}
