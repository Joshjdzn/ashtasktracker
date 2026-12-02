// API tokens: create (shown once), list, revoke, and a check endpoint a
// Shortcut can call to confirm its token works.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TOKEN_SCOPES } from '../../shared/api';
import type { AppCtx } from '../app';
import { notFound, parse } from '../http';
import { requireRecentMfa, requireScope, requireUser } from '../auth/guard';
import { createToken, listTokens, revokeToken } from '../auth/tokens';
import { newBatch, record } from '../activity/record';

const NewToken = z.object({
  name: z.string().trim().min(1, 'Name it after where it’s used, like “iPhone Shortcut”.').max(80),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1, 'Choose at least one permission.').max(4),
  /** how long it works (null: until you revoke it) */
  expiresInDays: z.number().int().min(1).max(3650).nullable().default(null),
});

export function registerTokens(app: FastifyInstance, ctx: AppCtx) {
  app.get('/api/tokens', async (req) => {
    const { user } = requireUser(req);
    return { tokens: await listTokens(ctx.db, user.id) };
  });

  app.post('/api/tokens', async (req) => {
    const { user } = requireRecentMfa(req);
    const body = parse(NewToken, req.body);
    const out = await createToken(ctx.db, user.id, body.name, [...new Set(body.scopes)], body.expiresInDays);
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'api_token', entityId: out.info.id, action: 'created', after: { name: body.name, scopes: body.scopes, expiresAt: out.info.expiresAt } });
    return out;
  });

  app.delete('/api/tokens/:id', async (req) => {
    const { user } = requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    if (!(await revokeToken(ctx.db, user.id, id))) throw notFound('That token');
    await record(ctx.db, { userId: user.id, actor: 'me', batchId: newBatch(), entity: 'api_token', entityId: id, action: 'revoked' });
    return { ok: true };
  });

  app.get('/api/token/check', async (req) => {
    const who = requireScope(req, 'read');
    return { ok: true, via: who.via, scopes: req.auth?.kind === 'token' ? req.auth.scopes : TOKEN_SCOPES };
  });
}
