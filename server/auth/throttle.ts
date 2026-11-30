// Slowing down guessing. Wrong passwords and wrong codes both count: 10 per
// address and 10 per account in 15 minutes, 200 across everything (an
// X-Forwarded-For address can be forged, so the global ceiling matters). A
// success clears the count for its address and account. Counted from
// login_attempts, so a restart doesn't reset anything.

import type { Db } from '../db/db';
import { tooMany } from '../http';

export const WINDOW_MIN = 15;
export const PER_IP = 10;
export const PER_ACCOUNT = 10;
export const GLOBAL = 200;

/** Throws 429 with a wait time if this address or account must wait. */
export async function checkThrottle(db: Db, ip: string, account: string): Promise<void> {
  const r = await db.one<{ ip_n: number; ip_first: string | null; acct_n: number; acct_first: string | null; all_n: number; all_first: string | null }>(
    `WITH w AS (SELECT now() - make_interval(mins => $3) AS since),
          ip_ok AS (SELECT coalesce(max(at), '-infinity') AS t FROM login_attempts WHERE ok AND ip = $1),
          acct_ok AS (SELECT coalesce(max(at), '-infinity') AS t FROM login_attempts WHERE ok AND account = $2)
     SELECT
       (SELECT count(*) FROM login_attempts, w, ip_ok WHERE NOT ok AND ip = $1 AND at > w.since AND at > ip_ok.t) AS ip_n,
       (SELECT min(at) FROM login_attempts, w, ip_ok WHERE NOT ok AND ip = $1 AND at > w.since AND at > ip_ok.t) AS ip_first,
       (SELECT count(*) FROM login_attempts, w, acct_ok WHERE NOT ok AND account = $2 AND $2 <> '' AND at > w.since AND at > acct_ok.t) AS acct_n,
       (SELECT min(at) FROM login_attempts, w, acct_ok WHERE NOT ok AND account = $2 AND $2 <> '' AND at > w.since AND at > acct_ok.t) AS acct_first,
       (SELECT count(*) FROM login_attempts, w WHERE NOT ok AND at > w.since) AS all_n,
       (SELECT min(at) FROM login_attempts, w WHERE NOT ok AND at > w.since) AS all_first`,
    [ip, account, WINDOW_MIN],
  );
  if (!r) return;
  const waitFrom = (first: string | null) => (first ? (Date.parse(first) + WINDOW_MIN * 60_000 - Date.now()) / 1000 : 0);
  const waits = [
    r.ip_n >= PER_IP ? waitFrom(r.ip_first) : 0,
    r.acct_n >= PER_ACCOUNT ? waitFrom(r.acct_first) : 0,
    r.all_n >= GLOBAL ? waitFrom(r.all_first) : 0,
  ];
  const wait = Math.max(...waits);
  if (wait > 0) {
    const mins = Math.ceil(wait / 60);
    throw tooMany(`Too many tries. Wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`, wait);
  }
}

export async function recordAttempt(db: Db, ip: string, account: string, ok: boolean): Promise<void> {
  await db.query(`INSERT INTO login_attempts (ip, account, ok) VALUES ($1, $2, $3)`, [ip, account, ok]);
}
