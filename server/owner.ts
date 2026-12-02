// The one account. Created on first start from OWNER_EMAIL and OWNER_PASSWORD
// (locally, with nothing set: owner@example.com / change-me-locally). Sign-up
// doesn't exist.
//
// OWNER_PASSWORD_RESET=1 is account recovery, for when you're locked out: it
// sets the password to OWNER_PASSWORD, clears two-step verification and
// recovery codes, and turns off every other way in (sessions, API tokens,
// passkeys, the calendar feed, Discord). It happens once for each
// OWNER_PASSWORD: a restart with the same settings doesn't do it again (a
// keyed hash of the password it used is kept). Remove it afterwards.

import type { Config } from './config';
import { ConfigError } from './config';
import type { Db } from './db/db';
import { createHmac } from 'node:crypto';
import { hashPassword } from './auth/password';
import { lockDown } from './auth/lockdown';
import { newBatch, record } from './activity/record';

export async function ensureOwner(db: Db, config: Config): Promise<{ created: boolean; reset: boolean }> {
  const count = await db.one<{ n: number }>(`SELECT count(*)::int8 AS n FROM users`);
  let created = false, reset = false;
  if (!count?.n) {
    if (!config.ownerEmail || !config.ownerPassword) {
      throw new ConfigError('No account exists yet. Set OWNER_EMAIL and OWNER_PASSWORD for the first start.');
    }
    const hash = await hashPassword(config.ownerPassword);
    const row = await db.one<{ id: number }>(
      `INSERT INTO users (email, password_hash, home_tz, current_tz) VALUES ($1, $2, $3, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [config.ownerEmail, hash, config.defaultTz],
    );
    if (row) {
      created = true;
      // you are a person too, so "me" can be named in a task's people
      await db.query(`INSERT INTO people (user_id, name, is_self) VALUES ($1, 'Me', true)`, [row.id]);
      await record(db, { userId: row.id, actor: 'system', batchId: newBatch(), entity: 'account', entityId: row.id, action: 'created', after: { email: config.ownerEmail } });
    }
  }
  if (config.ownerPasswordReset) {
    if (!config.ownerPassword) throw new ConfigError('OWNER_PASSWORD_RESET needs OWNER_PASSWORD set to the new password.');
    const target = await db.one<{ id: number }>(
      `SELECT id FROM users WHERE ($1::text IS NOT NULL AND lower(email) = lower($1)) OR (SELECT count(*) FROM users) = 1 ORDER BY id LIMIT 1`,
      [config.ownerEmail],
    );
    // once for each password: the marker is a hash keyed with SESSION_SECRET (it says nothing about the password)
    const marker = createHmac('sha256', config.sessionSecret).update(`owner-reset:${target?.id ?? 0}:${config.ownerPassword}`).digest('hex');
    const done = await db.one(`SELECT 1 FROM app_settings WHERE key = 'owner_reset' AND value->>'marker' = $1`, [marker]);
    if (target && done) {
      console.warn('[auth] OWNER_PASSWORD_RESET is still set, but this reset was already done; nothing changed. Remove OWNER_PASSWORD_RESET.');
    } else if (target) {
      const hash = await hashPassword(config.ownerPassword);
      await db.tx(async (t) => {
        await t.query(
          `UPDATE users SET password_hash = $2, password_changed_at = now(), totp_secret_sealed = NULL, totp_pending_sealed = NULL,
                            totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]' WHERE id = $1`,
          [target.id, hash],
        );
        await lockDown(t, target.id, null, { passkeys: true, actor: 'system' });
        await t.query(`INSERT INTO app_settings (key, value, secret) VALUES ('owner_reset', $1, true) ON CONFLICT (key) DO UPDATE SET value = $1`,
          [JSON.stringify({ marker, at: new Date().toISOString() })]);
        await record(t, { userId: target.id, actor: 'system', batchId: newBatch(), entity: 'account', entityId: target.id, action: 'password_reset_by_env' });
      });
      reset = true;
      console.warn('[auth] OWNER_PASSWORD_RESET is set: the password was reset to OWNER_PASSWORD, two-step verification was cleared, and every other way in was turned off. Remove OWNER_PASSWORD_RESET now.');
    }
  }
  return { created, reset };
}
