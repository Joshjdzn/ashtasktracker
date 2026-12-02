// One small query interface over two engines that speak the same SQL:
//   DATABASE_URL set → PostgreSQL through `pg` (Railway, production, CI)
//   otherwise        → PGlite, an embedded PostgreSQL (local development, tests)
// Both run identical migrations and queries. Values come back the same way on
// both: bigint and numeric as numbers, dates as 'YYYY-MM-DD', timestamps as ISO
// strings, bytea as Buffer.

import { mkdirSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import pg from 'pg';

export interface Db {
  kind: 'postgres' | 'pglite';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** Several statements at once, no parameters (migrations). */
  exec(sql: string): Promise<void>;
  /** Run `fn` in one transaction: all of it is saved, or none. Nested calls join the outer one. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /**
   * Run `fn` reading one consistent view of the whole database, as of its start (REPEATABLE READ, read only):
   * what other requests change meanwhile isn't seen. For backups and exports, which read many tables.
   */
  snapshot<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /**
   * Hold a session advisory lock named `key` while `fn` runs, on one connection.
   * If another process holds it, returns { acquired: false } without waiting.
   */
  withLock<T>(key: string, fn: (db: Db) => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }>;
  close(): Promise<void>;
}

const OID = { int8: 20, numeric: 1700, date: 1082, timestamptz: 1184, timestamp: 1114, bytea: 17 };
const iso = (v: string) => new Date(v).toISOString();
const bytes = (v: string) => Buffer.from(v.startsWith('\\x') ? v.slice(2) : v, 'hex');

export async function openPostgres(url: string, opts: { ssl?: 'off' | 'encrypt' | 'verify'; searchPath?: string; max?: number } = {}): Promise<Db> {
  const types = {
    getTypeParser(oid: number, format?: string) {
      if (oid === OID.int8 || oid === OID.numeric) return (v: string) => Number(v);
      if (oid === OID.date) return (v: string) => v;
      if (oid === OID.timestamptz) return iso;
      return pg.types.getTypeParser(oid, format as 'text');
    },
  };
  if (opts.searchPath && !/^[a-z_][a-z0-9_]*(,[a-z_][a-z0-9_]*)*$/.test(opts.searchPath)) throw new Error('bad schema name');
  const pool = new pg.Pool({
    connectionString: url, types: types as pg.CustomTypesConfig,
    // 'verify' checks the certificate against the system's CAs (add yours with NODE_EXTRA_CA_CERTS); 'encrypt' only encrypts
    ssl: opts.ssl === 'verify' ? { rejectUnauthorized: true } : opts.ssl === 'encrypt' ? { rejectUnauthorized: false } : undefined,
    max: opts.max ?? 6, idleTimeoutMillis: 30_000,
    ...(opts.searchPath ? { options: `-c search_path=${opts.searchPath}` } : {}),
  });
  // A connection dropped by the database is reported here; without a listener Node exits.
  pool.on('error', (err) => console.warn(`[db] idle connection lost: ${err.message}`));

  type Runner = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
  // One connection runs one query at a time. Queries sent together on it (a Promise.all inside a
  // transaction) wait their turn here, in order, rather than in pg's own queue, which pg 9 removes.
  const queues = new WeakMap<pg.PoolClient, Promise<unknown>>();
  const send = (c: pg.PoolClient, sql: string, params?: unknown[]) => {
    const next = (queues.get(c) ?? Promise.resolve()).then(() => c.query(sql, params));
    queues.set(c, next.catch(() => undefined));
    return next;
  };
  const on = (c: pg.PoolClient): Runner => ({ query: (sql, params) => send(c, sql, params) });
  const make = (runner: Runner, client: pg.PoolClient | null): Db => {
    async function within<T>(begin: string, fn: (db: Db) => Promise<T>): Promise<T> {
      if (client && inTx.has(client)) return fn(db);
      const c = client ?? (await pool.connect());
      try {
        await send(c, begin);
        inTx.add(c);
        const out = await fn(make(on(c), c));
        await send(c, 'COMMIT');
        return out;
      } catch (err) {
        await send(c, 'ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        inTx.delete(c);
        if (!client) c.release();
      }
    }
    const db: Db = {
      kind: 'postgres',
      query: async <T>(sql: string, params: unknown[] = []) => (await runner.query(sql, params)).rows as T[],
      one: async <T>(sql: string, params: unknown[] = []) => (await runner.query(sql, params)).rows[0] as T | undefined,
      exec: async (sql) => { await runner.query(sql); },
      tx: (fn) => within('BEGIN', fn),
      snapshot: (fn) => within('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', fn),
      async withLock(key, fn) {
        const c = client ?? (await pool.connect());
        try {
          const got = (await send(c, 'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [key])).rows[0] as { ok: boolean };
          if (!got.ok) return { acquired: false as const };
          try {
            return { acquired: true as const, value: await fn(make(on(c), c)) };
          } finally {
            await send(c, 'SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
          }
        } finally {
          if (!client) c.release();
        }
      },
      close: async () => { if (!client) await pool.end(); },
    };
    return db;
  };
  const inTx = new Set<pg.PoolClient>();
  return make(pool as unknown as Runner, null);
}

export async function openPglite(dataDir?: string): Promise<Db> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  // PGlite creates its own directory but not the ones above it (a fresh checkout has no ./data)
  if (dataDir) mkdirSync(dirname(resolvePath(dataDir)), { recursive: true });
  const lite = new PGlite({
    dataDir,
    extensions: { pg_trgm },
    parsers: {
      [types.INT8]: (v: string) => Number(v),
      [types.NUMERIC]: (v: string) => Number(v),
      [types.DATE]: (v: string) => v,
      [types.TIMESTAMPTZ]: iso,
      [types.BYTEA]: bytes,
    },
  });
  await lite.waitReady;

  type Runner = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; exec: (sql: string) => Promise<unknown> };
  const make = (runner: Runner, inTx: boolean): Db => {
    const db: Db = {
      kind: 'pglite',
      query: async <T>(sql: string, params: unknown[] = []) => (await runner.query(sql, params)).rows as T[],
      one: async <T>(sql: string, params: unknown[] = []) => (await runner.query(sql, params)).rows[0] as T | undefined,
      exec: async (sql) => { await runner.exec(sql); },
      async tx(fn) {
        if (inTx) return fn(db);
        return lite.transaction(async (t) => fn(make(t as unknown as Runner, true)));
      },
      // PGlite's transaction holds its one session: nothing else runs until it ends, so the view is consistent
      snapshot(fn) { return db.tx(fn); },
      async withLock(key, fn) {
        // PGlite has one session, where advisory locks are re-entrant: this can't stop overlapping
        // calls inside one process (the job runner keeps its own in-process guard for that)
        const got = (await runner.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [key])).rows[0] as { ok: boolean };
        if (!got.ok) return { acquired: false as const };
        try {
          return { acquired: true as const, value: await fn(db) };
        } finally {
          await runner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
        }
      },
      close: async () => { if (!inTx) await lite.close(); },
    };
    return db;
  };
  return make(lite as unknown as Runner, false);
}

export async function openDb(opts: { databaseUrl: string | null; dataDir?: string; ssl?: 'off' | 'encrypt' | 'verify' }): Promise<Db> {
  return opts.databaseUrl ? openPostgres(opts.databaseUrl, { ssl: opts.ssl }) : openPglite(opts.dataDir);
}
