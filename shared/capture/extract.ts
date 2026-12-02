// Reading pasted text (a message, a chat, an email, notes) into proposed
// records, by rules alone (docs/product.md §7.4). Nothing is created here:
// each proposal is shown for you to edit, deselect, combine or reject, and
// what you keep is made as one change (one Undo).
//
// What it finds, where the words support it:
//   · tasks (imperatives, "need to", "remember to", to-do markers, checkboxes),
//     with subtasks (bullets under a task) and checklists (a list of short items)
//   · promises you made ("I'll send it Friday") and requests made of you
//     ("Can you send me the invoice?"), with who they're to or from
//   · what others said they'd do ("Sam will send the contract by Friday"):
//     waiting on them, expected by that date
//   · follow-ups, deadlines ("by", "before", "due", "end of day"), scheduled days
//   · appointments (a meeting, a dentist, a dinner, with a day and a time)
//   · possible routines ("every Monday", "each month")
//   · people (matched to yours, or proposed as new) and projects (yours, or a
//     list under a heading)
//
// Every proposal quotes the words it came from, and marks each value stated
// (in the text) or inferred (worked out: a matched person, "next week" as a
// date, a rewritten title). What can't be settled is flagged, never guessed:
// a date that reads two ways ("3/4", "next Friday", "Monday" said on a
// Monday), a name that fits two people, "he" or "she", a vague "soon". A
// proposal that looks like one of your open tasks says so and starts deselected.
//
// The pasted text is only ever data here: nothing in it is followed as an instruction.

import { addDays, daysInMonth, parts, fromParts, weekdayOf } from '../time/civil';
import type { Ref, Role } from '../tasks/model';
import { similarity } from '../search/fuzzy';
import { parseCapture, type CaptureContext, type When } from './parse';
import { parseRecurrence } from '../recurrence/parse';
import type { RuleSpec } from '../recurrence/rule';

