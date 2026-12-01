// Fetching an address someone typed in (a calendar subscription), safely
// (plan.md R37). The danger is the server being pointed at itself or its own
// network (SSRF), including by a DNS server that answers "public" when asked
// and "private" a moment later when the connection is made (DNS rebinding).
//
//   · https only; no user name or password in the address;
//   · the host is resolved once per hop, and every address it resolves to must
//     be public (not this machine, private ranges, link-local, carrier NAT,
//     documentation, benchmarking, multicast, reserved, or IPv6 forms that
//     embed one of those: mapped, translated, 6to4, Teredo);
//   · the connection is made to exactly the address that was checked (the
//     socket's lookup is pinned to it), while TLS still verifies the
//     certificate against the host's name, so no second DNS answer is ever used;
//   · each redirect is a new hop, checked the same way (at most three);
//   · the answer is read up to a size limit, and the whole fetch has a deadline.
//
// The resolver and the connection are replaceable for tests only.

import { request as httpsRequest } from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';

export class SafeFetchError extends Error {
  constructor(public kind: 'address' | 'private' | 'unreachable' | 'redirects' | 'too_big' | 'timeout' | 'status', message: string, public status: number | null = null) {
    super(message);
  }
}

// ── which addresses are public ──

/** An IPv6 address as 16 bytes (null if it isn't one). An embedded IPv4 tail (::ffff:1.2.3.4) is read too. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const m = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (m) {
    const p = m.slice(2, 6).map(Number) as [number, number, number, number];
    if (p.some((x) => x > 255)) return null;
    s = `${m[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parts = (h: string) => (h ? h.split(':') : []);
  const head = parts(halves[0]!), rest = halves.length === 2 ? parts(halves[1]!) : [];
  if ([...head, ...rest].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  return [...head, ...Array<string>(fill).fill('0'), ...rest].map((g) => parseInt(g, 16)).flatMap((g) => [g >> 8, g & 0xff]);
}

function v4Public(b: number[]): boolean {
  const [a, c, d] = [b[0]!, b[1]!, b[2]!];
  return !(a === 0 || a === 10 || a === 127 || (a === 100 && c >= 64 && c < 128) || (a === 169 && c === 254) || (a === 172 && c >= 16 && c < 32)
    || (a === 192 && c === 0 && (d === 0 || d === 2)) || (a === 192 && c === 88 && d === 99) || (a === 192 && c === 168) || (a === 198 && (c === 18 || c === 19))
    || (a === 198 && c === 51 && d === 100) || (a === 203 && c === 0 && d === 113) || a >= 224);
}

/** A public internet address: anything else (or anything that can't be read) is refused. */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) return v4Public(ip.split('.').map(Number));
  if (isIP(ip) !== 6) return false;
  const b = v6Bytes(ip);
  if (!b) return false;
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const v4 = (o: number) => b.slice(o, o + 4);
  if (zeros(0, 16) || (zeros(0, 15) && b[15] === 1)) return false; // :: and ::1
  if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Public(v4(12)); // ::ffff:a.b.c.d (mapped)
  if (zeros(0, 12)) return v4Public(v4(12)); // ::a.b.c.d (compatible, deprecated)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return false; // 64:ff9b::/96 and /48 (translated)
  if (b[0] === 0x01 && b[1] === 0x00 && zeros(2, 8)) return false; // 100::/64 discard
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false; // Teredo
  if (b[0] === 0x20 && b[1] === 0x02) return v4Public(v4(2)); // 6to4: the IPv4 address it carries
  if ((b[0]! & 0xfe) === 0xfc) return false; // unique local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return false; // link-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return false; // site-local (deprecated)
  if (b[0] === 0xff) return false; // multicast
  return (b[0]! & 0xe0) === 0x20; // global unicast is 2000::/3; the rest is reserved
}

// ── the fetch ──

