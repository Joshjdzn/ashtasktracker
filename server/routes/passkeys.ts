// Passkeys (R14, server/auth/passkeys.ts): add (with a recent code), list,
// rename, remove (with a recent code); sign in with one; or use one instead of
// a code, at the code step or to confirm it's you before something sensitive.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { AppCtx } from '../app';
import { badRequest, clientIp, notFound, parse, unauthorized, userAgent } from '../http';
import { requirePartial, requireRecentMfa, requireUser } from '../auth/guard';
import { authenticate, authenticationOptions, listPasskeys, openChallenge, register, registrationOptions, relyingParty } from '../auth/passkeys';
import { guarded } from '../auth/throttle';
import { deviceOf, knownDevice, knownDeviceAny } from '../auth/device';
import { createSession, markMfa } from '../auth/sessions';
import { checkSecondFactor, finishSignIn, guardedCode, setSessionCookie } from './auth';
import { newBatch, record } from '../activity/record';
import { deviceName } from '../../shared/devices';

const Name = z.string().trim().min(1, 'Give it a name.').max(80);
// the browser's response, as SimpleWebAuthn reads it (its own checks follow)
const Response = z.object({ id: z.string().min(1).max(1400), rawId: z.string().max(1400), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) }).passthrough();

export function registerPasskeys(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/passkeys', async (req) => {
    const { user } = requireUser(req);
    return { passkeys: await listPasskeys(ctx.db, user.id) };
  });

  // adding one needs a code typed for it (an authenticator or recovery code), not just a recent sign-in: a stolen
  // session can't add a passkey of its own, which would outlast the session
  app.post('/api/passkeys/options', async (req) => {
    const { user, session } = requireUser(req);
    const { code } = parse(z.object({ code: z.string().trim().min(1, 'Enter a code from your authenticator app.').max(40) }), req.body);
    if (!(await guardedCode(ctx, req, user, session, () => checkSecondFactor(ctx, user, code)))) throw badRequest('That code didn’t work.', { code: 'That code didn’t work.' });
    await markMfa(ctx.db, session.id);
    return registrationOptions(ctx.db, ctx.config, relyingParty(ctx.config, req), user, session.id);
  });

  app.post('/api/passkeys', async (req) => {
    const { user, session } = requireRecentMfa(req);
    const b = parse(z.object({ response: Response, name: Name.optional() }), req.body);
    const name = b.name ?? `Passkey on ${deviceName(userAgent(req))}`;
    const passkeys = await register(ctx.db, relyingParty(ctx.config, req), user.id, session.id, b.response as unknown as RegistrationResponseJSON, name);
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'passkey_added', after: { name } });
    // every new passkey is announced (in the app and by push), so one you didn't add can't go unnoticed
    const now = ctx.now().toISOString();
    await ctx.db.query(
      `INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
       VALUES ($1, $2, 'system', false, 'high', 'A passkey was added', $3, '/settings/security', ARRAY['bell','push'], $4) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
      [user.id, `system:passkey-added:${passkeys.at(-1)?.id ?? now}`, `“${name}” can now sign in to your account. If that wasn’t you, go to Settings → Devices → Sign out everywhere and turn off access.`, now]);
    return { passkeys };
  });

  app.patch('/api/passkeys/:id', async (req) => {
    const { user } = requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }), req.params);
    const { name } = parse(z.object({ name: Name }), req.body);
    const rows = await ctx.db.query(`UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id`, [id, user.id, name]);
    if (!rows.length) throw notFound('That passkey');
    return { passkeys: await listPasskeys(ctx.db, user.id) };
  });

  app.delete('/api/passkeys/:id', async (req) => {
    const { user } = requireRecentMfa(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }), req.params);
    const rows = await ctx.db.query<{ name: string }>(`DELETE FROM passkeys WHERE id = $1 AND user_id = $2 RETURNING name`, [id, user.id]);
    if (!rows.length) throw notFound('That passkey');
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'account', entityId: user.id, action: 'passkey_removed', after: { name: rows[0]!.name } });
    return { passkeys: await listPasskeys(ctx.db, user.id) };
  });

  // Signing in (no session) or confirming it's you (a session: at the code step, or before something sensitive).
  app.post('/api/auth/passkey/options', async (req) => {
    const { purpose } = parse(z.object({ purpose: z.enum(['login', 'confirm']) }), req.body);
    if (purpose === 'login') return authenticationOptions(ctx.db, relyingParty(ctx.config, req), null, clientIp(req));
    const { user, session } = requirePartial(req);
    return authenticationOptions(ctx.db, relyingParty(ctx.config, req), { userId: user.id, sessionId: session.id });
  });

  app.post('/api/auth/passkey', async (req, reply) => {
    const b = parse(z.object({ purpose: z.enum(['login', 'confirm']), response: Response, remember: z.boolean().default(true) }), req.body);
    const rp = relyingParty(ctx.config, req);
    const response = b.response as unknown as AuthenticationResponseJSON;
    const ip = clientIp(req);
    if (b.purpose === 'confirm') {
      const { user, session } = requirePartial(req);
      const device = session.device_hash ? await knownDevice(ctx.db, user.id, session.device_hash) : null;
      const ok = await guarded(ctx.db, { kind: 'passkey', ip, account: user.email.toLowerCase(), device }, () => authenticate(ctx.db, rp, response, { userId: user.id, sessionId: session.id }));
      if (!ok) throw badRequest('That passkey didn’t work here. Try again, or use a code from your authenticator app.');
      // at the code step this finishes signing in (a new session); signed in already, it confirms it's you
      if (session.mfa_at) await markMfa(ctx.db, session.id);
      else await finishSignIn(ctx, req, reply, user, session);
      return { stage: 'signed_in' };
    }
    const secure = ctx.secureCookies(req);
    const dev = deviceOf(req, reply, secure);
    // an answer to no challenge of ours (or a used or expired one) is refused before anything is counted, so junk
    // can't use up the allowance; a device you've signed in on has its own
    if (!(await openChallenge(ctx.db, response))) throw unauthorized('That passkey request has expired. Try again.', 'bad_passkey');
    const device = await knownDeviceAny(ctx.db, dev.hash);
    const ok = await guarded(ctx.db, { kind: 'passkey', ip, account: '', device }, () => authenticate(ctx.db, rp, response, null));
    if (!ok) throw unauthorized('That passkey didn’t work here. It may have been removed: sign in with your password instead.', 'bad_passkey');
    const user = await ctx.db.one<{ id: number; disabled_at: string | null; trusted_days: number }>(`SELECT id, disabled_at, trusted_days FROM users WHERE id = $1`, [ok.userId]);
    if (!user || user.disabled_at) throw unauthorized('That passkey didn’t work here.', 'bad_passkey');
    // a passkey with user verification is both factors: a complete session at once
    const token = await createSession(ctx.db, user.id, { ip, userAgent: userAgent(req), trusted: b.remember, deviceHash: dev.hash }, true);
    setSessionCookie(reply, token, secure, b.remember, user.trusted_days);
    return { stage: 'signed_in' };
  });
}
