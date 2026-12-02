// You: the bootstrap the app opens with, profile and time settings (undoable),
// password, recovery codes, signed-in devices, and Undo.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Bootstrap, Me } from '../../shared/api';
import { isWallTime } from '../../shared/time/civil';
import { isValidZone } from '../../shared/time/zone';
import { logicalDate } from '../../shared/time/logicalday';
import type { AppCtx } from '../app';
import { badRequest, clientIp, notFound, parse } from '../http';
import { requireRecentMfa, requireUser } from '../auth/guard';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/password';
import { TRUSTED_DAY_CHOICES, listSessions, revokeOtherSessions, revokeSession, setTrustedDays, type UserRow } from '../auth/sessions';
import { hashRecoveryCode, newRecoveryCodes } from '../auth/totp';
import { checkSecondFactor, guardedCode } from './auth';
import { guarded } from '../auth/throttle';
import { knownDevice } from '../auth/device';
import { lockDown } from '../auth/lockdown';
import { diff, newBatch, record } from '../activity/record';
import { undoBatch } from '../activity/undo';
import { reresolveFloating } from '../routines/engine';
import { outboxKey, unsealEntries } from '../outbox';

export function toMe(u: UserRow): Me {
  return {
    id: u.id, email: u.email, displayName: u.display_name, homeTz: u.home_tz, currentTz: u.current_tz,
    dayRollover: u.day_rollover, weekStart: u.week_start, totpEnabled: !!u.totp_enabled_at,
    recoveryCodesLeft: Array.isArray(u.recovery_codes) ? u.recovery_codes.length : 0, trustedDays: u.trusted_days, passkeys: Number(u.passkeys ?? 0),
  };
}

const Profile = z.object({
  displayName: z.string().trim().max(80).optional(),
  currentTz: z.string().refine(isValidZone, 'Choose a time zone from the list.').optional(),
  homeTz: z.string().refine(isValidZone, 'Choose a time zone from the list.').optional(),
  dayRollover: z.string().refine(isWallTime, 'Use a time like 04:00.').refine((t) => t <= '06:00', 'Choose a time between midnight and 6 AM.').optional(),
  weekStart: z.number().int().min(0).max(6).optional(),
}).strict();

const Password = z.object({ current: z.string().min(1, 'Enter your current password.').max(200), next: z.string().max(200), code: z.string().trim().min(1, 'Enter a code.').max(40) });

