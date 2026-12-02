// Passwords: scrypt (N=2^15, r=8, p=3: one of OWASP's settings equivalent to
// N=2^17, using 32 MiB of memory) with a random salt, compared in constant time.
// Stored as "scrypt$15$8$3$<salt>$<hash>", so older hashes (p=1) still verify
// and are upgraded at the next sign-in (needsRehash).

import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const LOG_N = 15, R = 8, P = 3, KEYLEN = 64;
const MAXMEM = 128 * R * (1 << LOG_N) * 2;

function scrypt(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFKC'), salt, KEYLEN, { N: 1 << logN, r, p, maxmem: Math.max(MAXMEM, 128 * r * (1 << logN) * 2) },
      (err, key) => (err ? reject(err) : resolve(key))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, LOG_N, R, P);
  return ['scrypt', LOG_N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** A hash made with weaker settings than today's: hash the password again once it's been checked. */
export function needsRehash(stored: string): boolean {
  const [kind, n, r, p] = stored.split('$');
  return kind !== 'scrypt' || Number(n) < LOG_N || Number(r) < R || Number(p) < P;
}

/** The same work as checking a real password, for an email that has none (so timing doesn't tell). */
export const DUMMY_HASH = ['scrypt', LOG_N, R, P, 'AAAAAAAAAAAAAAAAAAAAAA==', 'AAAA'].join('$');

/** Why a new password isn't acceptable, or null when it is. */
export function passwordProblem(password: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 200) return 'Use at most 200 characters.';
  if (/^(.)\1+$/.test(password)) return "That's one character repeated. Choose something harder to guess.";
  return null;
}
