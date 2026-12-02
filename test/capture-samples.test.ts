// R41: capture test samples. What you kept becomes the right answer; redaction
// hides emails, numbers and links; scoring reports precision and recall apart,
// commitments first. (Storage is on the device only: client/src/capture-samples.ts.)

import { describe, expect, it } from 'vitest';
import { extract } from '../shared/capture/extract';
import { keptFrom, precision, recall, redact, scoreSamples, type CaptureSample } from '../shared/capture/samples';
import { EVAL_CONTEXT } from './fixtures/capture-eval';

const ctx = EVAL_CONTEXT;
const sample = (text: string, kept = keptFrom(extract(text, ctx))): CaptureSample =>
  ({ id: text, savedAt: '2026-12-02T14:00:00Z', text, day: { today: ctx.today, now: ctx.now, weekStart: ctx.weekStart }, kept });

describe('capture samples', () => {
  it('keep what you kept: the selected proposals, as you edited them', () => {
    const ex = extract('From: Dana Whitfield\n\nCan you send me the inventory by Friday?', ctx);
    expect(keptFrom(ex)).toEqual([{ kind: 'request', title: 'Send Dana the inventory', deadline: '2026-12-04', scheduled: null, appointment: null, person: 'Dana Whitfield', role: 'requester' }]);
    const none = { ...ex, proposals: ex.proposals.map((p) => ({ ...p, selected: false })) };
    expect(keptFrom(none)).toEqual([]);
  });

  it('redact emails, phone numbers, links and long numbers', () => {
    expect(redact('Mail dana@example.com or call +44 7700 900123, see https://example.com/x?y=1, ref 1234567'))
      .toBe('Mail [email] or call [phone], see [link], ref [number]');
    expect(redact('Pay £12 by the 10th')).toBe('Pay £12 by the 10th');
  });

  it('score: agreeing samples are 100%; a wrong and a missed one count apart; commitments are counted on their own', () => {
    const agree = scoreSamples([sample('Ken: I’ll send the quote by Monday.')], (s) => extract(s.text, { ...ctx, ...s.day }));
    expect(precision(agree.all)).toBe(1);
    expect(recall(agree.commitments)).toBe(1);

    // you kept a request the rules didn't find, and dropped the one they did
    const text = 'Can you call me back when you get a chance? — Sam Lee';
    const kept = [{ kind: 'request' as const, title: 'Call Sam Lee back', deadline: null, scheduled: null, appointment: null, person: 'Sam Lee', role: 'requester' as const }];
    const s = scoreSamples([sample(text, kept)], (x) => extract(x.text, { ...ctx, ...x.day }));
    expect(s.commitments).toEqual({ proposals: 0, correct: 0, expected: 1, found: 0 });
    expect(recall(s.commitments)).toBe(0);
    expect(precision(s.commitments)).toBeNull();
    expect(s.all.proposals - s.all.correct).toBeGreaterThan(0);
  });
});
