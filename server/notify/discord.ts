// Discord: messages to a webhook in your own server. The URL is a secret (anyone
// with it can post there), so it's sealed at rest and never sent back to a
// device in full. Mentions are switched off, so a message can't ping anyone.

import type { FetchFn, SendResult } from './webpush';

const WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[\w-]{20,200}$/;
export const isDiscordWebhook = (url: string) => WEBHOOK.test(url.trim());

/** "…/api/webhooks/1234…/••••" for showing which webhook is set without revealing it. */
export function maskWebhook(url: string): string {
  const m = /\/api\/webhooks\/(\d+)\//.exec(url);
  return m ? `Discord webhook …${m[1]!.slice(-4)}` : 'Discord webhook';
}

export interface DiscordMessage { title: string; body: string; url: string | null; color: number }

export async function sendDiscord(fetchFn: FetchFn, webhook: string, msg: DiscordMessage): Promise<SendResult & { broken: boolean }> {
  try {
    const res = await fetchFn(`${webhook}?wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Ash Tasks',
        allowed_mentions: { parse: [] },
        embeds: [{ title: msg.title.slice(0, 256), description: msg.body.slice(0, 4000) || undefined, url: msg.url ?? undefined, color: msg.color }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, gone: false, retry: false, retryAfterMs: null, error: null, broken: false };
    const text = await res.text().catch(() => '');
    if (res.status === 429) {
      let after: number | null = null;
      try { after = Number((JSON.parse(text) as { retry_after?: number }).retry_after) * 1000; } catch { after = Number(res.headers.get('retry-after')) * 1000 || null; }
      return { ok: false, status: 429, gone: false, retry: true, retryAfterMs: after && Number.isFinite(after) ? after : null, error: 'Discord asked to slow down.', broken: false };
    }
    // the webhook was deleted, or its token changed: it won't start working again by itself
    if (res.status === 401 || res.status === 403 || res.status === 404) return { ok: false, status: res.status, gone: false, retry: false, retryAfterMs: null, error: `Discord refused the webhook (${res.status}). It may have been deleted.`, broken: true };
    if (res.status >= 500) return { ok: false, status: res.status, gone: false, retry: true, retryAfterMs: null, error: `Discord is having trouble (${res.status}).`, broken: false };
    return { ok: false, status: res.status, gone: false, retry: false, retryAfterMs: null, error: `Discord refused the message (${res.status}).`, broken: false };
  } catch (err) {
    return { ok: false, status: 0, gone: false, retry: true, retryAfterMs: null, error: `Couldn’t reach Discord (${(err as Error).name}).`, broken: false };
  }
}
