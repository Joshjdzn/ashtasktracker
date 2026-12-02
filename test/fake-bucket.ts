// A stand-in for an S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3):
// PUT, GET, DELETE and ListObjectsV2 (two keys a page, to exercise paging),
// with failures to order. Shared by the off-site and recovery tests.

export class FakeBucket {
  objects = new Map<string, { body: Buffer; lastModified: Date }>();
  now = new Date('2026-12-01T15:00:00Z');
  failDeletes = new Map<string, number>();
  failList = false;
  deleted: string[] = [];
  onDelete: ((key: string) => Promise<void>) | null = null;
  fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const [, , ...rest] = u.pathname.split('/');
    const key = rest.map(decodeURIComponent).join('/');
    if (init.method === 'PUT') { this.objects.set(key, { body: Buffer.from(init.body as Uint8Array), lastModified: this.now }); return new Response('', { status: 200 }); }
    if (init.method === 'DELETE') {
      const left = this.failDeletes.get(key) ?? 0;
      if (left > 0) { this.failDeletes.set(key, left - 1); return new Response('<Error>SlowDown</Error>', { status: 503 }); }
      if (this.onDelete) await this.onDelete(key);
      this.objects.delete(key); this.deleted.push(key);
      return new Response(null, { status: 204 });
    }
    if (u.searchParams.get('list-type') === '2') {
      if (this.failList) return new Response('<Error>InternalError</Error>', { status: 500 });
      const prefix = u.searchParams.get('prefix') ?? '';
      const all = [...this.objects.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b));
      const start = Number(Buffer.from(u.searchParams.get('continuation-token') ?? 'MA==', 'base64').toString());
      const page = all.slice(start, start + 2);
      const more = start + 2 < all.length;
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${page.map(([k, o]) =>
        `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`).join('')}${
        more ? `<NextContinuationToken>${Buffer.from(String(start + 2)).toString('base64')}</NextContinuationToken>` : ''}</ListBucketResult>`, { status: 200 });
    }
    const o = this.objects.get(key);
    return o ? new Response(new Uint8Array(o.body), { status: 200 }) : new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  files() { return [...this.objects.keys()].filter((k) => k.includes('/files/')); }
  snapshots() { return [...this.objects.keys()].filter((k) => k.includes('/snapshots/')); }
}
