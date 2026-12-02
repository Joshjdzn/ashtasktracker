// Passkeys (R14), through SimpleWebAuthn, an established WebAuthn library: it
// checks every signature, the origin, the relying party, user verification and
// the signature counter. What's ours:
//
//   · challenges: each one random, stored, good for CHALLENGE_MINUTES, used
//     once (taken atomically before the response is checked), and bound to its
//     purpose (and, to confirm or register, to the account and session that
//     asked), so a response can't be replayed or carried to another account;
//   · the relying party: your PUBLIC_URL's host and origin (in development, the
//     address the request came to);
//   · user verification is required: a passkey is something you have and
//     something you are or know, so on its own it signs you in with both
//     factors. Your password, authenticator app and recovery codes stay.
//
// Passkeys are credentials: never in a backup or an export.

import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { badRequest, tooMany } from '../http';
import type { PasskeyInfo } from '../../shared/api';

export const CHALLENGE_MINUTES = 5;
/** Sign-in challenges anyone can ask for per minute: from one address, and across the whole server (they're stored). */
export const OPEN_CHALLENGES_PER_ADDRESS = 10;
export const OPEN_CHALLENGES_PER_MINUTE = 600;
export type ChallengePurpose = 'register' | 'login' | 'confirm';

export interface Rp { id: string; origin: string; name: string }

/** The relying party: PUBLIC_URL's host (in development, the address the request came to). */
export function relyingParty(config: Config, req: FastifyRequest): Rp {
  if (config.publicUrl) {
    const u = new URL(config.publicUrl);
    return { id: u.hostname, origin: u.origin, name: 'Ash Tasks' };
  }
  if (config.production) throw badRequest('Passkeys need PUBLIC_URL set to your https address.');
  const host = String(req.headers.host ?? 'localhost');
  return { id: host.replace(/:\d+$/, ''), origin: `${req.protocol}://${host}`, name: 'Ash Tasks' };
}

async function saveChallenge(db: Db, challenge: string, purpose: ChallengePurpose, userId: number | null, sessionId: string | null, ip = ''): Promise<void> {
  await db.query(
    `INSERT INTO webauthn_challenges (challenge, purpose, user_id, session_id, expires_at, ip) VALUES ($1, $2, $3, $4, now() + make_interval(mins => ${CHALLENGE_MINUTES}), $5)`,
    [challenge, purpose, userId, sessionId, ip]);
}

/** Whether a sign-in answer is to a challenge this server issued and nobody has used: checked before anything is counted. */
export async function openChallenge(db: Db, response: { response?: { clientDataJSON?: unknown } }): Promise<boolean> {
  const challenge = challengeOf(response);
  if (!challenge) return false;
  return !!(await db.one(`SELECT 1 FROM webauthn_challenges WHERE challenge = $1 AND purpose = 'login' AND used_at IS NULL AND expires_at > now()`, [challenge]));
}

/** The challenge a response answers (from its clientDataJSON), or null if it can't be read. */
export function challengeOf(response: { response?: { clientDataJSON?: unknown } }): string | null {
  try {
    const data = JSON.parse(Buffer.from(String(response.response?.clientDataJSON ?? ''), 'base64url').toString('utf8')) as { challenge?: unknown };
    return typeof data.challenge === 'string' && /^[A-Za-z0-9_-]{32,200}$/.test(data.challenge) ? data.challenge : null;
  } catch {
    return null;
  }
}

/** Take a challenge: only once, only before it expires, only for its purpose (and its account and session). */
export async function takeChallenge(db: Db, challenge: string, purpose: ChallengePurpose, who: { userId: number; sessionId: string } | null): Promise<boolean> {
  const rows = await db.query(
    `UPDATE webauthn_challenges SET used_at = now()
      WHERE challenge = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
        AND ($3::bigint IS NULL OR (user_id = $3 AND session_id = $4::uuid)) RETURNING challenge`,
    [challenge, purpose, who?.userId ?? null, who?.sessionId ?? null]);
  return rows.length === 1;
}

/** A stable handle for the account inside passkeys (not the email, not the id). */
const userHandle = (config: Config, userId: number) => new Uint8Array(createHash('sha256').update(`${config.sessionSecret}:passkey-user:${userId}`).digest().subarray(0, 16));

interface PasskeyRow { id: number; user_id: number; credential_id: string; public_key: Buffer | Uint8Array; counter: number; transports: string[]; name: string; created_at: string; last_used_at: string | null; device_type: string; backed_up: boolean }

export async function listPasskeys(db: Db, userId: number): Promise<PasskeyInfo[]> {
  const rows = await db.query<PasskeyRow>(`SELECT * FROM passkeys WHERE user_id = $1 ORDER BY created_at`, [userId]);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, synced: r.device_type === 'multiDevice', backedUp: r.backed_up }));
}

