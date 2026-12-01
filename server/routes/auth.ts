// Signing in: password → (enrol or enter) a code from an authenticator app.
// The password alone gives a partial session that can reach only these routes.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { renderSVG } from 'uqr';
import type { AuthStatus } from '../../shared/api';
import { SESSION_COOKIE } from '../../shared/api';
import type { AppCtx } from '../app';
import { badRequest, clientIp, parse, unauthorized, userAgent } from '../http';
import { verifyPassword } from '../auth/password';
import { createSession, markMfa, sessionMaxAgeSeconds, type UserRow } from '../auth/sessions';
import { checkThrottle, recordAttempt } from '../auth/throttle';
import {
  base32Encode, hashRecoveryCode, looksLikeRecoveryCode, matchTotp, newRecoveryCodes, newTotpSecret, otpauthUri,
} from '../auth/totp';
import { requirePartial, requireUser } from '../auth/guard';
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
  return { stage: a.user.totp_enabled_at ? 'needs_code' : 'needs_enrolment', email: a.user.email };
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean, trusted: boolean, trustedDays: number) {
  void reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: sessionMaxAgeSeconds(trusted, trustedDays) });
}

/** Check a TOTP code (or a recovery code) for a user, consuming it. */
export async function checkSecondFactor(ctx: AppCtx, user: UserRow, code: string): Promise<'totp' | 'recovery' | null> {
  if (user.totp_secret_sealed) {
    const secret = Buffer.from(ctx.seal.unseal(user.totp_secret_sealed), 'base64');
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

export function registerAuth(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/auth/status', async (req) => stageOf(req));

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(Login, req.body);
    const ip = clientIp(req), account = body.email.toLowerCase();
    await checkThrottle(ctx.db, ip, account);
    const user = await ctx.db.one<{ id: number; password_hash: string; totp_enabled_at: string | null; disabled_at: string | null; trusted_days: number }>(
      `SELECT id, password_hash, totp_enabled_at, disabled_at, trusted_days FROM users WHERE lower(email) = $1`, [account]);
    // always spend the same work, so timing doesn't reveal whether the email exists
    const ok = await verifyPassword(body.password, user?.password_hash ?? 'scrypt$15$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
    if (!user || !ok || user.disabled_at) {
      await recordAttempt(ctx.db, ip, account, false);
      throw unauthorized('That email and password don’t match.', 'bad_credentials');
    }
    await recordAttempt(ctx.db, ip, account, true);
    const token = await createSession(ctx.db, user.id, { ip, userAgent: userAgent(req), trusted: body.remember });
    setSessionCookie(reply, token, ctx.secureCookies(req), body.remember, user.trusted_days);
    return { stage: user.totp_enabled_at ? 'needs_code' : 'needs_enrolment' } satisfies AuthStatus;
  });

  app.post('/api/auth/verify', async (req) => {
    const { user, session } = requirePartial(req);
    if (!user.totp_enabled_at) throw badRequest('Set up two-step verification first.');
    const { code } = parse(Code, req.body);
    const ip = clientIp(req), account = user.email.toLowerCase();
    await checkThrottle(ctx.db, ip, account);
    const kind = await checkSecondFactor(ctx, user, code);
    if (!kind) {
      await recordAttempt(ctx.db, ip, account, false);
      throw badRequest('That code didn’t work. Use the newest code from your app, or a recovery code.', { code: 'That code didn’t work.' });
    }
    await recordAttempt(ctx.db, ip, account, true);
    await markMfa(ctx.db, session.id);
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

  app.post('/api/auth/enrol/confirm', async (req) => {
    const { user, session } = requirePartial(req);
    if (user.totp_enabled_at) throw badRequest('Two-step verification is already set up.');
    if (!user.totp_pending_sealed) throw badRequest('Start setting up two-step verification first.');
    const { code } = parse(Code, req.body);
    const ip = clientIp(req), account = user.email.toLowerCase();
    await checkThrottle(ctx.db, ip, account);
    const secret = Buffer.from(ctx.seal.unseal(user.totp_pending_sealed), 'base64');
    const step = matchTotp(secret, code, ctx.now().getTime(), null);
    if (step === null) {
      await recordAttempt(ctx.db, ip, account, false);
      throw badRequest('That code didn’t match. Check your phone’s clock is set automatically, and enter the newest code.', { code: 'That code didn’t match.' });
    }
    const codes = newRecoveryCodes();
    await ctx.db.tx(async (t) => {
      await t.query(
        `UPDATE users SET totp_secret_sealed = totp_pending_sealed, totp_pending_sealed = NULL, totp_enabled_at = now(),
                          totp_last_step = $2, recovery_codes = $3 WHERE id = $1`,
        [user.id, step, JSON.stringify(codes.map(hashRecoveryCode))],
      );
      await markMfa(t, session.id);
      await record(t, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'two_step_enabled' });
    });
    await recordAttempt(ctx.db, ip, account, true);
    return { stage: 'signed_in', recoveryCodes: codes };
  });

  // Confirm it's you again before sensitive actions (downloads, restores, new tokens).
  app.post('/api/auth/reauth', async (req) => {
    const { user, session } = requireUser(req);
    const { code } = parse(Code, req.body);
    const ip = clientIp(req), account = user.email.toLowerCase();
    await checkThrottle(ctx.db, ip, account);
    if (!(await checkSecondFactor(ctx, user, code))) {
      await recordAttempt(ctx.db, ip, account, false);
      throw badRequest('That code didn’t work.', { code: 'That code didn’t work.' });
    }
    await recordAttempt(ctx.db, ip, account, true);
    await markMfa(ctx.db, session.id);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const a = req.auth;
    if (a?.kind === 'session') await ctx.db.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1`, [a.session.id]);
    void reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { stage: 'signed_out' } satisfies AuthStatus;
  });
}
