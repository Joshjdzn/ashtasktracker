// The complete export (R30) as one .zip, streamed as it's made:
//
//   ash-tasks-export-YYYY-MM-DD/
//     README.md          what's here, how to check it, and how it differs from a backup
//     manifest.json      format and version, your account, counts, every file with its size and SHA-256
//     SHA256SUMS         the same checksums, for `sha256sum -c` (or `shasum -a 256 -c`)
//     data/<table>.json  every row of yours, every column but credentials (the complete record)
//     csv/*.csv          the main records with names instead of ids, for a spreadsheet
//     readable/*.md      open tasks, finished tasks by year, projects, people, routines, notes
//     calendar/ash-tasks.ics   your appointments and time blocks, for any calendar app
//     attachments/…      your files, in a folder per task or project
//
// Nothing here is encrypted and nothing is a credential: it's yours to keep and
// read anywhere. The encrypted backup is a different thing: it restores Ash
// Tasks itself (server/backup).

import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { Zip, type ZipInputFile, ZipPassThrough } from 'fflate';
import type { Db } from '../db/db';
import { SCHEMA_VERSION } from '../db/migrate';
import type { Row } from '../backup/snapshot';
import { readBlob } from '../backup/blobs';
import { exportCalendar } from '../calendar/ics';
import { civilOf } from '../../shared/time/zone';
import { NOT_EXPORTED, collect } from './collect';
import { csvFiles, markdownFiles } from './readable';

export const EXPORT_FORMAT = 'ash-tasks-export';
export const EXPORT_VERSION = 1;

export interface ManifestFile { path: string; bytes: number; sha256: string }
export interface Manifest {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  schemaVersion: string;
  createdAt: string;
  account: { email: string; displayName: string | null; timeZone: string };
  records: Record<string, number>;
  attachments: { included: number; missing: { id: number; filename: string }[] };
  files: ManifestFile[];
  notIncluded: { what: string; why: string }[];
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const utf8 = (s: string) => new TextEncoder().encode(s);

/** A file or folder name that's safe on Windows, macOS and Linux. */
export function safeName(s: string, max = 80): string {
  const clean = s.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  const cut = [...clean].slice(0, max).join('').replace(/[.\s]+$/, '');
  if (!cut) return 'untitled';
  // names Windows keeps for devices (CON, NUL, COM1, …), even with an extension
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cut) ? `_${cut}` : cut;
}

const README = (m: { createdAt: string; zone: string; email: string }) => `# Your Ash Tasks export

Made ${m.createdAt} for ${m.email}. Times in the readable files and the CSVs are
in ${m.zone}; the JSON keeps every instant in UTC (ISO 8601).

This is **everything that's yours** in Ash Tasks, in open formats, so you can
read it, search it or move it without Ash Tasks:

| Folder | What's in it |
|---|---|
| \`readable/\` | Your open tasks (by project), finished tasks (a file a year), projects and areas, people (with what's open between you and your notes), routines and every note, as Markdown |
| \`csv/\` | Tasks, routines and each time they were due, projects, areas, people, commitments, notes, recorded time, calendar events, time blocks, links between tasks and appointments, dependencies, checklists, custom fields, templates and your full history, for a spreadsheet |
| \`data/\` | The complete record: every row of every table, as JSON, including what's in the trash and every column except credentials. Ids connect the tables (\`tasks.project_id\` → \`projects.id\`) |
| \`calendar/ash-tasks.ics\` | The appointments you made here and your time blocks, for any calendar app |
| \`attachments/\` | Your files, in a folder per task or project |

## Check it's complete

\`manifest.json\` lists every file with its size and SHA-256. From this folder:

    sha256sum -c SHA256SUMS          (Linux)
    shasum -a 256 -c SHA256SUMS      (macOS)

Every line should say OK. With the Ash Tasks code, \`npm run export:verify -- <file.zip>\`
does the same and also checks the manifest.

## What isn't here, and why

Credentials never leave Ash Tasks in an export: your password, two-step
secrets, recovery codes, passkeys, API tokens, Google sign-in tokens, your
private calendar feed's address, your Discord webhook and the server's keys.
Bookkeeping isn't here either (sessions, reminders already sent, backup
records). The full list, with reasons, is in \`manifest.json\` → \`notIncluded\`.

## An export isn't a backup

This export is for **you**: open, unencrypted, readable anywhere. Keep it
somewhere private.

A **backup** (Settings → Backups) is for **restoring Ash Tasks itself** after
something goes wrong: it's encrypted with your backup key, holds what Ash
Tasks needs to come back exactly as it was, and only Ash Tasks can read it.
`;

/**
 * The export as zip chunks, made file by file (attachments are read one at a time).
 * `onDone` gets the manifest once the last byte is out.
 */
