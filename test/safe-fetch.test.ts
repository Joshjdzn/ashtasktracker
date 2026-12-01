// Fetching an address someone typed in, safely (plan.md R37): which addresses
// count as public (every IPv4 and IPv6 form that can hide a private one), DNS
// that changes its answer between the check and the connection (rebinding),
// redirects to private places, size limits and deadlines; and, over a real
// TLS socket, that the connection goes to exactly the checked address while
// the certificate is still verified against the host's name.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Answer, type Connect, type Resolve, SafeFetchError, isPublicIp, pinned, safeGet } from '../server/net/safe-fetch';

const PUBLIC = '93.184.216.34';
const answer = (body: string | Buffer, status = 200, headers: Answer['headers'] = {}, onClose = () => undefined): Answer =>
  ({ status, headers, body: (async function* () { yield typeof body === 'string' ? Buffer.from(body) : body; })(), close: onClose });

describe('which addresses are public', () => {
  it('refuses this machine, private and reserved ranges, and every IPv6 form that carries one', () => {
    const refused = ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.0.8',
      '192.0.2.5', '198.51.100.1', '203.0.113.9', '198.18.0.1', '192.88.99.1',
      '::1', '::', 'fd00::1', 'fc00::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '100::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:10.0.0.1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b:1::a00:1',
      '2002:7f00:1::', '2002:c0a8:101::1', '2001:0:4136:e378::1', 'not an address', ''];
    for (const ip of refused) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of [PUBLIC, '8.8.8.8', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e', '::ffff:5db8:d822', '2002:5db8:d822::1']) expect(isPublicIp(ip), ip).toBe(true);
  });
});

describe('the checks', () => {
  /** a connection that records where it was asked to go */
  const recording = (respond: (url: URL, ip: string) => Answer = () => answer('BEGIN:VCALENDAR')) => {
    const calls: { url: string; ip: string }[] = [];
    const connect: Connect = async (url, ip) => { calls.push({ url: url.href, ip }); return respond(url, ip); };
    return { calls, connect };
  };

  it('DNS rebinding: the host is resolved once per hop, and the connection goes to exactly the address that was checked', async () => {
    // a hostile DNS server: public when checked, this machine every time after
    let asked = 0;
    const resolve: Resolve = async () => (asked++ === 0 ? [PUBLIC] : ['127.0.0.1']);
    const { calls, connect } = recording();
    expect(await safeGet('https://calendar.example.com/a.ics', { resolve, connect })).toBe('BEGIN:VCALENDAR');
    expect(asked).toBe(1);
    expect(calls).toEqual([{ url: 'https://calendar.example.com/a.ics', ip: PUBLIC }]);
  });

  it('DNS rebinding through a redirect: the next hop is resolved and checked again, and refused', async () => {
    let asked = 0;
    const resolve: Resolve = async () => (asked++ === 0 ? [PUBLIC] : ['127.0.0.1']);
    const { calls, connect } = recording((url) => (url.pathname === '/a.ics' ? answer('', 302, { location: '/b.ics' }) : answer('BEGIN:VCALENDAR')));
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve, connect })).rejects.toMatchObject({ kind: 'private' });
    expect(calls.length).toBe(1);
  });

  it('a host with any private address among its answers is refused before connecting', async () => {
    const { calls, connect } = recording();
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [PUBLIC, '10.0.0.5'], connect })).rejects.toMatchObject({ kind: 'private' });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => ['::ffff:7f00:1'], connect })).rejects.toMatchObject({ kind: 'private' });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [], connect })).rejects.toMatchObject({ kind: 'private' });
    expect(calls).toEqual([]);
  });

  it('addresses written to hide a private one are read as what they are', async () => {
    const { calls, connect } = recording();
    for (const u of ['https://2130706433/', 'https://0x7f.1/', 'https://0177.0.0.1/', 'https://[::ffff:127.0.0.1]/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data'])
      await expect(safeGet(u, { resolve: async () => [PUBLIC], connect }), u).rejects.toMatchObject({ kind: 'private' });
    expect(calls).toEqual([]);
  });

  it('redirects: to a private address, to plain http, to an address with a password, without saying where, or too many', async () => {
    const via = (location: string | undefined) => recording((url) => (url.pathname === '/a.ics' ? answer('', 301, location ? { location } : {}) : answer('BEGIN:VCALENDAR')));
    const resolve: Resolve = async (h) => (h === 'internal.example.com' ? ['192.168.0.10'] : [PUBLIC]);
    for (const [to, kind] of [['https://10.0.0.1/x', 'private'], ['https://internal.example.com/x', 'private'], ['http://calendar.example.com/x', 'address'],
      ['https://u:p@calendar.example.com/x', 'address'], [undefined, 'status']] as const) {
      const { connect } = via(to);
      await expect(safeGet('https://calendar.example.com/a.ics', { resolve, connect }), String(to)).rejects.toMatchObject({ kind });
    }
    let n = 0;
    const loop: Connect = async () => answer('', 302, { location: `/hop${++n}` });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve, connect: loop })).rejects.toMatchObject({ kind: 'redirects' });
    expect(n).toBe(4); // the first request and three redirects followed
    const ok = via('https://other.example.com/b.ics');
    expect(await safeGet('https://calendar.example.com/a.ics', { resolve, connect: ok.connect })).toBe('BEGIN:VCALENDAR');
    expect(ok.calls.map((c) => c.url)).toEqual(['https://calendar.example.com/a.ics', 'https://other.example.com/b.ics']);
  });

  it('size: a declared length over the limit is refused unread; an answer that keeps going is cut off and closed', async () => {
    let closed = 0;
    const declared: Connect = async () => answer('x', 200, { 'content-length': String(10 * 1024 * 1024) }, () => { closed++; });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [PUBLIC], connect: declared })).rejects.toMatchObject({ kind: 'too_big' });
    const endless: Connect = async () => ({ status: 200, headers: {}, close: () => { closed++; }, body: (async function* () { for (;;) yield Buffer.alloc(64 * 1024); })() });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [PUBLIC], connect: endless, maxBytes: 1024 * 1024 })).rejects.toMatchObject({ kind: 'too_big' });
    expect(closed).toBe(2);
  });

  it('deadlines: a resolver, a connection or an answer that never finishes stops at the deadline', async () => {
    const never = <T>() => new Promise<T>(() => undefined);
    const t0 = Date.now();
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: () => never(), timeoutMs: 100 })).rejects.toMatchObject({ kind: 'timeout' });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [PUBLIC], connect: () => never(), timeoutMs: 100 })).rejects.toMatchObject({ kind: 'timeout' });
    const stalls: Connect = async () => ({ status: 200, headers: {}, close: () => undefined, body: (async function* () { yield Buffer.from('BEGIN:'); await never(); })() });
    await expect(safeGet('https://calendar.example.com/a.ics', { resolve: async () => [PUBLIC], connect: stalls, timeoutMs: 100 })).rejects.toMatchObject({ kind: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('refusals are SafeFetchErrors with plain words', async () => {
    const e = await safeGet('https://10.0.0.1/', {}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SafeFetchError);
    expect((e as Error).message).toBe('That address points at a private network, which Ash Tasks won’t fetch.');
  });
});