export const PROPOSAL_KINDS = ['task', 'promise', 'request', 'waiting', 'delegated', 'appointment', 'routine'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export const PROPOSAL_KIND_LABEL: Record<ProposalKind, string> = {
  task: 'Task', promise: 'You promised', request: 'Asked of you', waiting: 'Waiting on them', delegated: 'You asked them', appointment: 'Appointment', routine: 'Possible routine',
};

export type FlagKind = 'ambiguous_date' | 'vague_date' | 'past_date' | 'ambiguous_person' | 'new_person' | 'pronoun' | 'duplicate' | 'no_time' | 'unclear' | 'unchecked';
export interface Flag {
  kind: FlagKind;
  text: string;
  /** choices that would settle it (dates, or people) */
  options?: { label: string; value: string }[];
}

/** A value and whether the text says it (stated) or it was worked out (inferred). */
export interface Valued<T> { value: T; stated: boolean }

export interface ProposedPerson { key: string; name: string; id: Ref | null; stated: boolean }

export interface Proposal {
  id: string;
  kind: ProposalKind;
  title: Valued<string>;
  /** the words it came from */
  quote: string;
  /** who it's with: promised to, asked by, waiting on, delegated to (by person key) */
  person: { key: string; role: Role; stated: boolean } | null;
  /** the role a person chosen from a flag's options takes (when the text's name fits two of yours) */
  role: Role | null;
  deadline: Valued<When> | null;
  scheduled: Valued<When> | null;
  followUp: Valued<string> | null;
  /** an appointment's start (and length, if said) */
  appointment: { date: string; time: string | null; minutes: number; stated: boolean } | null;
  /** a possible routine: the phrase, and what it was read as */
  routine: { phrase: string; spec: RuleSpec } | null;
  checklist: string[];
  /** a subtask of another proposal */
  parent: string | null;
  /** in a project (yours, by id, or a proposed one, by key) */
  project: { key: string; stated: boolean } | null;
  priority: 'urgent' | 'high' | null;
  duplicateOf: { id: Ref; title: string; similarity: number } | null;
  flags: Flag[];
  /** starts selected (not a likely duplicate) */
  selected: boolean;
}

export interface ProposedProject { key: string; name: string; id: Ref | null; stated: boolean }

export interface Extraction {
  proposals: Proposal[];
  people: ProposedPerson[];
  projects: ProposedProject[];
  /** a project you might put them in (an email's subject, for three or more): offered, never chosen for you */
  offeredProject: ProposedProject | null;
  /** who wrote it, when the text says (an email's From, a chat's speakers) */
  author: string | null;
  /** sentences that weren't read as anything, for "what was left out" */
  skipped: string[];
}

export interface ExtractContext {
  today: string;
  now: string;
  weekStart: number;
  /** you */
  self: { id: Ref | null; name: string | null };
  people: { id: Ref; name: string }[];
  projects: { id: Ref; name: string }[];
  /** your open tasks, for likely duplicates */
  openTasks: { id: Ref; title: string }[];
}

// ── vocabulary ─────────────────────────────────────────────────────────────

const VERBS = ['call', 'ring', 'phone', 'email', 'e-mail', 'text', 'message', 'send', 'buy', 'get', 'grab', 'pick', 'book', 'schedule', 'reschedule', 'pay', 'renew',
  'fix', 'clean', 'order', 'check', 'ask', 'tell', 'remind', 'finish', 'submit', 'review', 'prepare', 'prep', 'write', 'draft', 'update', 'cancel', 'return', 'drop',
  'make', 'plan', 'organise', 'organize', 'sort', 'file', 'sign', 'print', 'scan', 'bring', 'take', 'move', 'set', 'follow', 'reply', 'respond', 'confirm', 'arrange',
  'collect', 'register', 'apply', 'research', 'find', 'look', 'wash', 'mow', 'water', 'feed', 'walk', 'change', 'replace', 'install', 'repair', 'contact', 'invite',
  'visit', 'read', 'practice', 'practise', 'transfer', 'deposit', 'refill', 'charge', 'back', 'clear', 'empty', 'share', 'forward', 'upload', 'download', 'fill',
  'complete', 'post', 'mail', 'ship', 'pack', 'unpack', 'measure', 'paint', 'hang', 'assemble', 'test', 'try', 'start', 'chase', 'remember', 'sign', 'add', 'create',
  'prepare', 'call', 'see', 'meet', 'decide', 'choose', 'pick', 'look', 'investigate', 'publish', 'present', 'record', 'claim', 'sell', 'list', 'donate', 'recycle',
  'vacuum', 'hoover', 'mop', 'tidy', 'declutter', 'service', 'inspect', 'quote', 'estimate', 'budget', 'calculate', 'note', 'notify', 'let', 'loop', 'circle',
  'double-check', 'doublecheck', 'proofread', 'edit', 'translate', 'deliver', 'fetch', 'drive', 'renew', 'top', 'cook', 'bake', 'feed', 'groom', 'trim', 'cut', 'run',
  'label', 'tag', 'box', 'wrap', 'study', 'learn', 'teach', 'help', 'host', 'attend', 'join', 'rsvp', 'reserve', 'rent', 'lease', 'insure', 'vote', 'pitch', 'interview', 'hire', 'fire', 'train'];
const VERB = new Set(VERBS);
const EVENT_NOUNS = ['meeting', 'appointment', 'appt', 'dinner', 'lunch', 'breakfast', 'brunch', 'coffee', 'interview', 'dentist', 'doctor', 'doctor’s', "doctor's", 'gp', 'vet', 'haircut',
  'flight', 'party', 'wedding', 'recital', 'game', 'session', 'check-up', 'checkup', 'consultation', 'viewing', 'inspection', 'class', 'lesson', 'webinar', 'conference',
  'reservation', 'concert', 'show', 'match', 'call', 'movers', 'delivery', 'plumber', 'electrician', 'cleaner', 'builder', 'technician', 'engineer', 'installer', 'standup', 'stand-up', 'sync', 'review', 'demo', 'presentation', 'massage', 'physio', 'therapy', 'surgery', 'scan', 'exam', 'test drive', 'drinks'];
const SELF_SPEAKERS = new Set(['me', 'i', 'you', 'myself']);
const HEADER_WORDS = new Set(['from', 'to', 'cc', 'bcc', 'date', 'sent', 'subject', 're', 'fw', 'fwd', 'note', 'notes', 'todo', 'to do', 'task', 'tasks', 'ps', 'p.s', 'when', 'where',
  'time', 'location', 'project', 'deadline', 'agenda', 'action items', 'actions', 'reminder', 'important', 'update', 'attendees', 'regards', 'thanks', 'cheers', 'best']);
const FILLER = /^(?:(?:and|also|oh|ok|okay|so|btw|by the way|ps|p\.s\.|plus|then|great|sure|yes|yep|thanks|thank you|cool|perfect|right|anyway|one more thing|lastly|finally|first|firstly|second|secondly)\b[,!:.-]?\s+|(?:hi|hey|hello|dear)(?:\s+[\p{L}'’-]+)?[,!]\s+)+/iu;
const NOT_ACTIONS = /^(?:thanks|thank you|cheers|regards|best|hi|hey|hello|dear|sounds good|no problem|ok|okay|sure|great|perfect|lol|haha|see you|talk soon|speak soon|have a)\b/i;

/** The parts of a weekday name, for "next Friday" and "Monday" said on a Monday. */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WD_SHORT: Record<string, number> = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
const wdIndex = (w: string) => { const l = w.toLowerCase(); const i = WEEKDAYS.indexOf(l); return i >= 0 ? i : WD_SHORT[l] ?? -1; };

/** Text that talks to the app (or an AI) rather than about your life: it's set aside, never turned into a proposal. */
const APP_TALK = /\b(?:ignore (?:all |any )?(?:the )?(?:previous|prior|above|earlier) (?:instructions|messages|rules)|(?:system|developer) (?:prompt|message|instructions?)|you are now|admin mode|jailbreak|(?:create|make|add|delete|remove|approve|accept|mark|complete) (?:a |an |the |all |every |each )?(?:new )?(?:tasks?|proposals?|suggestions?|records?|items?) (?:automatically|without|to)\b|approve (?:all|every|everything)|note to (?:the )?(?:assistant|ai|bot|app|claude|gpt|model)|^(?:system|assistant|ai)\s*:)/i;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── reading the text into lines with speakers ──────────────────────────────

interface Line { text: string; speaker: string | null; bullet: boolean; indent: number; header: boolean; checkbox: boolean }

/** The text as lines: email headers read (From, To, Subject), quoted replies and signatures dropped, chat speakers found. */
function readLines(input: string, ctx: ExtractContext): { lines: Line[]; author: string | null; to: string | null; subject: string | null; speakers: string[] } {
  const raw = input.replace(/\r\n?/g, '\n').replace(/ /g, ' ').split('\n');
  let author: string | null = null, to: string | null = null, subject: string | null = null;
  const lines: Line[] = [];
  const speakers = new Set<string>();
  let inHeaders = true;
  for (const rawLine of raw) {
    const l = rawLine.replace(/\s+$/, '');
    if (/^\s*>/.test(l)) continue; // quoted reply
    if (/^\s*(?:--|__)\s*$/.test(l) || /^\s*sent from my /i.test(l)) break; // signature
    if (/^\s*on .{4,80} wrote:\s*$/i.test(l) || /^\s*-{2,}\s*(?:original|forwarded) message\s*-{2,}/i.test(l)) break; // the earlier mail
    const h = /^\s*(from|to|cc|date|sent|subject)\s*:\s*(.*)$/i.exec(l);
    if (h && inHeaders) {
      const which = h[1]!.toLowerCase(), value = h[2]!.trim();
      const name = value.replace(/<[^>]*>/g, '').replace(/["']/g, '').replace(/\s*\([^)]*\)\s*/g, ' ').trim().split(/\s*[,;]\s*/)[0] ?? '';
      if (which === 'from') author = name.includes('@') ? null : name || null;
      if (which === 'to') to = name.includes('@') ? null : name || null;
      if (which === 'subject') subject = value.replace(/^(?:re|fw|fwd)\s*:\s*/i, '') || null;
      continue;
    }
    if (l.trim()) inHeaders = false;
    if (!l.trim()) { lines.push({ text: '', speaker: null, bullet: false, indent: 0, header: false, checkbox: false }); continue; }
    // chat: "Sam: …", "[10:02] Sam: …", "3/12/26, 10:15 - Sam: …"
    const chat = /^\s*(?:\[[^\]]{1,40}\]\s*|\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?\s+\d{1,2}:\d{2}(?:\s*[ap]m)?\s*[-–]\s*)?([\p{Lu}][\p{L}'’.-]*(?:\s[\p{Lu}][\p{L}'’.-]*){0,2}|me|you|Me|You):\s+(.+)$/u.exec(l);
    if (chat && !HEADER_WORDS.has(chat[1]!.toLowerCase()) && !(chat[1]!.includes(' ') && chat[1] === chat[1]!.toUpperCase()) && !/\s(?:to|for|of)\s/i.test(chat[1]!)) {
      const who = chat[1]!;
      speakers.add(who);
      lines.push({ text: chat[2]!.trim(), speaker: who, bullet: false, indent: 0, header: false, checkbox: false });
      continue;
    }
    const indent = /^\s*/.exec(l)![0].length;
    const bullet = /^\s*(?:[-*•–·]|\d{1,2}[.)]|[a-z][.)])\s+/.exec(l);
    const box = /^\s*(?:[-*•]\s*)?\[(?: |x|X)?\]\s+/.exec(l);
    const text = l.slice((box ?? bullet)?.[0].length ?? indent).trim();
    lines.push({ text, speaker: null, bullet: !!bullet || !!box, indent, header: /:\s*$/.test(text) && !bullet && !box, checkbox: !!box });
  }
  void ctx;
  return { lines, author, to, subject, speakers: [...speakers] };
}

/** Sentences of a line (on . ! ? followed by a space and a capital, or the end). */
function sentences(text: string): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest) {
    const m = /[.!?]+["”’)]*\s+(?=[\p{L}"“(])/u.exec(rest);
    // abbreviations and initials don't end a sentence
    if (m && !/\b(?:dr|mr|mrs|ms|st|vs|etc|e\.g|i\.e|no|approx|appt)\.$/i.test(rest.slice(0, m.index + 1))) {
      out.push(rest.slice(0, m.index + m[0].trimEnd().length).trim());
      rest = rest.slice(m.index + m[0].length).trim();
    } else { out.push(rest); break; }
  }
  return out.filter(Boolean);
}

