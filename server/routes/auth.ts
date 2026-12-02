// Signing in: password → (enrol or enter) a code from an authenticator app, or
// a passkey on its own (server/routes/passkeys.ts). The password alone gives a
// partial session that can reach only these routes and ends after ten minutes;
// when the code passes, a new session takes its place (a new token).
//
// Every password and code is checked through the throttle's `guarded`
// (server/auth/throttle.ts): counted before it's checked, wrong codes apart
// from wrong passwords, a known device in its own allowance.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { renderSVG } from 'uqr';
import type { AuthStatus } from '../../shared/api';
import { SESSION_COOKIE } from '../../shared/api';
import type { AppCtx } from '../app';
import { badRequest, clientIp, parse, unauthorized, userAgent } from '../http';
import { DUMMY_HASH, hashPassword, needsRehash, verifyPassword } from '../auth/password';
import { PARTIAL_MINUTES, completeSignIn, createSession, markMfa, sessionMaxAgeSeconds, type SessionRow, type UserRow } from '../auth/sessions';
import { codeFailures, guarded } from '../auth/throttle';
import { deviceOf, knownDevice } from '../auth/device';
import {
  base32Encode, hashRecoveryCode, looksLikeRecoveryCode, matchTotp, newRecoveryCodes, newTotpSecret, otpauthUri,
} from '../auth/totp';
import { requirePartial, requireRecentMfa, requireUser } from '../auth/guard';
import { newBatch, record } from '../activity/record';

const Login = z.object({
  email: z.string().trim().min(1, 'Enter your email.').max(200),
  password: z.string().min(1, 'Enter your password.').max(200),
  /** "Keep me signed in on this device" (on unless unticked) */
  remember: z.boolean().default(true),
});
const Code = z.object({ code: z.string().trim().min(1, 'Enter the code.').max(40) });

export function stageOf(req: FastifyRequest): AuthStatus {
  const a = req.auth;
  if (!a || a.kind !== 'session') return { stage: 'signed_out' };
  if (a.session.mfa_at) return { stage: 'signed_in', email: a.user.email };
  return a.user.totp_enabled_at ? { stage: 'needs_code', email: a.user.email, passkeys: Number(a.user.passkeys ?? 0) > 0 } : { stage: 'needs_enrolment', email: a.user.email };
}

/** The session cookie's name: on HTTPS, __Host- keeps any other site or subdomain from setting it. */
export const sessionCookieName = (secure: boolean) => (secure ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE);

/** `trusted` null: a partial session's cookie, which lasts as long as the partial session. */
export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean, trusted: boolean | null, trustedDays: number) {
  const maxAge = trusted === null ? PARTIAL_MINUTES * 60 : sessionMaxAgeSeconds(trusted, trustedDays);
  void reply.setCookie(sessionCookieName(secure), token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge });
}

/**
 * The authenticator app's secret, or null when it can't be opened: it was sealed under another SESSION_SECRET (it
 * was changed). Then codes from the app can't be checked, but recovery codes and passkeys still sign you in, and
 * Settings → Security sets the app up again (docs/operations.md).
 */
function openTotp(ctx: AppCtx, sealed: string): Buffer | null {
  try {
    return Buffer.from(ctx.seal.unseal(sealed), 'base64');
  } catch {
    console.warn('[auth] the authenticator secret could not be opened (SESSION_SECRET changed?): use a recovery code or a passkey, then set the app up again');
    return null;
  }
}

/** Check a TOTP code (or a recovery code) for a user, consuming it. */
export async function checkSecondFactor(ctx: AppCtx, user: UserRow, code: string): Promise<'totp' | 'recovery' | null> {
  const secret = user.totp_secret_sealed ? openTotp(ctx, user.totp_secret_sealed) : null;
  if (secret) {
    const step = matchTotp(secret, code, ctx.now().getTime(), user.totp_last_step);
    if (step !== null) {
      // only one request can move the step forward, so a code can't be used twice even at once
      const moved = await ctx.db.query(`UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`, [user.id, step]);
      return moved.length ? 'totp' : null;
    }
  }
  if (looksLikeRecoveryCode(code)) {
    const h = hashRecoveryCode(code);
    const used = await ctx.db.query(
      `UPDATE users SET recovery_codes = recovery_codes - $2::text WHERE id = $1 AND recovery_codes ? $2::text RETURNING id`,
      [user.id, h],
    );
    if (used.length) return 'recovery';
  }
  return null;
}

