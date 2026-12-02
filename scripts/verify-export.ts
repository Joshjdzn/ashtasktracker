// Check an export (R30): npm run export:verify -- ~/Downloads/ash-tasks-export-2026-12-02.zip
// Every file must be in the manifest and in SHA256SUMS with the right size and
// hash, with nothing missing and nothing extra. Exits 1 if anything is wrong.

import { readFileSync } from 'node:fs';
import { verifyExport } from '../server/export/verify';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run export:verify -- <ash-tasks-export-….zip>');
  process.exit(2);
}
const r = verifyExport(new Uint8Array(readFileSync(file)));
if (r.ok) {
  const m = r.manifest!;
  console.log(`OK: ${r.files} files, made ${m.createdAt} for ${m.account.email} (format ${m.format} v${m.version}, schema ${m.schemaVersion}).`);
  if (m.attachments.missing.length) console.log(`Note: ${m.attachments.missing.length} attachment(s) had no file on the server when it was made: ${m.attachments.missing.map((a) => a.filename).join(', ')}`);
} else {
  console.error(`Problems (${r.problems.length}):`);
  for (const p of r.problems) console.error(`  - ${p}`);
  process.exit(1);
}