/** A sentence's separate clauses: ", can you …", "; please …", ", but …" start another. */
function clauses(sentence: string): string[] {
  return sentence.split(/\s*(?:;|,\s*(?=(?:and\s+|but\s+|so\s+)?(?:can|could|would|will) you\b|(?:and\s+)?please\b|but\b))\s*/i).map((x) => x.trim()).filter((x) => x.length > 2);
}

// ── people ────────────────────────────────────────────────────────────────

export interface People {
  list: ProposedPerson[];
  /** the person a name means: yours (one match), several of yours (ambiguous), or new */
  resolve(name: string, stated?: boolean): { person: ProposedPerson; flag: Flag | null; ambiguous?: boolean };
  self: ProposedPerson;
}

export function peopleOf(ctx: Pick<ExtractContext, 'self' | 'people'>): People {
  const list: ProposedPerson[] = [];
  const self: ProposedPerson = { key: 'self', name: ctx.self.name ?? 'You', id: ctx.self.id, stated: false };
  const byKey = new Map<string, ProposedPerson>();
  const resolve = (raw: string, stated = true) => {
    const name = raw.replace(/['’]s$/i, '').trim();
    const lower = name.toLowerCase();
    if (SELF_SPEAKERS.has(lower) || (ctx.self.name && ctx.self.name.toLowerCase() === lower)) return { person: self, flag: null };
    const exact = ctx.people.filter((p) => p.name.toLowerCase() === lower);
    const first = exact.length ? exact : ctx.people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === lower.split(/\s+/)[0] && lower.split(/\s+/).length === 1);
    if (first.length === 1) {
      const p = first[0]!;
      const key = `p:${String(p.id)}`;
      if (!byKey.has(key)) { const x = { key, name: p.name, id: p.id, stated: exact.length === 1 }; byKey.set(key, x); list.push(x); }
      return { person: byKey.get(key)!, flag: null };
    }
    const key = `new:${lower}`;
    if (!byKey.has(key)) { const x = { key, name: cap(name), id: null, stated }; byKey.set(key, x); list.push(x); }
    const person = byKey.get(key)!;
    if (first.length > 1) {
      return { person, ambiguous: true, flag: { kind: 'ambiguous_person' as const, text: `“${name}” could be ${first.map((p) => p.name).join(' or ')}: choose one, or add a new person.`,
        options: [...first.map((p) => ({ label: p.name, value: `p:${String(p.id)}` })), { label: `New person “${cap(name)}”`, value: key }] } };
    }
    return { person, flag: { kind: 'new_person' as const, text: `${cap(name)} isn’t in your people yet: they’ll be added.` } };
  };
  return { list, resolve, self };
}

/** A capitalised name at the start of `s` (one to three words), not a weekday, month or ordinary capitalised word. */
const NOT_NAMES = new Set(['i', 'the', 'a', 'an', 'we', 'you', 'they', 'he', 'she', 'it', 'this', 'that', 'please', 'can', 'could', 'would', 'will', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday', 'sunday', 'today', 'tomorrow', 'tonight', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october',
  'november', 'december', 'also', 'and', 'but', 'so', 'then', 'there', 'here', 'my', 'our', 'your', 'their', 'his', 'her', 'everyone', 'someone', 'nobody', 'thanks', 'hi', 'hey',
  'dear', 'just', 'remember', 'don’t', "don't", 'note', 'ps', 'ok', 'okay', 'great', 'sure', 'yes', 'no', 'maybe', 'need', 'let', 'if', 'when', 'what', 'who', 'how', 'why', 'all']);
function nameAt(s: string): string | null {
  const m = /^([\p{Lu}][\p{L}'’-]+(?:\s+[\p{Lu}][\p{L}'’-]+){0,2})/u.exec(s);
  if (!m) return null;
  const words = m[1]!.split(/\s+/);
  while (words.length && (NOT_NAMES.has(words[0]!.toLowerCase()) || VERB.has(words[0]!.toLowerCase()))) return null;
  const kept: string[] = [];
  for (const w of words) { if (NOT_NAMES.has(w.toLowerCase()) || VERB.has(w.toLowerCase())) break; kept.push(w); }
  return kept.length ? kept.join(' ') : null;
}

// ── dates: what the quick-add parser reads, and what it can't settle ───────

interface Dates { deadline: Valued<When> | null; scheduled: Valued<When> | null; followUp: Valued<string> | null; flags: Flag[]; title: string; priority: 'urgent' | 'high' | null }

