// R41: the held-out capture batch (fixtures/capture-heldout-3.ts), scored as it
// was written and never tuned on. Its first-sight numbers are pinned here, so
// a change to the rules that moves them is noticed: if that happens, the batch
// has been seen (record the new numbers in docs/plan.md R41, and write a new
// held-out batch before quoting how the rules do on unseen messages).

import { describe, expect, it } from 'vitest';
import { extract } from '../shared/capture/extract';
import { EVAL_CONTEXT } from './fixtures/capture-eval';
import { HELD_OUT_3 } from './fixtures/capture-heldout-3';
import { score } from './fixtures/capture-score';

describe('the held-out capture batch', () => {
  it('is scored as written on 2 December 2026, precision and recall apart, commitments first', () => {
    const s = score(HELD_OUT_3, (t) => extract(t, EVAL_CONTEXT));
    expect(HELD_OUT_3).toHaveLength(30);
    // first sight: commitments 8 of 11 proposals right (72.7% precision), 8 of 16 found (50% recall);
    // everything 19 of 27 right (70.4%), 19 of 31 found (61.3%). Lower than the tuned set's 100%, as unseen text is.
    expect(s.commitments).toEqual({ proposals: 11, correct: 8, expected: 16, found: 8 });
    expect({ proposals: s.proposals, correct: s.correct, expected: s.expected, found: s.found }).toEqual({ proposals: 27, correct: 19, expected: 31, found: 19 });
  });
});