describe('over a real TLS socket', () => {
  let dir: string, server: Server, port: number, ca: Buffer;
  const seen: { host?: string; servername?: string }[] = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'safe-fetch-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1',
      '-subj', '/CN=calendar.test', '-addext', 'subjectAltName=DNS:calendar.test'], { stdio: 'ignore' });
    ca = readFileSync(join(dir, 'cert.pem'));
    server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert: ca }, (req, res) => {
      seen.push({ host: req.headers.host, servername: (req.socket as unknown as { servername?: string }).servername });
      res.writeHead(200, { 'content-type': 'text/calendar' }).end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => { await new Promise((ok) => server.close(ok)); rmSync(dir, { recursive: true, force: true }); });

  // this machine is allowed here only so a local server can stand in for a public one
  const allow = () => true;

  it('connects to the checked address and nowhere else: a later DNS answer (unroutable) is never used', async () => {
    let asked = 0;
    const resolve: Resolve = async () => (asked++ === 0 ? ['127.0.0.1'] : ['10.255.255.1']);
    const text = await safeGet(`https://calendar.test:${port}/feed.ics`, { resolve, allow, connect: pinned({ ca }), timeoutMs: 5000 });
    expect(text).toContain('BEGIN:VCALENDAR');
    expect(asked).toBe(1);
    expect(seen.at(-1)).toEqual({ host: `calendar.test:${port}`, servername: 'calendar.test' });
  });

  it('the certificate is still checked against the host’s name: pinned to the right address with the wrong name, it fails', async () => {
    await expect(safeGet(`https://elsewhere.test:${port}/feed.ics`, { resolve: async () => ['127.0.0.1'], allow, connect: pinned({ ca }), timeoutMs: 5000 }))
      .rejects.toMatchObject({ kind: 'unreachable' });
  });
});
