// Running a batch of operations from a device's outbox, in order. Each op is
// applied exactly once: its id goes into request_keys in the same transaction
// as its changes, so a replay (a retry, a second tab, a flaky network) gets the
// first answer back instead of applying it again.
//
// A failure that can never succeed (invalid, or refused) is stored too, so it
// isn't retried forever, and the device drops it. A failure that might succeed
// later (the database restarting) stops the batch, so later ops keep their order.

import type { Db } from '../db/db';
import { type Op, type OpResult, OpSchema } from '../../shared/ops';
import { HttpError } from '../http';
import type { Actor } from '../activity/record';
import type { OpCtx } from './handlers';
import { HANDLERS } from './all';

export async function runOps(db: Db, userId: number, raw: unknown[], o: { now: () => Date; actor?: Actor }): Promise<OpResult[]> {
  const results: OpResult[] = [];
  let stopped = false;
  for (const item of raw) {
    const id = typeof (item as { id?: unknown })?.id === 'string' ? String((item as { id: string }).id) : '';
    if (stopped) { results.push({ id, ok: false, error: { message: 'Waiting for the one before it.', code: 'not_tried', retry: true } }); continue; }
    const parsed = OpSchema.safeParse(item);
    if (!parsed.success) {
      results.push({ id, ok: false, error: { message: parsed.error.issues[0]?.message ?? 'That change couldn’t be read.', code: 'invalid', retry: false } });
      continue;
    }
    const op = parsed.data;
    const stored = await db.one<{ response: OpResult }>(`SELECT response FROM request_keys WHERE key = $1 AND user_id = $2`, [op.id, userId]);
    if (stored) { results.push(stored.response); continue; }
    try {
      const result = await db.tx(async (t) => {
        const ctx: OpCtx = { db: t, userId, batchId: op.id, actor: o.actor ?? 'me', now: when(op.at, o.now()) };
        const handler = HANDLERS[op.type] as (c: OpCtx, op: Op) => Promise<Omit<OpResult, 'id' | 'ok'>>;
        const out: OpResult = { id: op.id, ok: true, batchId: op.id, ...(await handler(ctx, op)) };
        await t.query(`INSERT INTO request_keys (key, user_id, route, status, response) VALUES ($1, $2, $3, 200, $4)`, [op.id, userId, `op:${op.type}`, JSON.stringify(out)]);
        return out;
      });
      results.push(result);
    } catch (err) {
      const pg = err as { code?: string };
      const permanent = (err instanceof HttpError && err.status < 500) || (typeof pg.code === 'string' && pg.code.startsWith('23'));
      if (permanent) {
        const message = err instanceof HttpError ? err.message : 'That change doesn’t fit with what’s saved.';
        const out: OpResult = { id: op.id, ok: false, error: { message, code: err instanceof HttpError ? err.code : 'refused', retry: false } };
        await db.query(`INSERT INTO request_keys (key, user_id, route, status, response) VALUES ($1, $2, $3, 400, $4) ON CONFLICT (key) DO NOTHING`,
          [op.id, userId, `op:${op.type}`, JSON.stringify(out)]);
        results.push(out);
      } else {
        console.error(`[ops] ${op.type} failed:`, err);
        results.push({ id: op.id, ok: false, error: { message: 'The server couldn’t save this just now. It will try again.', code: 'server_error', retry: true } });
        stopped = true;
      }
    }
  }
  return results;
}

/** MAX_OFFLINE_DAYS: how far back a device's own time for a change is believed. */
export const MAX_OFFLINE_DAYS = 30;
/** The time a change was made: the device's, if it's plausible (not in the future, not too old), else now. */
function when(at: string | undefined, now: Date): Date {
  if (!at) return now;
  const t = Date.parse(at);
  if (Number.isNaN(t) || t > now.getTime() || t < now.getTime() - MAX_OFFLINE_DAYS * 86_400_000) return now;
  return new Date(t);
}
