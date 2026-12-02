// Capture test samples (R41): a message you chose to keep, on your device only,
// with what you kept from it, so the rules can be checked against your own
// writing over time. Nothing here sends anything anywhere; the device stores
// them (client/src/capture-samples.ts) and you can read, redact or delete each
// one for good.
//
// Scoring treats what you kept (after your edits) as the right answer:
// precision is how many of the rules' proposals you'd have kept; recall is how
// many of the things you kept the rules found. Both are reported for each kind,
// commitments (promises, requests, waiting on them, delegated) first, because a
// wrong or missed commitment costs the most.

import type { Role } from '../tasks/model';
import type { Extraction, ExtractContext, Proposal, ProposalKind } from './extract';

export interface SampleExpect {
  kind: ProposalKind;
  title: string;
  deadline: string | null;
  scheduled: string | null;
  appointment: { date: string; time: string | null } | null;
  /** the person's name, as you had them */
  person: string | null;
  role: Role | null;
}

export interface CaptureSample {
  id: string;
  savedAt: string;
  /** the text, as you left it (after any redaction) */
  text: string;
  /** the day it was read on, so dates read the same way when it's checked again */
  day: Pick<ExtractContext, 'today' | 'now' | 'weekStart'>;
  /** what you kept from it: the right answer */
  kept: SampleExpect[];
}

export const COMMITMENT_KINDS: ProposalKind[] = ['promise', 'request', 'waiting', 'delegated'];

/** What you kept from an extraction (the selected proposals, as you edited them). */
export function keptFrom(ex: Extraction): SampleExpect[] {
  const name = (p: Proposal) => (p.person ? ex.people.find((x) => x.key === p.person!.key)?.name ?? null : null);
  return ex.proposals.filter((p) => p.selected).map((p) => ({
    kind: p.kind, title: p.title.value, deadline: p.deadline?.value.date ?? null, scheduled: p.scheduled?.value.date ?? null,
    appointment: p.appointment ? { date: p.appointment.date, time: p.appointment.time } : null,
    person: name(p), role: p.person?.role ?? p.role ?? null,
  }));
}

/** Emails, phone numbers, links and long numbers replaced with a label (you can edit the rest yourself). */
export function redact(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+/gi, (m) => `[link]${/[.,;:!?)\]]+$/.exec(m)?.[0] ?? ''}`)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\+?\d[\d ().-]{7,}\d/g, '[phone]')
    .replace(/\b\d{5,}\b/g, '[number]');
}

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'about', 'your', 'you', 'her', 'his', 'their', 'them', 'this', 'that', 'into', 'onto']);
const words = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)))];

/** Does a proposal match something you kept: the same kind, dates and person, and at least half the words of your title? */
export function sampleMatches(p: Proposal, e: SampleExpect, ex: Extraction): boolean {
  if (p.kind !== e.kind) return false;
  if (e.deadline !== null && p.deadline?.value.date !== e.deadline) return false;
  if (e.scheduled !== null && p.scheduled?.value.date !== e.scheduled) return false;
  if (e.appointment && (p.appointment?.date !== e.appointment.date || p.appointment.time !== e.appointment.time)) return false;
  if (e.person !== null) {
    const who = p.person ? ex.people.find((x) => x.key === p.person!.key)?.name ?? null : null;
    if (who !== e.person) return false;
  }
  const want = words(e.title);
  if (!want.length) return true;
  const have = new Set(words(p.title.value));
  return want.filter((w) => have.has(w)).length * 2 >= want.length;
}

export interface Counts { proposals: number; correct: number; expected: number; found: number }
export interface SampleScore {
  samples: number;
  all: Counts;
  /** promises, requests, waiting on them, delegated: together */
  commitments: Counts;
  byKind: Partial<Record<ProposalKind, Counts>>;
}
const zero = (): Counts => ({ proposals: 0, correct: 0, expected: 0, found: 0 });
export const precision = (c: Counts) => (c.proposals ? c.correct / c.proposals : null);
export const recall = (c: Counts) => (c.expected ? c.found / c.expected : null);

/** Check the rules (or anything that reads text) against your samples. */
export function scoreSamples(samples: CaptureSample[], run: (s: CaptureSample) => Extraction): SampleScore {
  const out: SampleScore = { samples: samples.length, all: zero(), commitments: zero(), byKind: {} };
  const bump = (kind: ProposalKind, f: (c: Counts) => void) => {
    f(out.all);
    if (COMMITMENT_KINDS.includes(kind)) f(out.commitments);
    f((out.byKind[kind] ??= zero()));
  };
  for (const s of samples) {
    const ex = run(s);
    const used = new Set<Proposal>();
    for (const e of s.kept) {
      const hit = ex.proposals.find((p) => !used.has(p) && sampleMatches(p, e, ex));
      bump(e.kind, (c) => { c.expected++; if (hit) c.found++; });
      if (hit) used.add(hit);
    }
    for (const p of ex.proposals) bump(p.kind, (c) => { c.proposals++; if (used.has(p)) c.correct++; });
  }
  return out;
}
