import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hashRecoveryCode, hotp, looksLikeRecoveryCode, matchTotp, newRecoveryCodes, stepAt } from '../server/auth/totp';
import { hashPassword, passwordProblem, verifyPassword } from '../server/auth/password';
import { sealer } from '../server/crypto/seal';
import { decryptBackup, encryptBackup } from '../server/backup/crypto';

describe('TOTP (RFC 6238 test vectors, SHA-1)', () => {
  const secret = Buffer.from('12345678901234567890', 'ascii');
  // RFC 6238 Appendix B gives 8 digits; authenticator apps use the last 6
  it.each([
    [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'],
  ])('at %i s the code is %s', (t, code) => {
    expect(hotp(secret, Math.floor(t / 30), 8)).toBe(code);
    expect(hotp(secret, Math.floor(t / 30))).toBe(code.slice(2));
  });
  it('round-trips base32', () => {
    expect(base32Encode(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq').equals(secret)).toBe(true);
  });
  it('accepts one step of drift either way, and never the same or an older step twice', () => {
    const now = 1_800_000_000_000;
    const code = hotp(secret, stepAt(now));
    expect(matchTotp(secret, code, now + 30_000, null)).toBe(stepAt(now)); // a step late: fine
    expect(matchTotp(secret, code, now + 90_000, null)).toBeNull(); // three steps late: no
    expect(matchTotp(secret, code, now, stepAt(now))).toBeNull(); // replay
    expect(matchTotp(secret, '12345', now, null)).toBeNull();
  });
});

describe('recovery codes', () => {
  it('are ten, distinct, and checked by hash regardless of case and dashes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(hashRecoveryCode(codes[0]!.toUpperCase().replace(/-/g, ' '))).toBe(hashRecoveryCode(codes[0]!));
    expect(looksLikeRecoveryCode(codes[0]!)).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
  });
});

describe('passwords', () => {
  it('hash with scrypt and verify in constant time', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h).toMatch(/^scrypt\$15\$8\$1\$/);
    expect(await verifyPassword('correct horse battery staple', h)).toBe(true);
    expect(await verifyPassword('correct horse battery stapl', h)).toBe(false);
    expect(await verifyPassword('anything', 'garbage')).toBe(false);
  });
  it('refuse weak new passwords', () => {
    expect(passwordProblem('short')).toMatch(/12 characters/);
    expect(passwordProblem('aaaaaaaaaaaaaa')).toMatch(/repeated/);
    expect(passwordProblem('a long enough passphrase')).toBeNull();
  });
});

describe('sealed secrets', () => {
  it('round-trip, differ every time, and refuse tampering or the wrong key', () => {
    const s = sealer('x'.repeat(40), 'stored-secrets');
    const a = s.seal('JBSWY3DPEHPK3PXP'), b = s.seal('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(s.unseal(a)).toBe('JBSWY3DPEHPK3PXP');
    const parts = a.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => s.unseal(parts.join('.'))).toThrow();
    expect(() => sealer('y'.repeat(40), 'stored-secrets').unseal(a)).toThrow();
    expect(() => sealer('x'.repeat(40), 'another-purpose').unseal(a)).toThrow();
  });
});

describe('backup encryption', () => {
  const key = Buffer.alloc(32, 9), id = 'abcd1234';
  it('round-trips and holds no plaintext', () => {
    const plain = Buffer.from('{"email":"owner@example.com"}');
    const file = encryptBackup(plain, key, id);
    expect(file.subarray(0, 4).toString()).toBe('ATB1');
    expect(file.includes(Buffer.from('owner@example.com'))).toBe(false);
    expect(decryptBackup(file, key, id).equals(plain)).toBe(true);
  });
  it('names the key when a different one is configured, and refuses any change', () => {
    const file = encryptBackup(Buffer.from('data'), key, id);
    expect(() => decryptBackup(file, Buffer.alloc(32, 1), 'ffff0000')).toThrow(/different key \(key abcd1234/);
    const flipped = Buffer.from(file);
    flipped[flipped.length - 1]! ^= 1;
    expect(() => decryptBackup(flipped, key, id)).toThrow(/damaged/);
    const relabelled = Buffer.from(file);
    relabelled.write('abcd1235', 4, 'ascii'); // the key id is authenticated too
    expect(() => decryptBackup(relabelled, key, 'abcd1235')).toThrow(/damaged/);
  });
});