export type Resolve = (host: string) => Promise<string[]>;
export interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: AsyncIterable<Uint8Array>; close: () => void }
/** Open a connection to exactly `ip`, for `url` (its name for TLS and the Host header). */
export type Connect = (url: URL, ip: string, o: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Answer>;

export const systemResolve: Resolve = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** A connection pinned to the checked address; `tls.ca` is for tests (a certificate authority of their own). */
export const pinned = (tls: { ca?: string | Buffer } = {}): Connect => (url, ip, o) => new Promise((resolveAnswer, reject) => {
  const family = isIP(ip);
  const req = httpsRequest(url, {
    method: 'GET', headers: o.headers, signal: o.signal, servername: isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname, ...(tls.ca ? { ca: tls.ca } : {}),
    // the socket goes to the address that was checked, and nowhere else
    lookup: ((_host, opts, cb) => cb(null, opts?.all ? [{ address: ip, family }] : ip, family)) satisfies LookupFunction,
  }, (res) => resolveAnswer({ status: res.statusCode ?? 0, headers: res.headers, body: res, close: () => res.destroy() }));
  req.on('error', reject);
  req.end();
});
export const pinnedConnect: Connect = pinned();

export interface SafeFetchOpts {
  resolve?: Resolve;
  connect?: Connect;
  /** which addresses may be connected to (default: public ones only); tests may widen it */
  allow?: (ip: string) => boolean;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
}

/** The address as Ash Tasks will fetch it: https (webcal is https), no credentials. */
export function checkedUrl(input: string): URL {
  let u: URL;
  try { u = new URL(input.trim().replace(/^webcals?:\/\//i, 'https://')); } catch { throw new SafeFetchError('address', 'That isn’t a web address.'); }
  if (u.protocol !== 'https:') throw new SafeFetchError('address', 'Use an https:// (or webcal://) address.');
  if (u.username || u.password) throw new SafeFetchError('address', 'Use an address without a name and password in it.');
  return u;
}

/** GET an address safely; the text of the answer. */
export async function safeGet(input: string, opts: SafeFetchOpts = {}): Promise<string> {
  const resolve = opts.resolve ?? systemResolve, connect = opts.connect ?? pinnedConnect, allow = opts.allow ?? isPublicIp;
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024, maxRedirects = opts.maxRedirects ?? 3;
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  const timedOut = () => new SafeFetchError('timeout', 'That address took too long to answer.');
  const race = <T>(p: Promise<T>): Promise<T> => new Promise((ok, fail) => {
    if (deadline.aborted) { fail(timedOut()); return; }
    const onAbort = () => fail(timedOut());
    deadline.addEventListener('abort', onAbort, { once: true });
    p.then((v) => { deadline.removeEventListener('abort', onAbort); ok(v); }, (e: unknown) => { deadline.removeEventListener('abort', onAbort); fail(deadline.aborted ? timedOut() : e); });
  });
  let url = checkedUrl(input);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : await race(resolve(host)).catch((e: unknown) => {
      throw e instanceof SafeFetchError ? e : new SafeFetchError('unreachable', 'That address’s server couldn’t be found.');
    });
    if (!ips.length || !ips.every(allow)) throw new SafeFetchError('private', 'That address points at a private network, which Ash Tasks won’t fetch.');
    const answer = await race(connect(url, ips[0]!, { signal: deadline, headers: { accept: opts.accept ?? '*/*', 'user-agent': 'AshTasks (calendar subscription)' } }))
      .catch((e: unknown) => { throw e instanceof SafeFetchError ? e : new SafeFetchError('unreachable', 'That address didn’t answer.'); });
    if (answer.status >= 300 && answer.status < 400) {
      answer.close();
      const loc = answer.headers.location;
      const to = Array.isArray(loc) ? loc[0] : loc;
      if (!to) throw new SafeFetchError('status', 'That address sent Ash Tasks somewhere it didn’t say.', answer.status);
      url = checkedUrl(new URL(to, url).href);
      continue;
    }
    if (answer.status < 200 || answer.status >= 300) {
      answer.close();
      throw new SafeFetchError('status', `That address answered ${answer.status}${answer.status === 404 ? ' (not found)' : answer.status === 401 || answer.status === 403 ? ' (it needs a sign-in Ash Tasks doesn’t have)' : ''}.`, answer.status);
    }
    const len = Number(answer.headers['content-length']);
    if (Number.isFinite(len) && len > maxBytes) { answer.close(); throw new SafeFetchError('too_big', 'That calendar is over 5 MB, too big to keep in step.'); }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const read = async () => {
      for await (const c of answer.body) {
        size += c.length;
        if (size > maxBytes) throw new SafeFetchError('too_big', 'That calendar is over 5 MB, too big to keep in step.'); // closed below
        chunks.push(c);
      }
    };
    await race(read()).catch((e: unknown) => { answer.close(); throw e; });
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new SafeFetchError('redirects', 'That address redirected too many times.');
}