export function registerMe(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/bootstrap', async (req) => {
    const { user } = requireUser(req);
    const now = ctx.now();
    const { publicKey } = await outboxKey(ctx.db, ctx.config, user.id);
    return { me: toMe(user), outboxKey: publicKey, today: logicalDate(now, user.current_tz, user.day_rollover), serverTime: now.toISOString(), version: ctx.config.version } satisfies Bootstrap;
  });

  // Changes sealed on a device when the server signed it out: opened only for the same account, and handed back to send.
  app.post('/api/outbox/unseal', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const { user } = requireUser(req);
    const { blobs } = parse(z.object({ blobs: z.array(z.object({ v: z.literal(1), n: z.number().int().min(0).max(10000), epk: z.string().max(200), iv: z.string().max(40), ct: z.string().max(8_000_000) })).max(50) }), req.body);
    const { privateKey } = await outboxKey(ctx.db, ctx.config, user.id);
    const entries: unknown[][] = [];
    let failed = 0;
    for (const b of blobs) {
      try { entries.push(unsealEntries(privateKey, b)); } catch { entries.push([]); failed++; }
    }
    return { entries, failed };
  });

  app.patch('/api/me/profile', async (req) => {
    const { user } = requireUser(req);
    const body = parse(Profile, req.body);
    const current = { display_name: user.display_name, current_tz: user.current_tz, home_tz: user.home_tz, day_rollover: user.day_rollover, week_start: user.week_start };
    const change = diff(current, {
      display_name: body.displayName, current_tz: body.currentTz, home_tz: body.homeTz, day_rollover: body.dayRollover, week_start: body.weekStart,
    });
    if (!change) return { me: toMe(user), batchId: null };
    const batchId = newBatch();
    const names = Object.keys(change.after);
    await ctx.db.tx(async (t) => {
      await t.query(`UPDATE users SET ${names.map((n, i) => `${n} = $${i + 2}`).join(', ')} WHERE id = $1`, [user.id, ...names.map((n) => change.after[n])]);
      await record(t, { userId: user.id, actor: 'me', batchId, entity: 'profile', entityId: user.id, action: 'updated', before: change.before, after: change.after });
    });
    const fresh = { ...user, ...change.after } as UserRow;
    // you moved: floating routines follow you; history stays where it happened
    if ('current_tz' in change.after) await reresolveFloating(ctx.db, user.id, ctx.now());
    return { me: toMe(fresh), batchId };
  });

  // How long trusted devices stay signed in. Making it longer is a security
  // change, so it asks for a code; making it shorter never does, and it
  // shortens every trusted session straight away. Recorded, not undoable.
  app.put('/api/me/trusted-days', async (req) => {
    const { user } = requireUser(req);
    const { days } = parse(z.object({ days: z.union([z.literal(TRUSTED_DAY_CHOICES[0]), z.literal(TRUSTED_DAY_CHOICES[1])], { error: 'Choose 90 days or a year.' }) }), req.body);
    if (days === user.trusted_days) return { me: toMe(user) };
    if (days > user.trusted_days) requireRecentMfa(req);
    await ctx.db.tx(async (t) => {
      await setTrustedDays(t, user.id, days);
      await record(t, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'security', entityId: user.id, action: 'updated', before: { trusted_days: user.trusted_days }, after: { trusted_days: days } });
    });
    return { me: toMe({ ...user, trusted_days: days }) };
  });

  app.post('/api/undo/:batchId', async (req) => {
    const { user } = requireUser(req);
    const { batchId } = parse(z.object({ batchId: z.uuid() }), req.params);
    return undoBatch(ctx.db, user.id, batchId);
  });

  app.post('/api/me/password', async (req) => {
    const { user, session } = requireUser(req);
    const body = parse(Password, req.body);
    const problem = passwordProblem(body.next);
    if (problem) throw badRequest(problem, { next: problem });
    // both checks count against the same limits as signing in (a stolen session can't guess here instead)
    const device = session.device_hash ? await knownDevice(ctx.db, user.id, session.device_hash) : null;
    const current = await guarded(ctx.db, { kind: 'password', ip: clientIp(req), account: user.email.toLowerCase(), device }, () => verifyPassword(body.current, user.password_hash));
    if (!current) throw badRequest('Your current password isn’t right.', { current: 'That isn’t your current password.' });
    if (!(await guardedCode(ctx, req, user, session, () => checkSecondFactor(ctx, user, body.code)))) throw badRequest('That code didn’t work.', { code: 'That code didn’t work.' });
    const hash = await hashPassword(body.next);
    let signedOut = 0;
    await ctx.db.tx(async (t) => {
      await t.query(`UPDATE users SET password_hash = $2, password_changed_at = now() WHERE id = $1`, [user.id, hash]);
      signedOut = await revokeOtherSessions(t, user.id, session.id);
      await record(t, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'password_changed' });
    });
    return { ok: true, signedOut };
  });

  app.post('/api/me/recovery-codes', async (req) => {
    const { user } = requireRecentMfa(req);
    const codes = newRecoveryCodes();
    await ctx.db.query(`UPDATE users SET recovery_codes = $2 WHERE id = $1`, [user.id, JSON.stringify(codes.map(hashRecoveryCode))]);
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'recovery_codes_replaced' });
    return { recoveryCodes: codes };
  });

  app.get('/api/sessions', async (req) => {
    const { user, session } = requireUser(req);
    return { sessions: await listSessions(ctx.db, user.id, session.id) };
  });

  app.delete('/api/sessions/:id', async (req) => {
    const { user } = requireUser(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    if (!(await revokeSession(ctx.db, user.id, id))) throw notFound('That device');
    return { ok: true };
  });

  app.post('/api/sessions/revoke-others', async (req) => {
    const { user, session } = requireUser(req);
    return { signedOut: await revokeOtherSessions(ctx.db, user.id, session.id) };
  });

  // a lost device, or someone may have your password: every other session, token, the feed and Discord, at once
  app.post('/api/me/lockdown', async (req) => {
    const { user, session } = requireRecentMfa(req);
    return lockDown(ctx.db, user.id, session.id, { passkeys: true });
  });
}
