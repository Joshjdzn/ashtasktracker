// Quick capture: one line of plain words becomes a task. It runs in the browser
// (chips appear as you type) and on the server (Shortcuts and the API), with
// the same answers. docs/product.md §7.
//
//   "Pay rent by fri 5pm #home !high ~10m"      → deadline Fri 17:00, #home, high, ~10 min
//   "call @Mom back tomorrow 3pm"               → scheduled tomorrow 15:00, with Mom
//   "send the recipe for @Mom"                  → a promise to Mom
//   "ask @Sam to book the venue by friday"      → Sam does it, deadline Friday
//   "renew registration after 3/1 +Car"         → available from 3/1, project Car
//   "reply to @Sam on whatsapp"                 → a reply owed on WhatsApp
//
// Rules that keep it trustworthy:
//   · no word is ever dropped: anything not understood stays in the title, and
//     what is understood shows as a chip you can remove (removing puts the words back)
//   · each date is recognised by its marker: "by"/"due" → deadline, "after"/"from"
//     → available from, otherwise scheduled. Only the first of each kind is taken.
//   · short weekday names ("sun", "wed") only count after a marker or at the end,
//     because they're also ordinary words

import { addDays, fromParts, isRealDate, parts, weekdayOf, daysInMonth } from '../time/civil';
import type { Channel, Necessity, Priority, Ref, Role } from '../tasks/model';

export type DateKind = 'scheduled' | 'deadline' | 'available' | 'followUp';
export type TokenKind = DateKind | 'tag' | 'project' | 'area' | 'person' | 'priority' | 'necessity' | 'estimate' | 'duration' | 'channel' | 'someday';

export interface CaptureToken {
  kind: TokenKind;
  /** the words it came from, and where (for chips, and to put them back when a chip is removed) */
  text: string;
  start: number;
  end: number;
}

export interface When { date: string; time: string | null }

export interface ParsedCapture {
  title: string;
  tokens: CaptureToken[];
  scheduled?: When;
  deadline?: When;
  available?: When;
  /** "follow up fri": when to come back to it */
  followUp?: When;
  durationMin?: number;
  estimateMin?: number;
  priority?: Priority;
  necessity?: Necessity;
  channel?: Channel;
  someday?: boolean;
  waiting?: boolean;
  tags: string[];
  project?: { name: string; id: Ref | null };
  area?: { name: string; id: Ref | null };
  people: { name: string; id: Ref | null; role: Role }[];
}

export interface CaptureContext {
  /** your logical date, 'YYYY-MM-DD' */
  today: string;
  /** the wall time now, 'HH:MM' (a time alone that has passed means tomorrow) */
  now: string;
  /** 0 = Sunday */
  weekStart: number;
  projects: { id: Ref; name: string }[];
  areas: { id: Ref; name: string }[];
  people: { id: Ref; name: string }[];
}

export interface Span { start: number; end: number }

// ── vocabulary ────────────────────────────────────────────────────────────

const WEEKDAY: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, weds: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
};
const MONTH: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const PART_OF_DAY: Record<string, string> = { morning: '09:00', noon: '12:00', midday: '12:00', afternoon: '14:00', evening: '19:00', night: '21:00', midnight: '23:59' };
const DEADLINE_MARKERS = ['due by', 'due on', 'due', 'by', 'before', 'deadline'];
const AVAILABLE_MARKERS = ['not before', 'available from', 'available', 'starting', 'from', 'after'];
const SCHEDULED_MARKERS = ['on', 'at', 'for'];
const FOLLOW_UP_MARKERS = ['follow up on', 'follow up', 'follow-up', 'check back on', 'check back', 'chase'];
/** "about Saturday" talks about a day; it doesn't schedule anything */
const NOT_A_DATE = /(?:^|\s)(?:re|about|regarding|re:)\s+$/;
const CHANNEL_WORDS: Record<string, Channel> = { whatsapp: 'whatsapp', imessage: 'imessage', text: 'text', sms: 'text', email: 'email', 'e-mail': 'email', discord: 'discord', phone: 'call', call: 'call' };

const WD = Object.keys(WEEKDAY).sort((a, b) => b.length - a.length).join('|');
const MO = Object.keys(MONTH).sort((a, b) => b.length - a.length).join('|');
const B = '(?<![\\p{L}\\p{N}@#+^~!/:])'; // a word start that isn't part of another token
const E = '(?![\\p{L}\\p{N}])'; // a word end