export async function registrationOptions(db: Db, config: Config, rp: Rp, user: { id: number; email: string; display_name: string }, sessionId: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const existing = await db.query<{ credential_id: string; transports: string[] }>(`SELECT credential_id, transports FROM passkeys WHERE user_id = $1`, [user.id]);
  const options = await generateRegistrationOptions({
    rpName: rp.name, rpID: rp.id, userName: user.email, userDisplayName: user.display_name || user.email, userID: userHandle(config, user.id),
    attestationType: 'none', timeout: CHALLENGE_MINUTES * 60_000,
    // the same authenticator isn't added twice
    excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    supportedAlgorithmIDs: [-7, -257],
  });
  await saveChallenge(db, options.challenge, 'register', user.id, sessionId);
  return options;
}

/** Check a new passkey and keep it. Throws a plain 400 when it can't be used. */
export async function register(db: Db, rp: Rp, userId: number, sessionId: string, response: RegistrationResponseJSON, name: string): Promise<PasskeyInfo[]> {
  const challenge = challengeOf(response);
  if (!challenge || !(await takeChallenge(db, challenge, 'register', { userId, sessionId }))) throw badRequest('That passkey request has expired or was already used. Try adding it again.');
  let v: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    v = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true });
  } catch {
    throw badRequest('That passkey couldn’t be checked. Try again.');
  }
  if (!v.verified) throw badRequest('That passkey couldn’t be checked. Try again.');
  const c = v.registrationInfo.credential;
  const added = await db.query(
    `INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, aaguid, name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (credential_id) DO NOTHING RETURNING id`,
    [userId, c.id, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports ?? []), v.registrationInfo.credentialDeviceType, v.registrationInfo.credentialBackedUp, v.registrationInfo.aaguid, name]);
  if (!added.length) throw badRequest('That passkey is already added.');
  return listPasskeys(db, userId);
}

/** Options to sign in (anyone; the passkey says whose it is) or to confirm it's you (this account's passkeys only). */
export async function authenticationOptions(db: Db, rp: Rp, who: { userId: number; sessionId: string } | null, ip = ''): Promise<PublicKeyCredentialRequestOptionsJSON> {
  if (!who) {
    const recent = await db.one<{ all: number; here: number }>(
      `SELECT count(*)::int AS all, count(*) FILTER (WHERE ip = $1)::int AS here FROM webauthn_challenges WHERE purpose = 'login' AND created_at > now() - interval '1 minute'`, [ip]);
    if ((recent?.here ?? 0) >= OPEN_CHALLENGES_PER_ADDRESS || (recent?.all ?? 0) >= OPEN_CHALLENGES_PER_MINUTE) throw tooMany('Too many tries. Wait a minute and try again.', 60);
  }
  const mine = who ? await db.query<{ credential_id: string; transports: string[] }>(`SELECT credential_id, transports FROM passkeys WHERE user_id = $1`, [who.userId]) : [];
  if (who && !mine.length) throw badRequest('You haven’t added a passkey yet. Use a code from your authenticator app.');
  const options = await generateAuthenticationOptions({
    rpID: rp.id, userVerification: 'required', timeout: CHALLENGE_MINUTES * 60_000,
    allowCredentials: mine.map((c) => ({ id: c.credential_id, transports: c.transports })),
  });
  await saveChallenge(db, options.challenge, who ? 'confirm' : 'login', who?.userId ?? null, who?.sessionId ?? null, ip);
  return options;
}

export interface PasskeyCheck { userId: number; passkeyId: number }

/**
 * Check a passkey's answer: the challenge taken (once, for its purpose, its account and session), the passkey
 * known (and this account's, to confirm), the signature, origin, relying party, user verification and counter.
 * Null when it doesn't check out.
 */
export async function authenticate(db: Db, rp: Rp, response: AuthenticationResponseJSON, who: { userId: number; sessionId: string } | null): Promise<PasskeyCheck | null> {
  const challenge = challengeOf(response);
  if (!challenge) return null;
  const pk = await db.one<PasskeyRow>(`SELECT * FROM passkeys WHERE credential_id = $1`, [String(response.id ?? '')]);
  if (!(await takeChallenge(db, challenge, who ? 'confirm' : 'login', who))) return null;
  if (!pk || (who && Number(pk.user_id) !== who.userId)) return null;
  try {
    const v = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true,
      credential: { id: pk.credential_id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports },
    });
    if (!v.verified) return null;
    // the counter only moves forward (a cloned authenticator would fall behind; the library refuses one that does)
    await db.query(`UPDATE passkeys SET counter = greatest(counter, $2), last_used_at = now(), backed_up = $3 WHERE id = $1`,
      [pk.id, v.authenticationInfo.newCounter, v.authenticationInfo.credentialBackedUp]);
    return { userId: Number(pk.user_id), passkeyId: Number(pk.id) };
  } catch {
    return null;
  }
}
