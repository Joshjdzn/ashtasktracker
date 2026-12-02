// Where notification settings live: yours in user_settings ('notify'), the
// Discord webhook sealed in user_settings ('discord', marked secret), and the
// server's VAPID key pair in app_settings ('vapid', the private key sealed),
// made the first time it's needed.

import type { Db } from '../db/db';
import type { Config } from '../config';
import { sealer } from '../crypto/seal';
import { DEFAULT_NOTIFY, type NotifySettings, NotifySettingsSchema } from '../../shared/notify';
import { generateVapidKeys, type VapidKeys } from './webpush';

export async function loadNotifySettings(db: Db, userId: number): Promise<NotifySettings> {
  const row = await db.one<{ value: unknown }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'notify'`, [userId]);
  if (!row) return DEFAULT_NOTIFY;
  // anything missing or no longer valid falls back to its default, key by key
  const stored = row.value as Partial<NotifySettings>;
  const merged = { ...DEFAULT_NOTIFY, ...stored, channels: { ...DEFAULT_NOTIFY.channels, ...(stored.channels ?? {}) } };
  const parsed = NotifySettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_NOTIFY;
}

export async function saveNotifySettings(db: Db, userId: number, s: NotifySettings): Promise<void> {
  await db.query(`INSERT INTO user_settings (user_id, key, value) VALUES ($1, 'notify', $2) ON CONFLICT (user_id, key) DO UPDATE SET value = $2, updated_at = now()`, [userId, JSON.stringify(s)]);
}

export interface DiscordState { sealed: string; status: 'ok' | 'broken' | 'untested'; lastError: string | null; lastSuccessAt: string | null; label: string }

export async function loadDiscord(db: Db, userId: number): Promise<DiscordState | null> {
  const row = await db.one<{ value: DiscordState }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'discord'`, [userId]);
  return row?.value ?? null;
}
export async function saveDiscord(db: Db, userId: number, state: DiscordState | null): Promise<void> {
  if (!state) { await db.query(`DELETE FROM user_settings WHERE user_id = $1 AND key = 'discord'`, [userId]); return; }
  await db.query(`INSERT INTO user_settings (user_id, key, value, secret) VALUES ($1, 'discord', $2, true) ON CONFLICT (user_id, key) DO UPDATE SET value = $2, secret = true, updated_at = now()`,
    [userId, JSON.stringify(state)]);
}
export const discordSealer = (config: Config) => sealer(config.sessionSecret, 'discord-webhook');

/**
 * The server's VAPID keys, made once and kept (sealed) so existing subscriptions keep working. If the saved key
 * can't be opened any more (SESSION_SECRET was changed), a new pair is made, and every subscription made with the
 * old one is turned off with the reason: each device turns push on again, and nothing else stops working.
 */
export async function vapidKeys(db: Db, config: Config): Promise<VapidKeys> {
  const s = sealer(config.sessionSecret, 'vapid');
  const row = await db.one<{ value: { publicKey: string; sealedPrivate: string } }>(`SELECT value FROM app_settings WHERE key = 'vapid'`);
  if (row) {
    try {
      return { publicKey: row.value.publicKey, privateKey: s.unseal(row.value.sealedPrivate) };
    } catch {
      const fresh = generateVapidKeys();
      await db.tx(async (t) => {
        // only the process that sees the old key still there replaces it
        const replaced = await t.query(`UPDATE app_settings SET value = $1 WHERE key = 'vapid' AND value->>'publicKey' = $2 RETURNING key`,
          [JSON.stringify({ publicKey: fresh.publicKey, sealedPrivate: s.seal(fresh.privateKey) }), row.value.publicKey]);
        if (replaced.length) {
          await t.query(`UPDATE push_subscriptions SET disabled_at = now(), disabled_reason = 'The server’s push key changed. Turn push on again on this device.' WHERE disabled_at IS NULL`);
        }
      });
      return vapidKeys(db, config);
    }
  }
  const keys = generateVapidKeys();
  await db.query(`INSERT INTO app_settings (key, value, secret) VALUES ('vapid', $1, true) ON CONFLICT (key) DO NOTHING`, [JSON.stringify({ publicKey: keys.publicKey, sealedPrivate: s.seal(keys.privateKey) })]);
  // two processes racing: whichever wrote first wins, and both use that one
  const won = await db.one<{ value: { publicKey: string; sealedPrivate: string } }>(`SELECT value FROM app_settings WHERE key = 'vapid'`);
  return { publicKey: won!.value.publicKey, privateKey: s.unseal(won!.value.sealedPrivate) };
}