const DATE_PATTERNS: { re: RegExp; resolve: (m: RegExpExecArray, c: CaptureContext) => string | null; weak?: (m: RegExpExecArray) => boolean }[] = [
  { re: re(`(today|tonight|tomorrow|tmrw|tmr)`), resolve: (m, c) => (m[1] === 'today' || m[1] === 'tonight' ? c.today : addDays(c.today, 1)) },
  { re: re(`(this|next)\\s+(weekend|week|month)`), resolve: (m, c) => relWeekish(m[1]!, m[2]!, c) },
  { re: re(`(?:this|next)\\s+(${WD})`), resolve: (m, c) => weekdayIn(m[0].startsWith('next') ? 1 : 0, WEEKDAY[m[1]!]!, c) },
  { re: re(`in\\s+(\\d{1,3}|a|an|one|two|three)\\s+(days?|weeks?|months?)`), resolve: (m, c) => inN(m[1]!, m[2]!, c) },
  { re: re(`(\\d{4})-(\\d{2})-(\\d{2})`), resolve: (m) => real(Number(m[1]), Number(m[2]), Number(m[3])) },
  { re: re(`(\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{2}|\\d{4}))?`), resolve: (m, c) => monthDay(Number(m[1]), Number(m[2]), m[3], c) },
  { re: re(`(${MO})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`), resolve: (m, c) => monthDay(MONTH[m[1]!]!, Number(m[2]), m[3], c) },
  { re: re(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MO})(?:,?\\s+(\\d{4}))?`), resolve: (m, c) => monthDay(MONTH[m[2]!]!, Number(m[1]), m[3], c) },
  { re: re(`the\\s+(\\d{1,2})(?:st|nd|rd|th)`), resolve: (m, c) => nextDayOfMonth(Number(m[1]), c) },
  { re: re(`(${WD})`), resolve: (m, c) => weekdayIn(0, WEEKDAY[m[1]!]!, c), weak: (m) => m[1]!.length <= 5 && !m[1]!.endsWith('day') },
];
const TIME_PATTERNS: { re: RegExp; resolve: (m: RegExpExecArray) => string | null; weak?: (m: RegExpExecArray) => boolean }[] = [
  { re: re(`(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)`), resolve: (m) => h12(Number(m[1]), Number(m[2] ?? 0), m[3]!.startsWith('p')) },
  { re: re(`(?:at\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)`), resolve: (m) => hm(Number(m[1]), Number(m[2])) },
  { re: re(`at\\s+(\\d{1,2})`), resolve: (m) => { const h = Number(m[1]); return h >= 1 && h <= 12 ? hm(h <= 7 || h === 12 ? (h === 12 ? 12 : h + 12) : h, 0) : null; } },
  // "movie night" isn't a time: a part of the day counts with a lead-in, or right after a date ("tomorrow morning")
  { re: re(`(?:in\\s+the\\s+|at\\s+|this\\s+|by\\s+)?(morning|noon|midday|afternoon|evening|night|midnight)`), resolve: (m) => PART_OF_DAY[m[1]!] ?? null, weak: (m) => !/^(in|at|this|by)\s/.test(m[0]) },
];

function re(body: string): RegExp {
  return new RegExp(`${B}${body}${E}`, 'giu');
}
const hm = (h: number, m: number) => (h >= 0 && h < 24 && m >= 0 && m < 60 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` : null);
const h12 = (h: number, m: number, pm: boolean) => (h >= 1 && h <= 12 ? hm((h % 12) + (pm ? 12 : 0), m) : null);
const real = (y: number, m: number, d: number) => { const s = fromParts(y, m, d); return isRealDate(s) ? s : null; };

function monthDay(month: number, day: number, yearText: string | undefined, c: CaptureContext): string | null {
  const t = parts(c.today);
  if (yearText) return real(yearText.length === 2 ? 2000 + Number(yearText) : Number(yearText), month, day);
  const thisYear = real(t.y, month, day);
  if (!thisYear) return real(t.y + 1, month, day);
  // more than a month in the past: they mean next year
  return thisYear < addDays(c.today, -30) ? real(t.y + 1, month, day) : thisYear;
}

