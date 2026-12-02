// A software passkey for tests: it makes registration and sign-in responses
// exactly as a browser and authenticator would (attestation "none", ES256,
// CBOR and COSE encoded by hand), so the server's real WebAuthn checks
// (SimpleWebAuthn) run on them. Every field can be bent to try an attack: the
// challenge, the origin, the relying party, user verification, the counter.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

type Cbor = number | string | Buffer | Uint8Array | Map<Cbor, Cbor> | Cbor[] | { [k: string]: Cbor };
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
export function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const entries: [Cbor, Cbor][] = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

export interface Bend {
  origin?: string;
  rpId?: string;
  /** user verification flag (default on) */
  uv?: boolean;
  /** the signature counter to report (default: one more than last time) */
  counter?: number;
  /** answer this challenge instead of the one asked */
  challenge?: string;
  type?: string;
}

export class FakePasskey {
  readonly id = randomBytes(32);
  private readonly key: { privateKey: KeyObject; publicKey: KeyObject };
  count = 0;
  constructor(readonly rpId: string, readonly origin: string, readonly synced = true) {
    this.key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  }
  get credentialId() { return b64u(this.id); }

  private authData(rpId: string, flags: number, counter: number, attested?: Buffer): Buffer {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter, 0);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), c, ...(attested ? [attested] : [])]);
  }

  private flags(uv: boolean, attested: boolean): number {
    // UP (present), UV (verified), BE/BS (synced, backed up), AT (credential data follows)
    return 0x01 | (uv ? 0x04 : 0) | (this.synced ? 0x08 | 0x10 : 0) | (attested ? 0x40 : 0);
  }

  /** The browser's answer to navigator.credentials.create(options). */
  create(options: { challenge: string; rp: { id?: string } }, bend: Bend = {}): Record<string, unknown> {
    const jwk = this.key.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.id.length, 0);
    const attested = Buffer.concat([Buffer.alloc(16), len, this.id, cose]);
    const authData = this.authData(bend.rpId ?? options.rp.id ?? this.rpId, this.flags(bend.uv ?? true, true), 0, attested);
    const clientData = Buffer.from(JSON.stringify({ type: bend.type ?? 'webauthn.create', challenge: bend.challenge ?? options.challenge, origin: bend.origin ?? this.origin, crossOrigin: false }));
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(cbor({ fmt: 'none', attStmt: {}, authData })), transports: ['internal', 'hybrid'] },
    };
  }

  /** The browser's answer to navigator.credentials.get(options). */
  get(options: { challenge: string; rpId?: string }, bend: Bend = {}): Record<string, unknown> {
    const counter = bend.counter ?? ++this.count;
    const authData = this.authData(bend.rpId ?? options.rpId ?? this.rpId, this.flags(bend.uv ?? true, false), counter);
    const clientData = Buffer.from(JSON.stringify({ type: bend.type ?? 'webauthn.get', challenge: bend.challenge ?? options.challenge, origin: bend.origin ?? this.origin, crossOrigin: false }));
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.key.privateKey); // DER, as authenticators send it
    return {
      id: this.credentialId, rawId: this.credentialId, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) },
    };
  }
}