export async function* exportZip(db: Db, userId: number, now: Date, onDone?: (m: Manifest) => void): AsyncGenerator<Uint8Array> {
  const user = (await db.one<{ email: string; display_name: string | null; current_tz: string }>(`SELECT email, display_name, current_tz FROM users WHERE id = $1`, [userId]))!;
  const zone = user.current_tz;
  const root = `ash-tasks-export-${civilOf(now, zone).date}`;
  const out: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => { if (err) failed = err; else out.push(chunk); });
  const files: ManifestFile[] = [];
  const add = (path: string, data: Uint8Array, compress = true, listed = true) => {
    if (compress) {
      // compressed by Node's zlib (native: several times faster than fflate's own deflate at the same level), then
      // handed to the zip as a deflated entry with its size and CRC
      const f: ZipInputFile = { filename: `${root}/${path}`, size: data.length, crc: crc32(data), compression: 8, mtime: now };
      zip.add(f);
      f.ondata!(null, deflateRawSync(data, { level: 6 }), true);
    } else {
      const f = new ZipPassThrough(`${root}/${path}`);
      f.mtime = now;
      zip.add(f);
      f.push(data, true);
    }
    if (listed) files.push({ path, bytes: data.length, sha256: sha256(data) });
  };
  function* drain(): Generator<Uint8Array> {
    if (failed) throw failed;
    while (out.length) yield out.shift()!;
  }

  const tables = await collect(db, userId);
  add('README.md', utf8(README({ createdAt: now.toISOString(), zone, email: user.email })));
  yield* drain();
  for (const [name, rows] of Object.entries(tables)) {
    add(`data/${name}.json`, utf8(`${JSON.stringify(rows, null, 1)}\n`));
    yield* drain();
  }
  for (const files of [csvFiles(tables, zone), markdownFiles(tables, zone)]) {
    for (const f of files) {
      add(f.path, utf8(f.text));
      yield* drain();
    }
  }
  add('calendar/ash-tasks.ics', utf8(await exportCalendar(db, userId, now)));
  yield* drain();

  // attachments, a folder per task or project; names made safe and unique
  const titles = new Map<string, string>();
  for (const r of tables.tasks ?? []) titles.set(`task:${String(r.id)}`, String(r.title ?? ''));
  for (const r of tables.projects ?? []) titles.set(`project:${String(r.id)}`, String(r.name ?? ''));
  const used = new Set<string>();
  const missing: { id: number; filename: string }[] = [];
  let included = 0;
  for (const a of (tables.attachments ?? []).filter((r: Row) => r.deleted_at == null)) {
    const owner = a.task_id != null ? `tasks/${String(a.task_id)} ${safeName(titles.get(`task:${String(a.task_id)}`) ?? '', 60)}`
      : a.project_id != null ? `projects/${String(a.project_id)} ${safeName(titles.get(`project:${String(a.project_id)}`) ?? '', 60)}` : 'other';
    const name = safeName(String(a.filename ?? 'file'), 120);
    let path = `attachments/${owner}/${name}`;
    for (let i = 2; used.has(path.toLowerCase()); i++) {
      const dot = name.lastIndexOf('.');
      path = `attachments/${owner}/${dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`}`;
    }
    used.add(path.toLowerCase());
    const bytes = await readBlob(db, userId, String(a.sha256));
    if (!bytes) { missing.push({ id: Number(a.id), filename: String(a.filename ?? '') }); continue; }
    add(path, bytes, false);
    included++;
    yield* drain();
  }

  const manifest: Manifest = {
    format: EXPORT_FORMAT, version: EXPORT_VERSION, schemaVersion: SCHEMA_VERSION, createdAt: now.toISOString(),
    account: { email: user.email, displayName: user.display_name, timeZone: zone },
    records: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
    attachments: { included, missing },
    files,
    notIncluded: [
      { what: 'Credentials: your password, two-step secrets, recovery codes, passkeys, API tokens, Google sign-in tokens, your private calendar feed’s address, your Discord webhook', why: 'they unlock your account or services; an export is for your data' },
      ...Object.entries(NOT_EXPORTED).map(([what, why]) => ({ what, why })),
    ],
  };
  const manifestBytes = utf8(`${JSON.stringify(manifest, null, 2)}\n`);
  add('manifest.json', manifestBytes, true, false);
  const sums = [...files, { path: 'manifest.json', bytes: manifestBytes.length, sha256: sha256(manifestBytes) }].map((f) => `${f.sha256}  ${f.path}`).join('\n');
  add('SHA256SUMS', utf8(`${sums}\n`), true, false);
  zip.end();
  yield* drain();
  onDone?.(manifest);
}
