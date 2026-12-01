// What another app shared (the manifest's share target: Android, and desktop
// Chrome once installed): a title, some text and a link, in whatever mix the
// sending app chose. The first real line becomes the task's title (quick add
// reads it as usual); everything else, the link included, goes in its notes.

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

export function sharedText(title: string | null, text: string | null, url: string | null): { line: string; notes: string } {
  // many apps put the link in the text rather than in url
  const link = (url ?? '').trim() || (text ?? '').match(/https?:\/\/\S+/)?.[0] || '';
  const words = (text ?? '').split(/\r?\n/).map((l) => (link ? l.replace(link, '') : l).trim()).filter(Boolean);
  const t = squash(title ?? '');
  const line = (t || squash(words[0] ?? '') || link).slice(0, 200);
  const notes = (t ? words : words.slice(1)).filter((l) => squash(l) !== line);
  if (link && link !== line) notes.push(link);
  return { line, notes: [...new Set(notes)].join('\n') };
}
