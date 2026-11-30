// Who is calling, and what they may reach. app.ts resolves `req.auth` once per
// request (from the session cookie or a Bearer token); every route then calls
// one of these guards first. A route without a guard must be on the public list
// in app.ts, and the guard test asks every route as a stranger.

import type { FastifyRequest } from 'fastify';
import type { TokenScope } from '../../shared/api';
import { forbidden, unauthorized } from '../http';
import { REAUTH_MINUTES, type SessionRow, type UserRow } from './sessions';

export type Auth =
  | { kind: 'session'; session: SessionRow; user: UserRow; token: string }
  | { kind: 'token'; tokenId: number; userId: number; scopes: TokenScope[] };

declare module 'fastify' {
  interface FastifyRequest {
    auth: Auth | null;
  }
}

/** Signed in with both factors. */
export function requireUser(req: FastifyRequest): { user: UserRow; session: SessionRow } {
  const a = req.auth;
  if (!a) throw unauthorized();
  if (a.kind !== 'session') throw forbidden('Use the app to do this, not an API token.', 'session_only');
  if (!a.session.mfa_at) {
    throw a.user.totp_enabled_at
      ? unauthorized('Enter the code from your authenticator app.', 'needs_code')
      : unauthorized('Set up two-step verification to continue.', 'needs_enrolment');
  }
  return { user: a.user, session: a.session };
}

/** Password accepted; the second factor may still be pending (the sign-in endpoints only). */
export function requirePartial(req: FastifyRequest): { user: UserRow; session: SessionRow; token: string } {
  const a = req.auth;
  if (!a) throw unauthorized();
  if (a.kind !== 'session') throw forbidden('Use the app to do this, not an API token.', 'session_only');
  return { user: a.user, session: a.session, token: a.token };
}

/** A fully signed-in session, or an API token carrying `scope`. Returns the user id. */
export function requireScope(req: FastifyRequest, scope: TokenScope): { userId: number; via: 'session' | 'token' } {
  const a = req.auth;
  if (a?.kind === 'token') {
    if (!a.scopes.includes(scope)) throw forbidden(`This token can't ${scope}. Create one with that permission.`, 'scope');
    return { userId: a.userId, via: 'token' };
  }
  return { userId: requireUser(req).user.id, via: 'session' };
}

/** Signed in, and the second factor was entered in the last few minutes (downloads, restores, new tokens). */
export function requireRecentMfa(req: FastifyRequest): { user: UserRow; session: SessionRow } {
  const s = requireUser(req);
  const at = s.session.mfa_at ? Date.parse(s.session.mfa_at) : 0;
  if (Date.now() - at > REAUTH_MINUTES * 60_000) throw forbidden('Enter a code from your authenticator app to confirm it’s you.', 'reauth');
  return s;
}
