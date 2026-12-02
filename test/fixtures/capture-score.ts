// Scoring an extraction against the evaluation set: precision (of the
// proposals made, how many a careful reader would agree with) and recall (of
// what a careful reader would take, how much was found). Used by the capture
// tests (rules) and by `npm run eval:capture` (an AI provider, R40).

import type { Extraction, Proposal } from '../../shared/capture/extract';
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

export interface Score { proposals: number; correct: number; expected: number; found: number; misses: { case: string; detail: string }[] }

export function score(cases: EvalCase[], run: (text: string) => Extraction): Score {
  const s: Score = { proposals: 0, correct: 0, expected: 0, found: 0, misses: [] };
  for (const c of cases) {
    const ex = run(c.text);
    const used = new Set<Proposal>();
    for (const e of c.expect) {
      const hit = ex.proposals.find((p) => !used.has(p) && matches(p, e, ex));
      s.expected++;
      if (hit) { used.add(hit); s.found++; } else s.misses.push({ case: c.name, detail: `missed ${e.kind}: ${e.words.join(' ')}` });
    }
    for (const p of ex.proposals) {
      s.proposals++;
      if (used.has(p)) s.correct++;
      else s.misses.push({ case: c.name, detail: `extra ${p.kind}: “${p.title.value}” ${p.deadline ? `due ${p.deadline.value.date}` : ''}${p.person ? ` ${p.person.role} ${ex.people.find((x) => x.key === p.person!.key)?.name ?? ''}` : ''} [${p.flags.map((f) => f.kind).join(',')}]` });
    }
  }
  return s;
}