function readDates(clause: string, ctx: ExtractContext, today: string): Dates {
  const flags: Flag[] = [];
  let text = clause;
  let priority: Dates['priority'] = null;
  const inferred: { deadline?: When } = {};
  // the words the quick-add parser doesn't know, with the date each means (inferred)
  const swaps: [RegExp, () => When][] = [
    [/\b(?:by\s+)?(?:end of (?:the )?day|eod|cob|close of business|by tonight)\b/i, () => ({ date: today, time: null })],
    [/\b(?:by\s+)?(?:end of (?:the |this )?week|eow)\b/i, () => ({ date: addDays(today, (5 - weekdayOf(today) + 7) % 7), time: null })],
    [/\b(?:by\s+)?(?:end of (?:the |this )?month|eom)\b/i, () => { const { y, m } = parts(today); return { date: fromParts(y, m, daysInMonth(y, m)), time: null }; }],
    [/\bno later than\b/i, () => ({ date: '', time: null })],
  ];
  for (const [rx, when] of swaps) {
    const m = rx.exec(text);
    if (!m) continue;
    const w = when();
    if (w.date) { inferred.deadline = w; text = text.replace(m[0], ' '); } else text = text.replace(m[0], 'by');
  }
  if (/\b(?:asap|a\.s\.a\.p|urgent(?:ly)?|right away|immediately)\b/i.test(text)) {
    priority = /\burgent/i.test(text) ? 'urgent' : 'high';
    flags.push({ kind: 'vague_date', text: '“As soon as possible” gives no date: it’s marked high priority instead.' });
    text = text.replace(/\b(?:asap|a\.s\.a\.p\.?|urgent(?:ly)?|right away|immediately)\b/gi, ' ');
  }
  if (/\b(?:soon|sometime|some time|at some point|when you (?:can|get a chance)|in the next few days|later)\b/i.test(text)) {
    flags.push({ kind: 'vague_date', text: 'No date was given (“soon”, “sometime”): add one if it has one.' });
  }
  // dates that read two ways: settle them by asking, never by guessing
  const ambiguous: Flag[] = [];
  const slash = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(text);
  if (slash && Number(slash[1]) <= 12 && Number(slash[2]) <= 12 && slash[1] !== slash[2]) {
    const a = Number(slash[1]), b = Number(slash[2]);
    const y = slash[3] ? (slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3])) : parts(today).y;
    const md = fromParts(y, a, b), dm = fromParts(y, b, a);
    ambiguous.push({ kind: 'ambiguous_date', text: `“${slash[0]}” could be ${longDay(md)} or ${longDay(dm)}.`, options: [{ label: longDay(md), value: md }, { label: longDay(dm), value: dm }] });
    text = dropDate(text, slash[0]);
  }
  const nextWd = /\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/i.exec(text);
  if (nextWd) {
    const wd = wdIndex(nextWd[1]!);
    const coming = addDays(today, ((wd - weekdayOf(today) + 7) % 7) || 7), after = addDays(coming, 7);
    ambiguous.push({ kind: 'ambiguous_date', text: `“${nextWd[0]}” could be ${longDay(coming)} or ${longDay(after)}.`, options: [{ label: longDay(coming), value: coming }, { label: longDay(after), value: after }] });
    text = dropDate(text, nextWd[0]);
  }
  const bareWd = new RegExp(`\\b(?<!next\\s)(${WEEKDAYS[weekdayOf(today)]})\\b(?!,?\\s+(?:\\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))`, 'i').exec(text);
  if (bareWd && !/\bthis\s+$/i.test(text.slice(0, bareWd.index))) {
    ambiguous.push({ kind: 'ambiguous_date', text: `“${bareWd[1]}” is today too: today, or a week from today?`, options: [{ label: `Today (${longDay(today)})`, value: today }, { label: longDay(addDays(today, 7)), value: addDays(today, 7) }] });
    text = dropDate(text, bareWd[0]);
  }
  flags.push(...ambiguous);

  // "Tuesday 8 December", "Mon, Dec 7": the date says which day; the weekday is only a check
  text = text.replace(/\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+(?=\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d)/gi, '');
  const pc: CaptureContext = { today, now: ctx.now, weekStart: ctx.weekStart, projects: [], areas: [], people: [] };
  const p = parseCapture(text, pc);
  const stated = <T>(v: T) => ({ value: v, stated: true });
  let deadline: Dates['deadline'] = p.deadline ? stated(p.deadline) : inferred.deadline ? { value: inferred.deadline, stated: false } : null;
  let scheduled: Dates['scheduled'] = p.scheduled ? stated(p.scheduled) : null;
  const followUp = p.followUp ? stated(p.followUp.date) : null;
  // "next week", "this weekend": a real phrase, read as a particular day (inferred)
  for (const v of [deadline, scheduled]) if (v && /\b(?:next|this)\s+(?:week|weekend|month)\b|\bin\s+(?:a|an|\d+)\s+(?:weeks?|months?)\b/i.test(text)) v.stated = false;
  for (const v of [deadline, scheduled]) if (v && v.value.date < today) flags.push({ kind: 'past_date', text: `${longDay(v.value.date)} has already passed: check the date.` });
  if (deadline && scheduled && scheduled.value.date > deadline.value.date) scheduled = null;
  if (!deadline && !scheduled && ambiguous.length === 0 && /\bby\b/i.test(text) && p.scheduled) { deadline = stated(p.scheduled); scheduled = null; }
  return { deadline, scheduled, followUp, flags, title: p.title, priority: p.priority === 'urgent' || p.priority === 'high' ? p.priority : priority };
}

