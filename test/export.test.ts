// R30, Phase 8 #4: the complete export. Everything of yours is in it (every
// table, or a stated reason it isn't); nothing that's a credential, and nothing
// of another account's; it checks itself (manifest and SHA256SUMS), so a
// changed, missing or extra file is caught; it's readable without Ash Tasks;
// and it needs a recent second factor.

import { randomUUID } from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOps } from '../server/ops/run';
import { BACKUP_TABLES } from '../server/backup/snapshot';
import { NOT_EXPORTED, SECRET_COLUMN } from '../server/export/collect';
import { verifyExport } from '../server/export/verify';
import { safeName, type Manifest } from '../server/export/zip';
import { spec } from '../shared/recurrence/rule';
import { Clock, OWNER, call, nextCode, signInFully, testApp } from './helpers';

let t: Awaited<ReturnType<typeof testApp>>;
let full: Awaited<ReturnType<typeof signInFully>>;
let userId: number;
let taskId: number;
const secrets: string[] = [];
const PDF = Buffer.concat([Buffer.from('%PDF-1.4 inventory '), Buffer.from([0, 1, 2, 254, 255])]);
const ROOT = 'ash-tasks-export-2026-12-02';

async function run(uid: number, ...ops: Record<string, unknown>[]) {
  const rs = await runOps(t.db, uid, ops.map((o) => ({ id: randomUUID(), ...o })), { now: t.clock.now });
  rs.forEach((r, i) => { if (!r.ok) throw new Error(`${String(ops[i]!.type)}: ${JSON.stringify(r.error)}`); });
  return rs;
}
const download = async (cookie = full.cookie) => {
  const res = await t.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: `ash_tasks_session=${cookie}` } });
  return { status: res.statusCode, headers: res.headers, body: new Uint8Array(res.rawPayload), json: () => res.json() as { error: { code: string } } };
};
const unzip = (zip: Uint8Array) => {
  const out = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(unzipSync(zip))) out.set(k.slice(ROOT.length + 1), v);
  return out;
};
const text = (files: Map<string, Uint8Array>, p: string) => new TextDecoder().decode(files.get(p));

beforeAll(async () => {
  t = await testApp({ clock: new Clock(Date.parse('2026-12-02T15:00:00Z')) });
  full = await signInFully(t);
  userId = (await t.db.one<{ id: number }>(`SELECT id FROM users WHERE email = $1`, [OWNER.email]))!.id;
  const k = { area: randomUUID(), project: randomUUID(), person: randomUUID(), field: randomUUID(), task: randomUUID() };
  await run(userId,
    { type: 'area.create', key: k.area, fields: { name: 'Home', standard: 'Tidy and working' } },
    { type: 'project.create', key: k.project, fields: { name: 'Garage', areaId: `k:${k.area}`, outcome: 'A clear garage' } },
    { type: 'person.create', key: k.person, fields: { name: 'Priya Navarro', relationship: 'neighbour', contacts: [{ kind: 'email', value: 'priya@example.com', label: '' }] } },
    { type: 'field.create', key: k.field, fields: { name: 'Cost', type: 'number' } },
    { type: 'task.create', key: k.task, fields: {
      title: 'Send Priya the garage inventory', projectId: `k:${k.project}`, deadlineDate: '2026-12-04', estimateMin: 30, description: 'List the boxes\nand the bikes',
      people: [{ personId: `k:${k.person}`, role: 'promised_to' }], tags: ['errands'], fields: { [`k:${k.field}`]: 40 } } },
    { type: 'checklist.add', taskRef: `k:${k.task}`, key: randomUUID(), text: 'Count the boxes', rank: 'a' },
    { type: 'note.create', key: randomUUID(), fields: { personId: `k:${k.person}`, body: 'Prefers texts after 6pm', kind: 'note' } },
    { type: 'task.create', key: randomUUID(), fields: { title: '=HYPERLINK("http://evil.example","click")' } },
    { type: 'task.create', key: randomUUID(), fields: { title: 'Fix the porch light', status: 'done' } },
    { type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: 'Water the plants' }, rule: spec({ startDate: '2026-11-25', freq: 'daily' }) },
    { type: 'event.create', key: randomUUID(), fields: { title: 'Dentist', startAt: '2026-12-10T15:00:00Z', endAt: '2026-12-10T16:00:00Z', tz: 'America/New_York' } },
    { type: 'block.create', key: randomUUID(), taskRef: `k:${k.task}`, fields: { startAt: '2026-12-03T14:00:00Z', endAt: '2026-12-03T15:00:00Z' } },
    { type: 'time.add', taskRef: `k:${k.task}`, minutes: 25 },
  );
  taskId = (await t.db.one<{ id: number }>(`SELECT id FROM tasks WHERE user_id = $1 AND title = 'Send Priya the garage inventory'`, [userId]))!.id;
  const up = await t.app.inject({
    method: 'POST', url: `/api/attachments?task=${taskId}&name=${encodeURIComponent('inventory.pdf')}&key=${randomUUID()}`, payload: PDF,
    headers: { 'content-type': 'application/octet-stream', 'x-file-type': 'application/pdf', 'x-ash-tasks': '1', cookie: `ash_tasks_session=${full.cookie}` },
  });
  expect(up.statusCode).toBe(200);

  // credentials of every kind, which must never appear
  const token = await call(t.app, { url: '/api/tokens', body: { name: 'Shortcut', scopes: ['capture'] }, cookie: full.cookie });
  const feed = await call(t.app, { url: '/api/calendar/feed', body: {}, cookie: full.cookie });
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJ_0123456789';
  expect((await call(t.app, { method: 'PUT', url: '/api/notify/discord', body: { url: webhook }, cookie: full.cookie })).status).toBe(200);
  const hash = (await t.db.one<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [userId]))!.password_hash;
  secrets.push(OWNER.password, hash, full.secret, full.cookie, String(token.json.token), String(feed.json.url).split('/ics/')[1]!.replace('.ics', ''), webhook, ...full.recoveryCodes);

  // another account, with its own data
  const other = (await t.db.one<{ id: number }>(`INSERT INTO users (email, password_hash) VALUES ('other@example.com', 'x') RETURNING id`))!.id;
  await run(other, { type: 'task.create', key: randomUUID(), fields: { title: 'Stranger’s secret plan' } });
});
afterAll(async () => { await t.app.close(); await t.db.close(); });

