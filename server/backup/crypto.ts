// Backup files: gzip(JSON), then AES-256-GCM with BACKUP_ENCRYPTION_KEY.
//
//   "ATB1" | key id (8 ASCII hex) | iv (12) | auth tag (16) | ciphertext
//
// The key id says which key sealed a file, so a restore with the wrong key
// fails with a clear message instead of "damaged". Any change to the file
// fails authentication.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('ATB1', 'ascii');

export class BackupFileError extends Error {}

export function encryptBackup(plain: Buffer, key: Buffer, keyId: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.concat([MAGIC, Buffer.from(keyId, 'ascii')]));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, Buffer.from(keyId, 'ascii'), iv, c.getAuthTag(), ct]);
}

export function decryptBackup(file: Buffer, key: Buffer, keyId: string): Buffer {
  if (file.length < 4 + 8 + 12 + 16 || !file.subarray(0, 4).equals(MAGIC)) {
    throw new BackupFileError("That file isn't an Ash Tasks backup.");
  }
  const fileKeyId = file.subarray(4, 12).toString('ascii');
  if (fileKeyId !== keyId) {
    throw new BackupFileError(`That backup was encrypted with a different key (key ${fileKeyId}; this server has ${keyId}). Set BACKUP_ENCRYPTION_KEY to the key it was made with.`);
  }
  const iv = file.subarray(12, 24), tag = file.subarray(24, 40), ct = file.subarray(40);
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(file.subarray(0, 12));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    throw new BackupFileError('That backup is damaged or was changed after it was made, so it was not restored.');
  }
}
