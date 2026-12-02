// Scoring an extraction against the evaluation set: precision (of the
// proposals made, how many a careful reader would agree with) and recall (of
// what a careful reader would take, how much was found). Used by the capture
// tests (rules) and by `npm run eval:capture` (an AI provider, R40).

import type { Extraction, Proposal, ProposalKind } from '../../shared/capture/extract';
import { COMMITMENT_KINDS } from '../../shared/capture/samples';
import type { EvalCase, Expect } from './capture-eval';

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'");

export function matches(p: Proposal, e: Expect, ex: Extraction): boolean {
  if (p.kind !== e.kind) return false;
  const title = norm(p.title.value);
  if (!e.words.every((w) => title.includes(norm(w)))) return false;
  if (e.deadline !== undefined && p.deadline?.value.date !== e.deadline) return false;
  if (e.scheduled !== undefined && p.scheduled?.value.date !== e.scheduled) return false;
  if (e.appointment && (p.appointment?.date !== e.appointment.date || p.appointment.time !== e.appointment.time)) return false;
  if (e.person) {
    const who = p.person ? ex.people.find((x) => x.key === p.person!.key)?.name : null;
    if (who !== e.person) return false;
  }
  if (e.role && (p.person?.role ?? p.role) !== e.role) return false;
  if (e.checklist !== undefined && p.checklist.length !== e.checklist) return false;
  if (e.flags && !e.flags.every((f) => p.flags.some((x) => x.kind === f))) return false;
  if (e.deselected !== undefined && p.selected === e.deselected) return false;
  return true;
}

export interface Counts { proposals: number; correct: number; expected: number; found: number }
export interface Score extends Counts {
  /** promises, requests, waiting on them and delegated, together: a wrong or missed one costs the most (R41) */
  commitments: Counts;
  byKind: Partial<Record<ProposalKind, Counts>>;
  misses: { case: string; detail: string }[];
}
const zero = (): Counts => ({ proposals: 0, correct: 0, expected: 0, found: 0 });

export function score(cases: EvalCase[], run: (text: string) => Extraction): Score {
  const s: Score = { ...zero(), commitments: zero(), byKind: {}, misses: [] };
  const bump = (kind: ProposalKind, f: (c: Counts) => void) => {
    f(s);
    if (COMMITMENT_KINDS.includes(kind)) f(s.commitments);
    f((s.byKind[kind] ??= zero()));
  };
  for (const c of cases) {
    const ex = run(c.text);
    const used = new Set<Proposal>();
    for (const e of c.expect) {
      const hit = ex.proposals.find((p) => !used.has(p) && matches(p, e, ex));
      bump(e.kind, (x) => { x.expected++; if (hit) x.found++; });
      if (hit) used.add(hit); else s.misses.push({ case: c.name, detail: `missed ${e.kind}: ${e.words.join(' ')}` });
    }
    for (const p of ex.proposals) {
      bump(p.kind, (x) => { x.proposals++; if (used.has(p)) x.correct++; });
      if (!used.has(p)) s.misses.push({ case: c.name, detail: `extra ${p.kind}: “${p.title.value}” ${p.deadline ? `due ${p.deadline.value.date}` : ''}${p.person ? ` ${p.person.role} ${ex.people.find((x) => x.key === p.person!.key)?.name ?? ''}` : ''} [${p.flags.map((f) => f.kind).join(',')}]` });
    }
  }
  return s;
}

const pct = (n: number, d: number) => (d ? `${(100 * n / d).toFixed(1)}%` : '–');
/** Precision and recall, apart, for commitments, each kind and everything (for the eval script and the record). */
export function report(name: string, s: Score): string {
  const line = (label: string, c: Counts) => `  ${label.padEnd(12)} precision ${pct(c.correct, c.proposals).padStart(6)} (${c.correct}/${c.proposals})   recall ${pct(c.found, c.expected).padStart(6)} (${c.found}/${c.expected})`;
  const kinds = (Object.keys(s.byKind) as ProposalKind[]).sort((a, b) => Number(!COMMITMENT_KINDS.includes(a)) - Number(!COMMITMENT_KINDS.includes(b)));
  return [`${name}:`, line('commitments', s.commitments), ...kinds.map((k) => line(k, s.byKind[k]!)), line('everything', s)].join('\n');
}