describe('the export', () => {
  let zip: Uint8Array;
  let files: Map<string, Uint8Array>;
  beforeAll(async () => {
    const r = await download();
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="${ROOT}.zip"`);
    expect(r.headers['cache-control']).toBe('no-store');
    zip = r.body;
    files = unzip(zip);
  });

  it('checks itself: every file in the manifest and SHA256SUMS, with the right hash', () => {
    const v = verifyExport(zip);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    const m = JSON.parse(text(files, 'manifest.json')) as Manifest;
    expect(m).toMatchObject({ format: 'ash-tasks-export', version: 1, account: { email: OWNER.email, timeZone: expect.any(String) } });
    expect(m.files.map((f) => f.path)).toEqual(expect.arrayContaining(['README.md', 'data/tasks.json', 'csv/tasks.csv', 'readable/open-tasks.md', 'calendar/ash-tasks.ics']));
    expect(text(files, 'SHA256SUMS').trim().split('\n')).toHaveLength(m.files.length + 1);
  });

  it('holds every table that’s yours, and says why the rest aren’t there', async () => {
    const all = (await t.db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`)).map((r) => r.table_name);
    const exported = new Set(BACKUP_TABLES.map((s) => s.name));
    expect(all.filter((n) => !exported.has(n) && !(n in NOT_EXPORTED))).toEqual([]);
    expect(Object.keys(NOT_EXPORTED).filter((n) => exported.has(n))).toEqual([]);
    for (const name of exported) expect(files.has(`data/${name}.json`), name).toBe(true);
    const m = JSON.parse(text(files, 'manifest.json')) as Manifest;
    expect(m.notIncluded.map((x) => x.what)).toEqual(expect.arrayContaining(Object.keys(NOT_EXPORTED)));
    const tasks = JSON.parse(text(files, 'data/tasks.json')) as { title: string }[];
    expect(tasks.map((x) => x.title)).toEqual(expect.arrayContaining(['Send Priya the garage inventory', 'Fix the porch light']));
  });

  it('has no credentials and nothing of another account’s', () => {
    const all = [...files.entries()].filter(([p]) => !p.startsWith('attachments/')).map(([, b]) => new TextDecoder().decode(b)).join('\n');
    for (const s of secrets) expect(all.includes(s), `found ${s.slice(0, 12)}…`).toBe(false);
    expect(all).not.toContain('Stranger’s secret plan');
    expect(all).not.toContain('other@example.com');
    for (const [p, b] of files) {
      if (!p.startsWith('data/')) continue;
      for (const row of JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>[]) {
        for (const col of Object.keys(row)) expect(SECRET_COLUMN.test(col), `${p}: ${col}`).toBe(false);
      }
    }
  });

  it('is readable: CSVs with names, Markdown by project, a calendar file, attachments in folders', () => {
    const tasksCsv = text(files, 'csv/tasks.csv');
    expect(tasksCsv.split('\r\n')[0]).toMatch(/^ID,Title,Status,/);
    expect(tasksCsv).toMatch(/Send Priya the garage inventory,open,task,normal,,Garage,,,,,2026-12-04,,30,25,You promised Priya Navarro,errands,0 of 1 done,/);
    // a title a spreadsheet would run is saved as text
    expect(tasksCsv).toContain('"\'=HYPERLINK(""http://evil.example"",""click"")"');
    expect(text(files, 'csv/commitments.csv')).toContain('Send Priya the garage inventory,You promised,Priya Navarro,open,2026-12-04');
    expect(text(files, 'csv/time-entries.csv')).toMatch(/Send Priya the garage inventory,.*,25,/);
    expect(text(files, 'csv/custom-field-values.csv')).toContain('Send Priya the garage inventory,Cost,40');

    const open = text(files, 'readable/open-tasks.md');
    expect(open).toContain('## Project: Garage');
    expect(open).toContain('- [ ] Send Priya the garage inventory — due 2026-12-04 · ~30 min · You promised Priya Navarro');
    expect(open).toContain('  - [ ] Count the boxes');
    expect(text(files, 'readable/finished/2026.md')).toMatch(/- \[x\] 2026-12-02 Fix the porch light/);
    const people = text(files, 'readable/people.md');
    expect(people).toContain('## Priya Navarro');
    expect(people).toContain('- You promised: Send Priya the garage inventory — due 2026-12-04');
    expect(people).toContain('Prefers texts after 6pm');
    expect(text(files, 'readable/routines.md')).toMatch(/## Water the plants\n\n\*\*Schedule:\*\* (?!not set)/);

    const ics = text(files, 'calendar/ash-tasks.ics');
    expect(ics).toContain('SUMMARY:Dentist');
    expect(ics).toContain('SUMMARY:Send Priya the garage inventory');
    const pdf = files.get(`attachments/tasks/${taskId} Send Priya the garage inventory/inventory.pdf`);
    expect(pdf && Buffer.from(pdf).equals(PDF)).toBe(true);
    expect(text(files, 'README.md')).toMatch(/An export isn't a backup/);
  });

  it('catches a changed, missing or extra file, and a broken zip', () => {
    const entries = unzipSync(zip);
    const changed = { ...entries, [`${ROOT}/data/tasks.json`]: new TextEncoder().encode('[]') };
    expect(verifyExport(zipSync(changed)).problems).toContain('data/tasks.json has changed since the export was made.');
    const missing = { ...entries };
    delete missing[`${ROOT}/csv/people.csv`];
    expect(verifyExport(zipSync(missing)).problems).toContain('csv/people.csv is listed but missing.');
    const extra = { ...entries, [`${ROOT}/csv/extra.csv`]: new TextEncoder().encode('x') };
    expect(verifyExport(zipSync(extra)).problems).toContain('csv/extra.csv isn\'t listed in SHA256SUMS.');
    expect(verifyExport(zip.subarray(0, zip.length - 100)).ok).toBe(false);
  });
});

