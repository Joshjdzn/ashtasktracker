// Checking an export (R30): every file is listed in the manifest and in
// SHA256SUMS with the right size and hash, nothing is missing, nothing extra.
// Used by the tests and by `npm run export:verify -- <file.zip>`; without the
// code, `sha256sum -c SHA256SUMS` in the unzipped folder does the hash part.

import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { EXPORT_FORMAT, EXPORT_VERSION, type Manifest } from './zip';

export interface VerifyResult { ok: boolean; problems: string[]; manifest: Manifest | null; files: number }

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export function verifyExport(zipBytes: Uint8Array): VerifyResult {
  const problems: string[] = [];
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes);
  } catch (err) {
    return { ok: false, problems: [`It isn't a readable zip file (${(err as Error).message}).`], manifest: null, files: 0 };
  }
  const names = Object.keys(entries).filter((n) => !n.endsWith('/'));
  const roots = new Set(names.map((n) => n.split('/')[0]));
  if (roots.size !== 1) return { ok: false, problems: ['It should hold one folder, ash-tasks-export-…'], manifest: null, files: names.length };
  const root = [...roots][0]!;
  const files = new Map(names.map((n) => [n.slice(root.length + 1), entries[n]!]));
  const text = (p: string) => (files.has(p) ? new TextDecoder().decode(files.get(p)) : null);

  const sums = text('SHA256SUMS');
  const rawManifest = text('manifest.json');
  if (sums == null) problems.push('SHA256SUMS is missing.');
  if (rawManifest == null) problems.push('manifest.json is missing.');
  let manifest: Manifest | null = null;
  try {
    manifest = rawManifest == null ? null : (JSON.parse(rawManifest) as Manifest);
  } catch {
    problems.push('manifest.json isn’t valid JSON.');
  }
  if (manifest && (manifest.format !== EXPORT_FORMAT || manifest.version !== EXPORT_VERSION)) problems.push(`manifest.json says ${String(manifest.format)} version ${String(manifest.version)}, not ${EXPORT_FORMAT} version ${EXPORT_VERSION}.`);

  const listed = new Set<string>(['SHA256SUMS']);
  for (const line of (sums ?? '').split('\n').filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) { problems.push(`SHA256SUMS has a line it can't read: ${line.slice(0, 80)}`); continue; }
    const [, hash, path] = m as unknown as [string, string, string];
    listed.add(path);
    const f = files.get(path);
    if (!f) problems.push(`${path} is listed but missing.`);
    else if (sha256(f) !== hash) problems.push(`${path} has changed since the export was made.`);
  }
  for (const f of manifest?.files ?? []) {
    const got = files.get(f.path);
    if (!got) { if (!problems.some((p) => p.startsWith(`${f.path} `))) problems.push(`${f.path} is in the manifest but missing.`); continue; }
    if (got.length !== f.bytes || sha256(got) !== f.sha256) { if (!problems.some((p) => p.startsWith(`${f.path} `))) problems.push(`${f.path} doesn't match the manifest.`); }
    if (!listed.has(f.path)) problems.push(`${f.path} is in the manifest but not in SHA256SUMS.`);
  }
  const inManifest = new Set([...(manifest?.files ?? []).map((f) => f.path), 'manifest.json', 'SHA256SUMS']);
  for (const p of files.keys()) {
    if (!listed.has(p)) problems.push(`${p} isn't listed in SHA256SUMS.`);
    else if (manifest && !inManifest.has(p)) problems.push(`${p} isn't listed in the manifest.`);
  }
  return { ok: problems.length === 0, problems, manifest, files: files.size };
}
