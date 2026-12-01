// Attachments: a file on a task or a project. The limits, and which files a
// browser may show inline (images only: anything else downloads, so a file
// can never run as a page of the app).

/** One file: 25 MB. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Everything you've attached, counted once per distinct file: 1 GB. */
export const QUOTA_BYTES = 1024 * 1024 * 1024;
/** Shown in the page (a thumbnail, a preview); every other type downloads. */
export const INLINE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export const isInline = (mime: string) => (INLINE_TYPES as readonly string[]).includes(mime.toLowerCase());

/** A file name safe to keep and to send back: no folders, no control characters, at most 255 characters. */
export function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = [...base].filter((ch) => { const c = ch.codePointAt(0)!; return c >= 32 && c !== 127; }).join('').trim().replace(/^\.+/, '');
  return (clean || 'file').slice(0, 255);
}

/** A content type as given, if it's a well-formed one; else a plain binary file. */
export function cleanMime(mime: string | undefined): string {
  const m = (mime ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(m) ? m : 'application/octet-stream';
}

export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