describe('asking for it', () => {
  it('needs a recent second factor; a stranger gets nothing', async () => {
    // the code was entered more than ten minutes ago (the check reads the real clock)
    await t.db.query(`UPDATE sessions SET mfa_at = now() - interval '11 minutes' WHERE user_id = $1`, [userId]);
    const late = await download();
    expect(late.status).toBe(403);
    expect(late.json().error.code).toBe('reauth');
    expect((await call(t.app, { url: '/api/export/check', body: {}, cookie: full.cookie })).status).toBe(403);
    expect((await call(t.app, { url: '/api/auth/reauth', body: { code: nextCode(t, full.secret) }, cookie: full.cookie })).status).toBe(200);
    expect((await call(t.app, { url: '/api/export/check', body: {}, cookie: full.cookie })).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/export' })).statusCode).toBe(401);
  });

  it('is in your history', async () => {
    expect(await t.db.one(`SELECT action FROM activity_log WHERE user_id = $1 AND action = 'exported' LIMIT 1`, [userId])).toEqual({ action: 'exported' });
  });

  it('still completes when an attachment’s file is gone, and says which', async () => {
    await t.db.query(`DELETE FROM blobs WHERE user_id = $1`, [userId]);
    const r = await download();
    expect(r.status).toBe(200);
    const v = verifyExport(r.body);
    expect(v.ok).toBe(true);
    expect(v.manifest!.attachments).toEqual({ included: 0, missing: [{ id: expect.any(Number), filename: 'inventory.pdf' }] });
  });
});

describe('file names', () => {
  it('are safe on every system', () => {
    expect(safeName('../Lease: final?.pdf')).toBe('Lease final .pdf');
    expect(safeName('  ...  ')).toBe('untitled');
    expect(safeName('CON.txt')).toBe('_CON.txt');
    expect(safeName('a'.repeat(200), 10)).toBe('aaaaaaaaaa');
    expect(safeName('Ünïcödé ✓')).toBe('Ünïcödé ✓');
  });
});
