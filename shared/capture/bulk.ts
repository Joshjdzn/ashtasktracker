// Bulk capture: a pasted list becomes many tasks at once (docs/product.md CAP-4).
//
//   Packing:                      ← a heading: in a project, a section; elsewhere, a parent task
//   - kitchen boxes               ← bullets and numbers are stripped
//     - wrap the glasses          ← indented: a subtask of the line above
//   - books by fri #packing       ← each line is parsed on its own (dates, tags, people…)
//
// "Apply to all" text ("+Move ^Home by sat") is parsed once and fills in what a
// line doesn't say for itself. A line's own words always win.

import { type CaptureContext, type ParsedCapture, parseCapture } from './parse';

export const MAX_BULK_LINES = 200;

export interface BulkLine {
  /** the line as typed, without indentation or bullet */
  text: string;
  depth: number;
  heading: boolean;
}

export interface BulkItem {
  line: BulkLine;
  parsed: ParsedCapture;
  /** index of the item this one sits under (a heading or a less-indented line), or null */
  parent: number | null;
}

const BULLET = /^(?:[-*•‣◦▪–]|\d{1,3}[.)]|[a-z][.)]|\[[ xX✓]?\])\s+/u;

export function splitLines(raw: string): BulkLine[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/\t/g, '  ').replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '');
  const indents = lines.map((l) => l.length - l.trimStart().length);
  const steps = [...new Set(indents.filter((n) => n > 0))].sort((a, b) => a - b);
  const unit = steps[0] ?? 2;
  return lines.slice(0, MAX_BULK_LINES).map((l, i) => {
    let text = l.trim();
    const hadBullet = BULLET.test(text);
    text = text.replace(BULLET, '').trim();
    const heading = !hadBullet && /:$/.test(text) && text.length > 1;
    if (heading) text = text.slice(0, -1).trim();
    return { text, depth: Math.round(indents[i]! / unit), heading };
  }).filter((l) => l.text !== '');
}

export function parseBulk(raw: string, applyToAll: string, ctx: CaptureContext): { items: BulkItem[]; shared: ParsedCapture; truncated: boolean } {
  const lines = splitLines(raw);
  const shared = parseCapture(applyToAll, ctx);
  const items: BulkItem[] = [];
  const stack: { depth: number; index: number; heading: boolean }[] = [];
  lines.forEach((line, i) => {
    // a heading's lines sit under it even when they aren't indented
    while (stack.length && (stack[stack.length - 1]!.depth > line.depth || (stack[stack.length - 1]!.depth === line.depth && !(stack[stack.length - 1]!.heading && !line.heading)))) stack.pop();
    const parent = stack.length ? stack[stack.length - 1]!.index : null;
    items.push({ line, parsed: withShared(parseCapture(line.text, ctx), shared), parent });
    stack.push({ depth: line.depth, index: i, heading: line.heading });
  });
  const total = raw.split('\n').filter((l) => l.trim()).length;
  return { items, shared, truncated: total > MAX_BULK_LINES };
}

/** The line's own words win; "apply to all" fills the gaps. */
function withShared(p: ParsedCapture, s: ParsedCapture): ParsedCapture {
  return {
    ...p,
    scheduled: p.scheduled ?? s.scheduled,
    deadline: p.deadline ?? s.deadline,
    available: p.available ?? s.available,
    priority: p.priority ?? s.priority,
    necessity: p.necessity ?? s.necessity,
    channel: p.channel ?? s.channel,
    estimateMin: p.estimateMin ?? s.estimateMin,
    project: p.project ?? s.project,
    area: p.area ?? s.area,
    someday: p.someday ?? s.someday,
    tags: [...p.tags, ...s.tags.filter((t) => !p.tags.some((x) => x.toLowerCase() === t.toLowerCase()))],
    people: [...p.people, ...s.people.filter((x) => !p.people.some((y) => y.name.toLowerCase() === x.name.toLowerCase()))],
  };
}
