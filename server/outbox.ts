// The other half of shared/outbox-seal.ts: each account's key pair for sealing
// changes left on a device after the server signed it out (the public key goes
// to the device with the bootstrap; the private key stays here, sealed at rest),
// and opening them again for that same account.

import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import type { Db } from './db/db';
import type { Config } from './config';
import { sealer } from './crypto/seal';
import { SEAL_INFO, type SealedBlob } from '../shared/outbox-seal';

export async function outboxKey(db: Db, config: Config, userId: number): Promise<{ publicKey: string; privateKey: string }> {
  const s = sealer(config.sessionSecret, 'outbox-key');
  const read = () => db.one<{ value: { publicKey: string; sealedPrivate: string } }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'outboxKey'`, [userId]);
  let row = await read();
  if (!row) {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    await db.query(`INSERT INTO user_settings (user_id, key, value, secret) VALUES ($1, 'outboxKey', $2, true) ON CONFLICT (user_id, key) DO NOTHING`,
      [userId, JSON.stringify({ publicKey: ecdh.getPublicKey().toString('base64url'), sealedPrivate: s.seal(ecdh.getPrivateKey().toString('base64url')) })]);
    row = await read();
  }
  return { publicKey: row!.value.publicKey, privateKey: s.unseal(row!.value.sealedPrivate) };
}

/** Open a sealed list with this account's key. Throws if it was sealed for another account (or tampered with). */
export function unsealEntries(privateKey: string, blob: SealedBlob): unknown[] {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  const epk = Buffer.from(blob.epk, 'base64url');
  const shared = ecdh.computeSecret(epk);
  const key = Buffer.from(hkdfSync('sha256', shared, epk, Buffer.from(SEAL_INFO), 32));
  const ct = Buffer.from(blob.ct, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64url'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8');
  const list = JSON.parse(plain) as unknown;
  if (!Array.isArray(list)) throw new Error('not a list');
  return list;
}