/** A second factor (code or passkey), checked under the limits for this request's device. */
export async function guardedCode<T>(ctx: AppCtx, req: FastifyRequest, user: UserRow, session: SessionRow, check: () => Promise<T | null>): Promise<T | null> {
  const device = session.device_hash ? await knownDevice(ctx.db, user.id, session.device_hash) : null;
  const result = await guarded(ctx.db, { kind: 'code', ip: clientIp(req), account: user.email.toLowerCase(), device }, check);
  if (!result) await warnAboutCodes(ctx, user, session);
  return result;
}

/**
 * Wrong codes: someone may have your password, or a signed-in session. From the third in a day (from any device),
 * one notice (in the app and by push) says so and what to do.
 */
async function warnAboutCodes(ctx: AppCtx, user: UserRow, session: SessionRow): Promise<void> {
  const f = await codeFailures(ctx.db, user.email.toLowerCase());
  if (f.n < 3) return;
  const now = ctx.now().toISOString();
  const where = f.ips.length ? ` (from ${f.ips.join(', ')})` : '';
  await ctx.db.query(
    `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
     VALUES ($1, $2, 'system', false, 'high', $3, $4, '/settings/devices', ARRAY['bell','push'], $5)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [user.id, `system:wrong-codes:${now.slice(0, 10)}`,
      session.mfa_at ? 'Wrong codes were entered on a signed-in device' : 'Someone entered your password but not your code',
      `${f.n} wrong codes in the last day${where}. If it wasn’t you, go to Settings → Devices → Sign out everywhere and turn off access, then change your password.`, now]);
}

/** The second factor passed: a fresh session replaces the partial one, with this browser's cookie. */
export async function finishSignIn(ctx: AppCtx, req: FastifyRequest, reply: FastifyReply, user: UserRow, session: SessionRow): Promise<void> {
  const token = await completeSignIn(ctx.db, session, user.id);
  setSessionCookie(reply, token, ctx.secureCookies(req), session.trusted, user.trusted_days);
}

export function registerAuth(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/auth/status', async (req) => stageOf(req));

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(Login, req.body);
    const ip = clientIp(req), account = body.email.toLowerCase();
    const secure = ctx.secureCookies(req);
    const dev = deviceOf(req, reply, secure);
    const user = await ctx.db.one<{ id: number; password_hash: string; totp_enabled_at: string | null; disabled_at: string | null; trusted_days: number }>(
      `SELECT id, password_hash, totp_enabled_at, disabled_at, trusted_days FROM users WHERE lower(email) = $1`, [account]);
    const device = await knownDevice(ctx.db, user?.id, dev.hash);
    // always spend the same work, so timing doesn't reveal whether the email exists
    const ok = await guarded(ctx.db, { kind: 'password', ip, account, device }, async () =>
      (await verifyPassword(body.password, user?.password_hash ?? DUMMY_HASH)) && !!user && !user.disabled_at);
    if (!ok || !user) throw unauthorized('That email and password don’t match.', 'bad_credentials');
    if (needsRehash(user.password_hash)) await ctx.db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, await hashPassword(body.password)]);
    const token = await createSession(ctx.db, user.id, { ip, userAgent: userAgent(req), trusted: body.remember, deviceHash: dev.hash });
    setSessionCookie(reply, token, secure, null, user.trusted_days);
    return { stage: user.totp_enabled_at ? 'needs_code' : 'needs_enrolment' } satisfies AuthStatus;
  });

  app.post('/api/auth/verify', async (req, reply) => {
    const { user, session } = requirePartial(req);
    if (!user.totp_enabled_at) throw badRequest('Set up two-step verification first.');
    const { code } = parse(Code, req.body);
    const kind = await guardedCode(ctx, req, user, session, () => checkSecondFactor(ctx, user, code));
    if (!kind) throw badRequest('That code didn’t work. Use the newest code from your app, or a recovery code.', { code: 'That code didn’t work.' });
    await finishSignIn(ctx, req, reply, user, session);
    if (kind === 'recovery') {
      await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'recovery_code_used' });
    }
    return { stage: 'signed_in', usedRecoveryCode: kind === 'recovery' };
  });

  app.post('/api/auth/enrol/start', async (req) => {
    const { user } = requirePartial(req);
    if (user.totp_enabled_at) throw badRequest('Two-step verification is already set up.');
    const secret = newTotpSecret();
    await ctx.db.query(`UPDATE users SET totp_pending_sealed = $2 WHERE id = $1`, [user.id, ctx.seal.seal(secret.toString('base64'))]);
    const uri = otpauthUri(secret, user.email);
    return { secret: base32Encode(secret).replace(/(.{4})/g, '$1 ').trim(), uri, qrSvg: renderSVG(uri, { border: 2 }) };
  });

  // Moving to a new authenticator app (a new phone, or the old secret can't be opened after SESSION_SECRET changed):
  // with a second factor just given, a new secret replaces the old once a code from it matches. Recovery codes and
  // passkeys stay; the change is announced, like a new passkey.
  app.post('/api/me/authenticator/start', async (req) => {
    const { user } = requireRecentMfa(req);
    const secret = newTotpSecret();
    await ctx.db.query(`UPDATE users SET totp_pending_sealed = $2 WHERE id = $1`, [user.id, ctx.seal.seal(secret.toString('base64'))]);
    const uri = otpauthUri(secret, user.email);
    return { secret: base32Encode(secret).replace(/(.{4})/g, '$1 ').trim(), uri, qrSvg: renderSVG(uri, { border: 2 }) };
  });

  app.post('/api/me/authenticator/confirm', async (req) => {
    const { user } = requireRecentMfa(req);
    if (!user.totp_pending_sealed) throw badRequest('Start again: choose Move to a new authenticator app.');
    const { code } = parse(Code, req.body);
    const secret = Buffer.from(ctx.seal.unseal(user.totp_pending_sealed), 'base64');
    const step = matchTotp(secret, code, ctx.now().getTime(), null);
    if (step === null) {
      throw badRequest('That code didn’t match. Check your phone’s clock is set automatically, and enter the newest code.', { code: 'That code didn’t match.' });
    }
    const now = ctx.now().toISOString();
    await ctx.db.tx(async (t) => {
      await t.query(`UPDATE users SET totp_secret_sealed = totp_pending_sealed, totp_pending_sealed = NULL, totp_last_step = $2 WHERE id = $1 AND totp_pending_sealed IS NOT NULL`, [user.id, step]);
      await record(t, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'authenticator_moved' });
      await t.query(
        `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
         VALUES ($1, $2, 'system', false, 'high', 'Your authenticator app changed', $3, '/settings/security', ARRAY['bell','push'], $4) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [user.id, `system:authenticator-moved:${now}`, 'Codes now come from the app you just set up; the old one’s codes no longer work. If that wasn’t you, go to Settings → Devices → Sign out everywhere and turn off access.', now]);
    });
    return { ok: true };
  });

  app.post('/api/auth/enrol/confirm', async (req, reply) => {
    const { user, session } = requirePartial(req);
    if (user.totp_enabled_at) throw badRequest('Two-step verification is already set up.');
    if (!user.totp_pending_sealed) throw badRequest('Start setting up two-step verification first.');
    const { code } = parse(Code, req.body);
    const secret = Buffer.from(ctx.seal.unseal(user.totp_pending_sealed), 'base64');
    const step = await guardedCode(ctx, req, user, session, async () => matchTotp(secret, code, ctx.now().getTime(), null));
    if (step === null) {
      throw badRequest('That code didn’t match. Check your phone’s clock is set automatically, and enter the newest code.', { code: 'That code didn’t match.' });
    }
    const codes = newRecoveryCodes();
    await ctx.db.tx(async (t) => {
      await t.query(
        `UPDATE users SET totp_secret_sealed = totp_pending_sealed, totp_pending_sealed = NULL, totp_enabled_at = now(),
                          totp_last_step = $2, recovery_codes = $3 WHERE id = $1`,
        [user.id, step, JSON.stringify(codes.map(hashRecoveryCode))],
      );
      await record(t, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'two_step_enabled' });
    });
    await finishSignIn(ctx, req, reply, user, session);
    return { stage: 'signed_in', recoveryCodes: codes };
  });

  // Confirm it's you again before sensitive actions (downloads, restores, new tokens).
  app.post('/api/auth/reauth', async (req) => {
    const { user, session } = requireUser(req);
    const { code } = parse(Code, req.body);
    if (!(await guardedCode(ctx, req, user, session, () => checkSecondFactor(ctx, user, code)))) {
      throw badRequest('That code didn’t work.', { code: 'That code didn’t work.' });
    }
    await markMfa(ctx.db, session.id);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const a = req.auth;
    if (a?.kind === 'session') {
      await ctx.db.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [a.session.id]);
      // this device's push stops with it
      await ctx.db.query(`UPDATE push_subscriptions SET disabled_at = now(), disabled_reason = 'signed out' WHERE session_id = $1 AND disabled_at IS NULL`, [a.session.id]);
    }
    void reply.clearCookie(sessionCookieName(ctx.secureCookies(req)), { path: '/' });
    return { stage: 'signed_out' } satisfies AuthStatus;
  });
}
