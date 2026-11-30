// Phase 0 acceptance 8: history and conflict-safe undo.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, signInFully, testApp } from './helpers';

let t: Awaited<ReturnType<typeof testApp>>;
let cookie: string;
beforeAll(async () => {
  t = await testApp();
  cookie = (await signInFully(t)).cookie;
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

const profile = async () => (await call(t.app, { url: '/api/bootstrap', cookie })).json.me as Record<string, unknown>;
const patch = (body: object) => call(t.app, { method: 'PATCH', url: '/api/me/profile', body, cookie });

describe('undo', () => {
  it('records each change with its before and after values, and undoes it exactly', async () => {
    const before = await profile();
    const r = await patch({ currentTz: 'Europe/London', dayRollover: '03:00' });
    expect(r.status).toBe(200);
    const batchId = String(r.json.batchId);
    const log = await t.db.query<{ before: object; after: object; actor: string }>(`SELECT before, after, actor FROM activity_log WHERE batch_id = $1`, [batchId]);
    expect(log).toEqual([{ actor: 'me', before: { current_tz: 'America/New_York', day_rollover: '04:00' }, after: { current_tz: 'Europe/London', day_rollover: '03:00' } }]);

    const u = await call(t.app, { url: `/api/undo/${batchId}`, body: {}, cookie });
    expect(u.json).toMatchObject({ undone: 2, skipped: [] });
    expect(await profile()).toEqual(before);
  });

  it('never overwrites a field changed afterwards, and says why', async () => {
    const first = await patch({ currentTz: 'Europe/London', displayName: 'Ash' });
    await patch({ currentTz: 'Asia/Tokyo' }); // a later change to one of the same fields
    const u = await call(t.app, { url: `/api/undo/${String(first.json.batchId)}`, body: {}, cookie });
    expect(u.json.undone).toBe(1); // the name reverts
    expect(u.json.skipped).toEqual([{ entity: 'your profile', field: 'the current time zone', reason: 'It was changed again afterwards, so that newer change was kept.' }]);
    const me = await profile();
    expect(me.currentTz).toBe('Asia/Tokyo');
    expect(me.displayName).toBe('');
  });

  it('can itself be undone, but not twice', async () => {
    const r = await patch({ weekStart: 0 });
    const u = await call(t.app, { url: `/api/undo/${String(r.json.batchId)}`, body: {}, cookie });
    expect((await profile()).weekStart).toBe(1);
    expect((await call(t.app, { url: `/api/undo/${String(r.json.batchId)}`, body: {}, cookie })).status).toBe(409);
    await call(t.app, { url: `/api/undo/${String(u.json.batchId)}`, body: {}, cookie }); // undo the undo
    expect((await profile()).weekStart).toBe(0);
  });

  it("refuses someone else's change, and validates input", async () => {
    expect((await call(t.app, { url: '/api/undo/00000000-0000-4000-8000-000000000000', body: {}, cookie })).status).toBe(404);
    const bad = await patch({ currentTz: 'Mars/Olympus', dayRollover: '09:00' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.json.error as object)).toContain('fields');
    expect((await patch({ unknownField: 1 })).status).toBe(400);
  });
});
