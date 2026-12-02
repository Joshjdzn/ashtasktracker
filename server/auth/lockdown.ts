// "Sign out everywhere and turn off access": for when a device is lost or you
// think someone has your password. In one transaction it ends every other
// session (their push stops with them), revokes every API token, turns off the
// private calendar feed and removes the Discord webhook (someone with your
// session could have pointed it elsewhere). This device stays signed in. With
// `passkeys`, every passkey goes too (the account-recovery reset).

import type { Db } from '../db/db';
import { newBatch, record } from '../activity/record';
import { revokeOtherSessions } from './sessions';

export interface LockdownResult { sessions: number; tokens: number; feed: boolean; discord: boolean; passkeys: number }

export async function lockDown(db: Db, userId: number, keepSessionId: string | null, opts: { passkeys?: boolean; actor?: 'me' | 'system' } = {}): Promise<LockdownResult> {
  return db.tx(async (t) => {
    const sessions = await revokeOtherSessions(t, userId, keepSessionId);
    const tokens = (await t.query(`UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) RETURNING id`, [userId])).length;
    const feed = (await t.query(`DELETE FROM calendar_feeds WHERE user_id = $1 RETURNING user_id`, [userId])).length > 0;
    const discord = (await t.query(`DELETE FROM user_settings WHERE user_id = $1 AND key = 'discord' RETURNING key`, [userId])).length > 0;
    const passkeys = opts.passkeys ? (await t.query(`DELETE FROM passkeys WHERE user_id = $1 RETURNING id`, [userId])).length : 0;
    await record(t, { userId, actor: opts.actor ?? 'me', batchId: newBatch(), entity: 'account', entityId: userId, action: 'locked_down', after: { sessions, tokens, feed, discord, passkeys } });
    return { sessions, tokens, feed, discord, passkeys };
  });
}