function nextDayOfMonth(day: number, c: CaptureContext): string | null {
  if (day < 1 || day > 31) return null;
  let { y, m } = parts(c.today);
  for (let i = 0; i < 13; i++) {
    if (day <= daysInMonth(y, m)) {
      const d = fromParts(y, m, day);
      if (d >= c.today) return d;
    }
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return null;
}

/** The start of the week containing `date`, by your week start. */
function weekStartOf(date: string, weekStart: number): string {
  return addDays(date, -((weekdayOf(date) - weekStart + 7) % 7));
}

/** `wd` in this week (offset 0: the next one from today, today included) or the week after (offset 1). */
function weekdayIn(offset: 0 | 1, wd: number, c: CaptureContext): string {
  if (offset === 0) return addDays(c.today, (wd - weekdayOf(c.today) + 7) % 7);
  const nextWeek = addDays(weekStartOf(c.today, c.weekStart), 7);
  return addDays(nextWeek, (wd - c.weekStart + 7) % 7);
}

function relWeekish(which: string, unit: string, c: CaptureContext): string {
  if (unit === 'weekend') {
    // this weekend's Saturday (yesterday, on a Sunday); next weekend is the one after
    const saturday = weekdayOf(c.today) === 0 ? addDays(c.today, -1) : weekdayIn(0, 6, c);
    return which === 'this' ? (weekdayOf(c.today) === 0 ? c.today : saturday) : addDays(saturday, 7);
  }
  if (unit === 'week') return which === 'this' ? c.today : addDays(weekStartOf(c.today, c.weekStart), 7);
  const { y, m } = parts(c.today);
  return which === 'this' ? c.today : m === 12 ? fromParts(y + 1, 1, 1) : fromParts(y, m + 1, 1);
}

function inN(nText: string, unit: string, c: CaptureContext): string | null {
  const n = ({ a: 1, an: 1, one: 1, two: 2, three: 3 } as Record<string, number>)[nText] ?? Number(nText);
  if (!Number.isFinite(n) || n < 0 || n > 999) return null;
  if (unit.startsWith('day')) return addDays(c.today, n);
  if (unit.startsWith('week')) return addDays(c.today, n * 7);
  const { y, m, d } = parts(c.today);
  const total = m - 1 + n, ny = y + Math.floor(total / 12), nm = (total % 12) + 1;
  return fromParts(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

// ── the parser ────────────────────────────────────────────────────────────

interface Hit { start: number; end: number; kind: TokenKind; apply: (p: ParsedCapture) => void; consume: Span[] }

export function parseCapture(input: string, ctx: CaptureContext, opts: { ignore?: Span[] } = {}): ParsedCapture {
  const text = input.replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  const taken: Span[] = [...(opts.ignore ?? [])];
  const hits: Hit[] = [];
  const free = (s: number, e: number) => !taken.some((t) => s < t.end && e > t.start);
  const take = (h: Hit) => { hits.push(h); taken.push({ start: h.start, end: h.end }); };
  const out: ParsedCapture = { title: '', tokens: [], tags: [], people: [] };

  // explicit symbols first: they're unambiguous
  matchSymbol(text, /(^|\s)\+(?:"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}_&'.-]*))/gu, ctx.projects, free, take, 'project', (p, name, id) => { p.project ??= { name, id }; });
  matchSymbol(text, /(^|\s)\^(?:"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}_&'.-]*))/gu, ctx.areas, free, take, 'area', (p, name, id) => { p.area ??= { name, id }; });
  for (const m of text.matchAll(/(^|\s)#([\p{L}\p{N}][\p{L}\p{N}_/-]*)/gu)) {
    const s = m.index! + m[1]!.length, e = s + 1 + m[2]!.length;
    if (!free(s, e)) continue;
    const tag = m[2]!;
    take({ start: s, end: e, kind: 'tag', consume: [{ start: s, end: e }], apply: (p) => { if (!p.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) p.tags.push(tag); } });
  }
  for (const m of text.matchAll(/(^|\s)!(urgent|high|normal|low|must|optional|opt|[1-4]|!{0,2})(?=\s|$)/giu)) {
    const s = m.index! + m[1]!.length, e = s + 1 + m[2]!.length;
    if (!free(s, e)) continue;
    const v = m[2]!.toLowerCase();
    if (v === 'must' || v === 'optional' || v === 'opt') {
      const nec: Necessity = v === 'must' ? 'must' : 'optional';
      take({ start: s, end: e, kind: 'necessity', consume: [{ start: s, end: e }], apply: (p) => { p.necessity ??= nec; } });
    } else {
      // ! high · !! urgent · !1–!4 · !urgent !high !normal !low
      const pr: Priority = ({ '': 'high', '!': 'urgent', '!!': 'urgent', urgent: 'urgent', high: 'high', normal: 'normal', low: 'low', 1: 'urgent', 2: 'high', 3: 'normal', 4: 'low' } as Record<string, Priority>)[v] ?? 'normal';
      take({ start: s, end: e, kind: 'priority', consume: [{ start: s, end: e }], apply: (p) => { p.priority ??= pr; } });
    }
  }
  for (const m of text.matchAll(/(^|\s)~(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?(?=\s|$)/giu)) {
    const s = m.index! + m[1]!.length, e = m.index! + m[0].length;
    if (!free(s, e)) continue;
    const mins = toMinutes(Number(m[2]), m[3]);
    if (mins === null) continue;
    take({ start: s, end: e, kind: 'estimate', consume: [{ start: s, end: e }], apply: (p) => { p.estimateMin ??= mins; } });
  }
  for (const m of lower.matchAll(/(^|\s)for\s+(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)(?=\s|$)/gu)) {
    const s = m.index! + m[1]!.length, e = m.index! + m[0].length;
    if (!free(s, e)) continue;
    const mins = toMinutes(Number(m[2]), m[3]);
    if (mins === null || mins > 1440) continue;
    take({ start: s, end: e, kind: 'duration', consume: [{ start: s, end: e }], apply: (p) => { p.durationMin ??= mins; } });
  }
  // "on WhatsApp", "via email", ">call" ("on call" is an ordinary phrase, so call needs the ">")
  for (const m of lower.matchAll(/(^|\s)(?:(?:on|via|over|by)\s+(whatsapp|imessage|text|sms|email|e-mail|discord|phone)|>(whatsapp|imessage|text|sms|email|e-mail|discord|phone|call))(?=\s|$|[.,!?])/gu)) {
    const s = m.index! + m[1]!.length, e = m.index! + m[0].length;
    if (!free(s, e)) continue;
    const ch = CHANNEL_WORDS[(m[2] ?? m[3])!]!;
    take({ start: s, end: e, kind: 'channel', consume: [{ start: s, end: e }], apply: (p) => { p.channel ??= ch; } });
  }
  for (const m of lower.matchAll(/(^|\s)(someday|some day|maybe later)(?=\s|$)/gu)) {
    const s = m.index! + m[1]!.length, e = m.index! + m[0].length;
    if (!free(s, e)) continue;
    take({ start: s, end: e, kind: 'someday', consume: [{ start: s, end: e }], apply: (p) => { p.someday = true; } });
  }

  // people: the name stays in the title (only "@" goes); the role comes from the words before it
  for (const m of text.matchAll(/(^|\s)@(?:"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}_'.-]*))/gu)) {
    const at = m.index! + m[1]!.length;
    const quoted = m[2];
    let name = quoted ?? m[3]!;
    let end = at + m[0].length - m[1]!.length;
    if (!quoted) {
      const longer = extendName(text, at + 1, ctx.people.map((p) => p.name));
      if (longer) { name = longer.name; end = longer.end; }
    }
    name = name.replace(/['’]s$/i, '').replace(/[.,!?]+$/, '');
    if (!free(at, end)) continue;
    const before = lower.slice(Math.max(0, at - 24), at);
    // "from" is a request ("fix the printer from @Mom"), unless you're getting
    // something from them ("get the deposit back from @Landlord", "pick up keys from @Sam")
    const getting = /(?:^|\s)(?:get|got|getting|pick(?:ing)?\s+up|collect|borrow|receive|fetch|grab|buy)\b/.test(lower.slice(0, at));
    const after = lower.slice(end, end + 12);
    const role: Role = /waiting\s+(?:on|for)\s+$/.test(before) || /^\s+owes?\s+(?:me|us)\b/.test(after) ? 'waiting_on'
      : /(?:^|\s)(?:promised(?:\s+to)?|promise(?:\s+to)?)\s+$/.test(before) ? 'promised_to'
      : /(?:^|\s)for\s+$/.test(before) ? 'for'
      : /(?:^|\s)(?:asked\s+by|requested\s+by|request\s+from|for\s+request\s+of)\s+$/.test(before) ? 'requester'
      : /(?:^|\s)from\s+$/.test(before) && !getting ? 'requester'
      : /(?:^|\s)(?:ask|have|get|tell|delegate\s+to)\s+$/.test(before) ? 'responsible'
      : 'involved';
    const known = ctx.people.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const displayName = known?.name ?? name;
    const consume: Span[] = quoted ? [{ start: at, end: at + 2 }, { start: end - 1, end }] : [{ start: at, end: at + 1 }];
    take({
      start: at, end, kind: 'person', consume,
      apply: (p) => {
        if (!p.people.some((x) => x.name.toLowerCase() === displayName.toLowerCase())) p.people.push({ name: displayName, id: known?.id ?? null, role });
        if (role === 'waiting_on') p.waiting = true;
      },
    });
  }

  // dates and times, grouped: [marker] date [at] time, or [marker] time [date]
  const dates: { s: number; e: number; date: string; weak: boolean }[] = [];
  for (const p of DATE_PATTERNS) {
    for (const m of lower.matchAll(p.re)) {
      const s = m.index!, e = s + m[0].length;
      const date = p.resolve(m as RegExpExecArray, ctx);
      if (date && free(s, e) && !dates.some((d) => s < d.e && e > d.s)) dates.push({ s, e, date, weak: p.weak?.(m as RegExpExecArray) ?? false });
    }
  }
  const times: { s: number; e: number; time: string; weak: boolean }[] = [];
  for (const p of TIME_PATTERNS) {
    for (const m of lower.matchAll(p.re)) {
      const s = m.index!, e = s + m[0].length;
      const time = p.resolve(m as RegExpExecArray);
      if (time && free(s, e) && !times.some((t) => s < t.e && e > t.s) && !dates.some((d) => s < d.e && e > d.s)) times.push({ s, e, time, weak: p.weak?.(m as RegExpExecArray) ?? false });
    }
  }
  dates.sort((a, b) => a.s - b.s);
  times.sort((a, b) => a.s - b.s);
  const usedTimes = new Set<number>();
  const groups: { s: number; e: number; date: string | null; time: string | null; weak: boolean }[] = [];
  for (const d of dates) {
    const after = times.find((t, i) => !usedTimes.has(i) && /^(?:\s*,?\s*(?:at\s+)?)$/.test(lower.slice(d.e, t.s)) && t.s >= d.e);
    const before = times.find((t, i) => !usedTimes.has(i) && /^\s*(?:on\s+)?$/.test(lower.slice(t.e, d.s)) && t.e <= d.s);
    const t = after ?? before;
    if (t) usedTimes.add(times.indexOf(t));
    groups.push({ s: Math.min(d.s, t?.s ?? d.s), e: Math.max(d.e, t?.e ?? d.e), date: d.date, time: t?.time ?? null, weak: d.weak });
  }
  times.forEach((t, i) => { if (!usedTimes.has(i) && !t.weak) groups.push({ s: t.s, e: t.e, date: null, time: t.time, weak: false }); });
  groups.sort((a, b) => a.s - b.s);

  const seen = new Set<DateKind>();
  for (const g of groups) {
    const marker = markerBefore(lower, g.s);
    const kind: DateKind = marker && DEADLINE_MARKERS.includes(marker.word) ? 'deadline' : marker && AVAILABLE_MARKERS.includes(marker.word) ? 'available'
      : marker && FOLLOW_UP_MARKERS.includes(marker.word) ? 'followUp' : 'scheduled';
    const atEnd = lower.slice(g.e).trim() === '' || /^[.,!?]/.test(lower.slice(g.e).trim());
    if (g.weak && !marker && !atEnd) continue; // "sun", "wed": ordinary words unless clearly a date
    if (NOT_A_DATE.test(lower.slice(0, g.s))) continue;
    if (seen.has(kind)) continue;
    const s = marker ? marker.start : g.s;
    if (!free(s, g.e)) continue;
    seen.add(kind);
    // a time alone that has already passed today means tomorrow ("by 9am" said at 10)
    const date = g.date ?? (g.time && g.time <= ctx.now ? addDays(ctx.today, 1) : ctx.today);
    const when: When = { date, time: g.time };
    take({ start: s, end: g.e, kind, consume: [{ start: s, end: g.e }], apply: (p) => { p[kind] = when; } });
  }

  // unambiguous platform words set the channel and stay in the title ("WhatsApp Sam about Saturday")
  if (!hits.some((h) => h.kind === 'channel')) {
    const m = /(?<![\p{L}])(whatsapp|imessage|discord)(?![\p{L}])/iu.exec(text);
    if (m) out.channel = CHANNEL_WORDS[m[1]!.toLowerCase()]!;
  }

  hits.sort((a, b) => a.start - b.start);
  for (const h of hits) {
    h.apply(out);
    out.tokens.push({ kind: h.kind, text: text.slice(h.start, h.end), start: h.start, end: h.end });
  }
  out.title = buildTitle(text, hits.flatMap((h) => h.consume));
  return out;
}

function matchSymbol(text: string, rx: RegExp, known: { id: Ref; name: string }[], free: (s: number, e: number) => boolean, take: (h: Hit) => void,
  kind: 'project' | 'area', apply: (p: ParsedCapture, name: string, id: Ref | null) => void) {
  for (const m of text.matchAll(rx)) {
    const s = m.index! + m[1]!.length;
    let name = m[2] ?? m[3]!;
    let e = m.index! + m[0].length;
    if (!m[2]) {
      const longer = extendName(text, s + 1, known.map((k) => k.name));
      if (longer) { name = longer.name; e = longer.end; } else {
        const prefix = known.filter((k) => k.name.toLowerCase().startsWith(name.toLowerCase()));
        if (prefix.length === 1) name = prefix[0]!.name;
      }
    }
    name = name.replace(/[.,!?]+$/, '');
    if (!free(s, e)) continue;
    const hit = known.find((k) => k.name.toLowerCase() === name.toLowerCase());
    take({ start: s, end: e, kind, consume: [{ start: s, end: e }], apply: (p) => apply(p, hit?.name ?? name, hit?.id ?? null) });
  }
}

/** The longest known name (several words) starting at `from`, if any. */
function extendName(text: string, from: number, names: string[]): { name: string; end: number } | null {
  const rest = text.slice(from).toLowerCase();
  let best: { name: string; end: number } | null = null;
  for (const n of names) {
    const ln = n.toLowerCase();
    if (rest.startsWith(ln) && !/[\p{L}\p{N}]/u.test(rest.charAt(ln.length)) && (!best || ln.length > best.name.length)) best = { name: n, end: from + ln.length };
  }
  return best;
}

function markerBefore(lower: string, at: number): { word: string; start: number } | null {
  const before = lower.slice(0, at);
  for (const w of [...DEADLINE_MARKERS, ...AVAILABLE_MARKERS, ...SCHEDULED_MARKERS, ...FOLLOW_UP_MARKERS].sort((a, b) => b.length - a.length)) {
    const m = new RegExp(`(?:^|\\s)(${w.replace(/ /g, '\\s+')})\\s+$`).exec(before);
    if (m) return { word: w, start: m.index + m[0].indexOf(m[1]!) };
  }
  return null;
}

function toMinutes(n: number, unit: string | undefined): number | null {
  const u = (unit ?? 'm').toLowerCase();
  const mins = u.startsWith('h') ? Math.round(n * 60) : Math.round(n);
  return mins > 0 && mins <= 10000 ? mins : null;
}

function buildTitle(text: string, consumed: Span[]): string {
  const keep = [...text].map((_, i) => !consumed.some((c) => i >= c.start && i < c.end));
  let t = [...text].filter((_, i) => keep[i]).join('');
  t = t.replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim();
  // markers whose dates were taken but that dangle ("Pay rent by" can't happen: the marker goes with its date)
  t = t.replace(/[\s,;:-]+$/, '').replace(/^[\s,;:-]+/, '');
  // capitalise the first word, unless it has its own capitals ("iPhone", "eBay")
  const first = t.split(' ')[0] ?? '';
  return first && first === first.toLowerCase() ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}