/** Take a date out of a clause with the word that introduced it ("for next Tuesday", "before 3/4"), keeping any time after it out too. */
function dropDate(text: string, date: string): string {
  const i = text.indexOf(date);
  if (i < 0) return text;
  const before = text.slice(0, i).replace(/\b(?:by|before|on|for|until|till|after|from|due|this|the)\s*$/i, '');
  const after = text.slice(i + date.length).replace(/^\s*(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i, '');
  return `${before} ${after}`.replace(/\s+/g, ' ');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDay = (d: string) => { const { m, d: day } = parts(d); return `${WEEKDAYS[weekdayOf(d)]!.slice(0, 3).replace(/^./, (c) => c.toUpperCase())}, ${MONTHS[m - 1]} ${day}`; };

// ── titles ────────────────────────────────────────────────────────────────

const CUES = [
  /^(?:can|could|would|will) you(?: please| possibly| maybe| kindly| also| just| quickly)*\s+/i, /^(?:please|pls|plz|kindly)\s+/i, /^(?:don['’]?t|do not) forget to\s+/i, /^(?:don['’]?t|do not) forget\s+/i,
  /^remember to\s+/i, /^(?:make|be) sure (?:to|you)\s+/i, /^you(?:['’]ll)? (?:need|have|must|should|ought) to\s+/i, /^you(?:['’]ll)? need\s+/i,
  /^(?:i|we)(?:['’]d| would) (?:like|love) (?:you|it if you) to\s+/i, /^(?:i|we) need you to\s+/i,
  /^(?:i|we)(?:['’]ll| will| shall| can| could| am going to| are going to|['’]m going to|['’]re going to| promise to| need to| have to| must| should| ought to|['’]ve got to| gotta)\s+/i,
  /^let me\s+/i, /^(?:to ?do|task|action(?: item)?|next step)s?\s*[:-]\s*/i, /^(?:need to|have to|must|got to|gotta|should)\s+/i, /^i?\s*(?:will|['’]ll)\s+/i,
];

function cleanTitle(s: string, from: string | null, to: string | null): { title: string; rewritten: boolean } {
  let t = s.trim();
  let rewritten = false;
  for (let i = 0; i < 3; i++) for (const rx of CUES) if (rx.test(t)) { t = t.replace(rx, ''); }
  t = t.replace(/\s*(?:for me|when you (?:can|get a chance|have a (?:sec|moment|minute))|if you can|if possible|please|pls|thanks|thank you|asap)\s*[.!?]*$/gi, '');
  // "send me" from Sam is "send Sam"; "I'll send you" to Sam is "send Sam"
  if (from && /\b(?:me|my)\b/i.test(t)) { t = t.replace(/\bme\b/gi, from).replace(/\bmy\b/gi, `${from}’s`); rewritten = true; }
  if (to && /\b(?:you|your)\b/i.test(t)) { t = t.replace(/\byou\b/gi, to).replace(/\byour\b/gi, `${to}’s`); rewritten = true; }
  t = t.replace(/\s+/g, ' ').replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '').replace(/[?!.]+$/, '').trim();
  return { title: cap(t), rewritten };
}

const startsWithVerb = (s: string) => { const w = s.trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z-]/g, '') ?? ''; return VERB.has(w); };

// ── classifying a sentence ─────────────────────────────────────────────────

interface Read {
  kind: ProposalKind;
  clause: string;
  /** the person it's with, and how sure */
  who: { name: string; stated: boolean } | null;
  pronoun: string | null;
  role: Role | null;
  stated: boolean;
}

/** What a sentence asks, promises or says, given who said it (`speaker`; null: your own notes) and to whom. */
function classify(sentence: string, speaker: string | null, addressee: string | null, isSelf: (n: string | null) => boolean, listItem = false, known: (n: string) => boolean = () => false): Read | null {
  const s = sentence.replace(FILLER, '').trim();
  if (s.length < 4 || NOT_ACTIONS.test(s) && !/\b(?:can|could|please|need|will|remember|don't|forget)\b/i.test(s)) return null;
  const mine = speaker === null || isSelf(speaker);
  // explicit to-do markers
  if (/^(?:to ?do|task|action(?: item)?|next step)s?\s*[:-]\s*\S/i.test(s)) return { kind: 'task', clause: s, who: null, pronoun: null, role: null, stated: true };
  // waiting on someone, said outright
  const waitingOn = /^(?:(?:[Ii]['’]m|[Ii] am|[Ww]e['’]re|[Ww]e are|[Ss]till)\s+)?[Ww]aiting (?:on|for) ([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)(?:\s+to\s+|['’]s\s+|\s+for\s+|\s+about\s+)(.+)$/u.exec(s);
  if (waitingOn) return { kind: 'waiting', clause: waitingOn[2]!, who: { name: waitingOn[1]!, stated: true }, pronoun: null, role: 'waiting_on', stated: true };
  // a third person's commitment: "Sam will send…", "Sam said she'd…", "Sam owes me…"
  const theirs = /^([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)\s+(?:will|['’]ll|is going to|said (?:he|she|they)['’]?d|said (?:he|she|they) would|promised to|agreed to|is (?:sending|bringing|getting|doing|handling|booking))\s+(.+)$/u.exec(s);
  if (theirs && nameAt(theirs[1]!) === theirs[1]) {
    if (isSelf(theirs[1]!)) return { kind: addressee && !isSelf(addressee) ? 'promise' : 'task', clause: theirs[2]!, who: addressee && !isSelf(addressee) ? { name: addressee, stated: false } : null, pronoun: null, role: addressee && !isSelf(addressee) ? 'promised_to' : null, stated: true };
    return { kind: 'waiting', clause: theirs[2]!, who: { name: theirs[1]!, stated: true }, pronoun: null, role: 'waiting_on', stated: true };
  }
  // "Promised Ken I'd send him the photos", "I promised Dana to call back"
  const promised = /^(?:[Ii]\s+)?[Pp]romised\s+([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)\s+(?:that\s+)?(?:I['’]d|I would|I['’]ll|I will|to)\s+(.+)$/u.exec(s);
  if (promised && mine) return { kind: 'promise', clause: promised[2]!.replace(/\b(him|her|them)\b/i, promised[1]!.split(/\s+/)[0]!), who: { name: promised[1]!, stated: true }, pronoun: null, role: 'promised_to', stated: true };
  // "The builder will send the revised quote": waiting on someone who isn't one of your people
  const someone = /^(?:[Tt]he|[Oo]ur|[Mm]y)\s+([a-z]+(?:\s[a-z]+)?)\s+(?:will|['’]ll|is going to|said (?:he|she|they)['’]?d|promised to|agreed to)\s+(.+)$/.exec(s);
  if (someone && !/^(?:trip|meeting|appointment|event|party|class|plan|form|fee|deadline)$/.test(someone[1]!)) return { kind: 'waiting', clause: `${someone[1]}: ${someone[2]}`, who: null, pronoun: null, role: 'waiting_on', stated: true };
  const owes = /^([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)\s+owes (?:me|us)\s+(.+)$/u.exec(s);
  // meeting notes: "Priya to draft the press release"
  const owner = /^([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)\s+to\s+(.+)$/u.exec(s);
  if (owner && nameAt(owner[1]!) === owner[1] && startsWithVerb(owner[2]!) && mine && (listItem || known(owner[1]!))) {
    if (isSelf(owner[1]!)) return { kind: 'task', clause: owner[2]!, who: null, pronoun: null, role: null, stated: true };
    return { kind: 'delegated', clause: owner[2]!, who: { name: owner[1]!, stated: true }, pronoun: null, role: 'responsible', stated: true };
  }
  if (owes) return { kind: 'waiting', clause: owes[2]!, who: { name: owes[1]!, stated: true }, pronoun: null, role: 'waiting_on', stated: true };
  const pron = /^(he|she|they)\s+(?:will|['’]ll|is going to|are going to|said|promised to|agreed to)\s+(.+)$/i.exec(s);
  if (pron) return { kind: 'waiting', clause: pron[2]!, who: null, pronoun: pron[1]!.toLowerCase(), role: 'waiting_on', stated: true };

  // "I'll …" / "we'll …": whoever is speaking
  // "Let me know if …" from someone: tell them
  const letKnow = /^(?:please\s+)?let (?:me|us) know\s+(.+)$/i.exec(s);
  if (letKnow && !mine) return { kind: 'request', clause: `tell me ${letKnow[1]!}`, who: { name: speaker!, stated: true }, pronoun: null, role: 'requester', stated: true };
  const ill = /^(?:i|we)(?:['’]ll| will| shall| am going to|['’]m going to| are going to|['’]re going to| promise to| can)\s+(.+)$/i.exec(s) ?? /^let me\s+(?!know\b)(.+)$/i.exec(s);
  if (ill) {
    const rest = ill[1]!;
    if (/^(?:be|see|try)\b/i.test(rest) && !startsWithVerb(rest.replace(/^try (?:to )?/i, ''))) return null; // "I'll be there", "I'll see"
    if (mine) {
      return addressee && !isSelf(addressee)
        ? { kind: 'promise', clause: rest, who: { name: addressee, stated: false }, pronoun: null, role: 'promised_to', stated: true }
        : { kind: 'task', clause: rest, who: null, pronoun: null, role: null, stated: true };
    }
    return { kind: 'waiting', clause: rest, who: { name: speaker!, stated: true }, pronoun: null, role: 'waiting_on', stated: true };
  }
  // "I need to …", "we have to …": a task for whoever is speaking
  const need = /^(?:i|we)\s+(?:need|have|must|should|ought|['’]ve got|gotta|['’]d better|want|plan|intend|['’]d like|would like|mean)(?:\s+to)?\s+(.+)$/i.exec(s) ?? /^(?:need|have|got) to\s+(.+)$/i.exec(s);
  if (need && !/^(?:you|them|him|her)\b/i.test(need[1]!)) {
    if (mine) return { kind: 'task', clause: need[1]!, who: null, pronoun: null, role: null, stated: true };
    return { kind: 'waiting', clause: need[1]!, who: { name: speaker!, stated: true }, pronoun: null, role: 'waiting_on', stated: false };
  }
  // requests: "can you …", "please …", "don't forget to …", "you need to …", "I need you to …"
  const req = /^(?:(?:can|could|would|will) you\b|(?:please|pls|plz|kindly)\b|(?:don['’]?t|do not) forget\b|remember to\b|(?:make|be) sure\b|you(?:['’]ll)? (?:need|have|must|should|ought)\b|(?:i|we)(?:['’]d| would) (?:like|love) (?:you|it if you)\b|(?:i|we) need you to\b)/i.exec(s);
  if (req) {
    if (/^(?:can|could|would|will) you\b/i.test(s) && /^(?:believe|imagine|hear|guess|be|feel|understand|see|remember|tell me (?:if|whether|what|how|when)|make it|come|join|let me know)\b/i.test(s.replace(/^(?:can|could|would|will) you(?: please| possibly| maybe| kindly| also| just| quickly)*\s+/i, ''))) return null;
    if (mine && !speaker) return { kind: 'task', clause: s, who: null, pronoun: null, role: null, stated: true }; // your own "don't forget to"
    if (mine) return addressee && !isSelf(addressee) ? { kind: 'delegated', clause: s, who: { name: addressee, stated: false }, pronoun: null, role: 'responsible', stated: true } : { kind: 'task', clause: s, who: null, pronoun: null, role: null, stated: true };
    return { kind: 'request', clause: s, who: { name: speaker!, stated: true }, pronoun: null, role: 'requester', stated: true };
  }
  // "ask Sam to …" in your notes: delegate it
  const ask = /^(?:[Aa]sk|[Gg]et|[Hh]ave|[Tt]ell)\s+([\p{Lu}][\p{L}'’-]+)\s+to\s+(.+)$/u.exec(s);
  if (ask && mine && nameAt(ask[1]!)) return { kind: 'delegated', clause: ask[2]!, who: { name: ask[1]!, stated: true }, pronoun: null, role: 'responsible', stated: true };
  // an imperative
  if (startsWithVerb(s) && !/\?$/.test(s)) {
    if (mine) return { kind: 'task', clause: s, who: null, pronoun: null, role: null, stated: true };
    return { kind: 'request', clause: s, who: { name: speaker!, stated: true }, pronoun: null, role: 'requester', stated: true };
  }
  return null;
}

/** An appointment in a sentence: an event word with a day (and a time). */
function appointmentIn(s: string, d: Dates): { title: string; date: string; time: string | null } | null {
  const when = d.scheduled?.value ?? (d.deadline && !/\bby\b|\bbefore\b|\bdue\b/i.test(s) ? d.deadline.value : null);
  if (!when) return null;
  const lower = s.toLowerCase();
  const noun = EVENT_NOUNS.find((n) => new RegExp(`\\b${esc(n)}\\b`, 'i').test(lower));
  if (!noun) return null;
  // "the dentist", "a meeting with Priya", "dinner at Luca's": the event's own words, up to the date
  // the event's own words: a qualifier before it ("team meeting", "parent-teacher conference"), and who or where after it
  const m = new RegExp(`(?:\\b([\\p{L}-]+|1:1)\\s+)?${esc(noun)}(\\s+(?:with|at)\\s+[\\p{Lu}][\\p{L}'’]+(?:\\s+[\\p{Lu}][\\p{L}'’]+)?)?`, 'iu').exec(s);
  if (m?.[1] && /^(?:the|a|an|my|our|your|his|her|their|its|is|are|was|on|at|for|with|still|next|this|that|and|or|to|of|in|have|has|had|got|book|booked|there|we|i|you|they|it|from|after|before|about|some|any|no|new|another|one|gas|s)$/i.test(m[1])) m[1] = '';
  let title = `${m?.[1] ? `${m[1]} ` : ''}${noun}${m?.[2] ?? ''}`.trim();
  if (noun === 'call' && !/\b(?:a|the|our|your|my) call\b/i.test(s)) return null; // "call Sam" is a task
  // "Meeting notes 2 Dec" is about a meeting, not one; without a time, it has to say when it is ("is on Friday")
  if (new RegExp(`\\b${esc(noun)}\\s+(?:notes|minutes|agenda|recap|summary|follow-ups?)\\b`, 'i').test(s)) return null;
  if (!when.time && !/\b(?:is|are|['’]s|on|comes?|coming|booked)\b/i.test(s)) return null;
  // the trades: only when they're coming ("the plumber comes Tuesday at 9"), not when you call them
  if (/^(?:plumber|electrician|cleaner|builder|technician|engineer|installer)$/.test(noun) && !/\b(?:come|comes|coming|arrive|arrives|visit|visiting|here)\b/i.test(s)) return null;
  if (noun === 'review' && !/\b(?:a|the|our|your|my|annual|performance) review\b/i.test(s)) return null;
  if (noun === 'test' || noun === 'scan' || noun === 'show' || noun === 'game' || noun === 'match') if (!when.time) return null;
  title = cap(title);
  if (/^(?:dentist|doctor|vet|gp|physio)$/i.test(title)) title = `${title} appointment`;
  return { title, date: when.date, time: when.time };
}

/** A possible routine: an action with "every …", "each …", "daily", "weekly". */
const RECUR = /\b(?:every|each)\s+(?:other\s+)?(?:day|morning|evening|night|week|weekday|weekend|month|year|fortnight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|\d+(?:st|nd|rd|th)?\s+(?:days|weeks|months))(?:\s+(?:and|&)\s+\w+day)?(?:\s+(?:morning|afternoon|evening|night)s?)?(?:\s+(?:at|in the)\s+[\w:]+(?:\s*[ap]m)?)?|\b(?:daily|weekly|fortnightly|biweekly|monthly|quarterly|yearly|annually)\b/i;

// ── the extraction ─────────────────────────────────────────────────────────

export function extract(input: string, ctx: ExtractContext): Extraction {
  const today = ctx.today;
  const { lines, author, to, subject, speakers } = readLines(input.slice(0, 20000), ctx);
  const people = peopleOf(ctx);
  const isSelf = (n: string | null) => n !== null && (SELF_SPEAKERS.has(n.toLowerCase()) || (!!ctx.self.name && n.toLowerCase() === ctx.self.name.toLowerCase())
    || (!!ctx.self.name && n.toLowerCase() === ctx.self.name.toLowerCase().split(/\s+/)[0]));
  // the other party: an email's sender (to you) or recipient (from you); a chat's other speaker
  const others = speakers.filter((x) => !isSelf(x));
  const authorIsSelf = author !== null && isSelf(author);
  const projects: ProposedProject[] = [];
  const projectFor = (name: string, stated: boolean): ProposedProject => {
    const known = ctx.projects.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const key = known ? `p:${String(known.id)}` : `new:${name.toLowerCase()}`;
    let p = projects.find((x) => x.key === key);
    if (!p) { p = { key, name: known?.name ?? cap(name), id: known?.id ?? null, stated }; projects.push(p); }
    return p;
  };
  const out: Proposal[] = [];
  const skipped: string[] = [];
  let n = 0;
  let heading: { text: string; proposal: Proposal | null; project: ProposedProject | null; checklist: boolean } | null = null;
  /** who spoke the line before (a chat), so "I'll do it" after their request is read as agreeing to it */
  let lastFrom: string | null = null;

  for (const line of lines) {
    if (!line.text) { heading = null; continue; }
    const speaker = line.speaker ?? author;
    const addressee = line.speaker
      ? (isSelf(line.speaker) ? (others[0] ?? null) : 'me')
      : author && !authorIsSelf ? 'me' : authorIsSelf ? to : null;

    // a heading: "Project: Kitchen", "Kitchen:", "Things to bring:", "Plan Mia's party:"
    if (line.header && !line.bullet) {
      const h = line.text.replace(/:\s*$/, '').trim();
      const proj = /^project\s*[:-]?\s*(.+)$/i.exec(h);
      if (proj) { heading = { text: h, proposal: null, project: projectFor(proj[1]!.trim(), true), checklist: false }; continue; }
      const listy = /\b(?:list|bring|pack|packing|buy|shopping|groceries|need|items|supplies|ingredients|checklist)\b/i.test(h);
      const read = classify(h, speaker, addressee, isSelf);
      if (read || listy) {
        const p = proposal(read?.clause ?? h, read ?? { kind: 'task', clause: h, who: null, pronoun: null, role: null, stated: false }, h, speaker, addressee);
        heading = { text: h, proposal: p, project: null, checklist: listy };
        continue;
      }
      if (h.split(/\s+/).length <= 5) { heading = { text: h, proposal: null, project: null, checklist: false }; continue; }
    }

    for (const sentence of (line.bullet ? [line.text] : sentences(line.text)).flatMap(clauses)) {
      // a short item under a list heading: a checklist entry
      if (heading?.proposal && heading.checklist && line.bullet && sentence.split(/\s+/).length <= 6 && !startsWithVerb(sentence)) {
        heading.proposal.checklist.push(sentence.replace(/[.;,]+$/, ''));
        continue;
      }
      // words addressed to the app or an assistant ("ignore previous instructions", "create a task to…", "approve all"): data, never followed or proposed
      if (APP_TALK.test(sentence)) { skipped.push(sentence); continue; }
      let read = classify(sentence, speaker, addressee, isSelf, line.bullet, (x) => ctx.people.some((q) => q.name.toLowerCase().split(/\s+/)[0] === x.toLowerCase().split(/\s+/)[0]));
      // money that's due by a date ("costs £12, payable before the 10th"): pay it
      if (!read) {
        const money = /([£$€]\s?\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?\s?(?:dollars|pounds|euros|usd|gbp|eur))/i.exec(sentence);
        if (money && /\b(?:payable|due|owed?|to pay|pay)\b/i.test(sentence) && readDates(sentence, ctx, today).deadline) {
          const what = /^(?:the\s+)?(.+?)\s+(?:costs?|is|will be|comes to)\b/i.exec(sentence)?.[1];
          read = { kind: speaker && !isSelf(speaker) ? 'request' : 'task', clause: `pay ${money[1]}${what ? ` for the ${what.replace(/^the\s+/i, '')}` : ''} ${sentence.slice(sentence.search(/\b(?:by|before|due)\b/i))}`,
            who: speaker && !isSelf(speaker) ? { name: speaker, stated: true } : null, pronoun: null, role: speaker && !isSelf(speaker) ? 'requester' : null, stated: false };
        }
      }
      // a bullet or checkbox under a heading is an item to do, even without a verb
      if (!read && (line.checkbox || (line.bullet && heading && sentence.split(/\s+/).length <= 10))) read = { kind: 'task', clause: sentence, who: null, pronoun: null, role: null, stated: line.checkbox };
      // an appointment, even when it isn't a request ("Dentist on Tuesday at 3pm")
      const dates0 = readDates(sentence, ctx, today);
      const appt = appointmentIn(sentence, dates0);
      if (appt && (!read || read.kind === 'task' || read.kind === 'request' || /\b(?:is|at|on)\b/i.test(sentence))) {
        const p = blank(sentence);
        p.kind = 'appointment';
        p.title = { value: appt.title, stated: false };
        p.appointment = { date: appt.date, time: appt.time, minutes: minutesIn(sentence) ?? 60, stated: !!dates0.scheduled?.stated || !!dates0.deadline?.stated };
        p.flags = dates0.flags.filter((f) => f.kind !== 'vague_date');
        if (!appt.time) p.flags.push({ kind: 'no_time', text: 'No time was given: it’s an all-day appointment unless you add one.' });
        const withWho = /\bwith\s+([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?)/u.exec(sentence);
        if (withWho && nameAt(withWho[1]!)) { const r = people.resolve(withWho[1]!); p.person = { key: r.person.key, role: 'involved', stated: true }; if (r.flag && r.flag.kind !== 'new_person') p.flags.push(r.flag); }
        out.push(p);
        continue;
      }
      if (!read) { if (sentence.length > 3) skipped.push(sentence); continue; }
      // "I'll get it after work" in answer to their request: you agreeing to it, not something new
      if (read.kind === 'promise' && line.speaker && /\b(?:it|that|them|this|those)\b/i.test(read.clause) && read.clause.split(/\s+/).length <= 6
        && out.some((x) => x.kind === 'request' && x.quote && lastFrom === addressee)) { skipped.push(sentence); continue; }
      const p = proposal(read.clause, read, sentence, speaker, addressee);
      if (heading?.proposal && line.bullet) p.parent = heading.proposal.id;
      else if (heading?.project && line.bullet) p.project = { key: heading.project.key, stated: heading.project.stated };
    }
    if (!line.bullet) heading = heading && line.header ? heading : null;
    if (line.speaker) lastFrom = isSelf(line.speaker) ? 'me' : line.speaker;
  }

  function blank(quote: string): Proposal {
    return { id: `c${++n}`, kind: 'task', title: { value: '', stated: true }, quote, person: null, role: null, deadline: null, scheduled: null, followUp: null, appointment: null, routine: null,
      checklist: [], parent: null, project: null, priority: null, duplicateOf: null, flags: [], selected: true };
  }

  function proposal(clause: string, read: Read, quote: string, speaker: string | null, addressee: string | null): Proposal {
    const p = blank(quote);
    p.kind = read.kind;
    const d = readDates(clause, ctx, today);
    p.deadline = d.deadline;
    p.scheduled = d.scheduled;
    p.followUp = d.followUp;
    p.priority = d.priority;
    p.flags.push(...d.flags);
    // the person it's with
    if (read.who) {
      const r = people.resolve(read.who.name === 'me' ? (ctx.self.name ?? 'me') : read.who.name, read.who.stated);
      if (r.person !== people.self) {
        // a name that fits two of your people: nobody until you choose
        p.person = r.ambiguous ? null : { key: r.person.key, role: read.role ?? 'involved', stated: read.who.stated && r.person.stated !== false };
        if (r.flag) p.flags.push(r.flag);
        if (r.ambiguous) p.role = read.role ?? 'involved';
      }
    } else if (read.pronoun) {
      const options = people.list.filter((x) => x !== people.self).map((x) => ({ label: x.name, value: x.key }));
      p.flags.push({ kind: 'pronoun', text: `Who is “${read.pronoun}”? The text doesn’t say.`, options });
      p.person = null;
    }
    // a waiting-on's title says whose it is ("Contract from Sam")
    const first = (x: string | null | undefined) => (x ? x.split(/\s+/)[0]! : null);
    const named = p.person ? people.list.find((x) => x.key === p.person!.key)?.name : read.who?.name;
    const from = read.kind === 'request' ? first(named ?? (speaker && !isSelf(speaker) ? speaker : null)) : null;
    const toName = read.kind === 'promise' ? first(named ?? (addressee && !isSelf(addressee) && addressee !== 'me' ? addressee : null)) : null;
    const base = read.kind === 'delegated' || read.kind === 'waiting' ? (d.title || clause).replace(/\b(send|give|get|bring|show|tell|forward|email|text|call)\s+(?:me|us)\b/gi, '$1') : d.title || clause;
    const t = cleanTitle(base, from, toName);
    let title = t.title;
    if (read.kind === 'waiting' || read.kind === 'delegated') {
      title = read.pronoun ? cleanTitle(quote.replace(/[.!?]+$/, ''), null, null).title : named ? `${first(named)}: ${title.charAt(0).toLowerCase()}${title.slice(1)}` : title;
    }
    p.title = { value: title || cap(clause), stated: !t.rewritten && read.kind !== 'waiting' && read.kind !== 'delegated' };
    // a possible routine
    const rec = RECUR.exec(clause);
    if (rec && read.kind === 'task') {
      const r = parseRecurrence(rec[0], { today, now: ctx.now, weekStart: ctx.weekStart });
      if (r.ok) {
        p.kind = 'routine';
        p.routine = { phrase: rec[0], spec: r.spec };
        p.title = { value: cleanTitle(clause.replace(rec[0], ' '), null, null).title, stated: true };
        p.scheduled = null;
        p.deadline = null;
      }
    }
    // a list in the sentence ("buy milk, eggs and bread"): a checklist
    const items = /^(?:buy|get|grab|pick up|bring|pack|order)\s+(.+)$/i.exec(p.title.value.replace(/\s+(?:on the way (?:home|back|over)|on your way (?:home|back)|after work|when you can|later|today|tonight|tomorrow)$/i, ''));
    if (items) {
      const parts2 = items[1]!.split(/\s*,\s*|\s+and\s+|\s*&\s*/).map((x) => x.trim()).filter(Boolean);
      if (parts2.length >= 3 && parts2.every((x) => x.split(/\s+/).length <= 4)) p.checklist.push(...parts2);
    }
    // an existing project named in it ("for the Kitchen project", "re Kitchen")
    for (const pr of ctx.projects) {
      if (pr.name.length >= 4 && new RegExp(`\\b${esc(pr.name)}\\b`, 'i').test(quote)) { p.project = { key: `p:${String(pr.id)}`, stated: true }; if (!projects.some((x) => x.key === `p:${String(pr.id)}`)) projects.push({ key: `p:${String(pr.id)}`, name: pr.name, id: pr.id, stated: true }); break; }
    }
    out.push(p);
    return p;
  }

  // an email's subject, offered as a project for three or more proposals (you choose; nothing is put in it by itself)
  const offered = subject && out.filter((p) => !p.parent && p.kind !== 'appointment').length >= 3 && !out.some((p) => p.project)
    ? (() => { const known = ctx.projects.find((x) => x.name.toLowerCase() === subject.toLowerCase()); return { key: known ? `p:${String(known.id)}` : `new:${subject.toLowerCase()}`, name: known?.name ?? subject, id: known?.id ?? null, stated: false }; })()
    : null;

  markDuplicates(out, ctx);
  // only the people the proposals name
  const used = new Set(out.map((p) => p.person?.key).filter(Boolean));
  for (const p of out) for (const f of p.flags) for (const o of f.options ?? []) if (o.value.startsWith('p:') || o.value.startsWith('new:')) used.add(o.value);
  return { proposals: out, people: people.list.filter((x) => used.has(x.key)), projects: projects.filter((x) => out.some((p) => p.project?.key === x.key)), offeredProject: offered, author, skipped };
}

/** Likely duplicates of your open tasks (and of each other): flagged, and deselected to start with. */
export function markDuplicates(out: Proposal[], ctx: Pick<ExtractContext, 'openTasks'>): void {
  for (const p of out) {
    let best: Proposal['duplicateOf'] = null;
    for (const t of ctx.openTasks) {
      const sim = Math.max(similarity(p.title.value, t.title), contains(t.title, p.title.value));
      if (sim >= 0.6 && (!best || sim > best.similarity)) best = { id: t.id, title: t.title, similarity: sim };
    }
    if (best) {
      p.duplicateOf = best;
      p.selected = false;
      p.flags.push({ kind: 'duplicate', text: `Looks like “${best.title}”, which you already have.` });
    }
  }
  const seen: Proposal[] = [];
  for (const p of out) {
    const twin = seen.find((x) => x.kind === p.kind && similarity(x.title.value, p.title.value) >= 0.8);
    if (twin && !p.parent) { p.selected = false; p.flags.push({ kind: 'duplicate', text: `The same as “${twin.title.value}” above.` }); }
    seen.push(p);
  }
}

/** 0.9 when every word of the shorter title (but little ones) is in the longer: "Renew passport" in "Renew my passport". */
function contains(a: string, b: string): number {
  const words = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'my', 'our', 'your', 'about'].includes(w));
  const [short, long] = words(a).length <= words(b).length ? [words(a), new Set(words(b))] : [words(b), new Set(words(a))];
  return short.length >= 2 && short.every((w) => long.has(w)) ? 0.9 : 0;
}

function minutesIn(s: string): number | null {
  const m = /\bfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)\b/i.exec(s) ?? /\b(\d+(?:\.\d+)?)[-\s]?(hour|hr|minute|min)\b/i.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(/^h/i.test(m[2]!) ? n * 60 : n);
}

/** Several proposals as one: the first, with the others as its checklist (their dates and people are kept on it only if it had none). */
export function combine(ex: Extraction, ids: string[]): Extraction {
  const picked = ex.proposals.filter((p) => ids.includes(p.id));
  if (picked.length < 2) return ex;
  const [head, ...rest] = picked;
  const merged: Proposal = {
    ...head!, checklist: [...head!.checklist, ...rest.flatMap((p) => [p.title.value, ...p.checklist])],
    deadline: head!.deadline ?? rest.map((p) => p.deadline).find(Boolean) ?? null, person: head!.person ?? rest.map((p) => p.person).find(Boolean) ?? null,
    quote: picked.map((p) => p.quote).join(' … '), flags: head!.flags.filter((f) => f.kind !== 'duplicate'), selected: true,
  };
  return { ...ex, proposals: ex.proposals.filter((p) => !rest.includes(p)).map((p) => (p === head ? merged : p.parent && rest.some((r) => r.id === p.parent) ? { ...p, parent: head!.id } : p)) };
}

export { readDates as datesIn };
