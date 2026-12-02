// A stand-in AI provider (Phase 7): it records every request exactly as the
// real one would be asked, runs the lookups it's told to, and answers with
// whatever the test scripts: a good answer, a malformed one, an oversized
// one, a slow one, a failure, a refusal. No network, no cost.

import type { AiAnswer, AiCall, AiProvider } from '../server/ai/provider';

export type Script =
  | { kind: 'answer'; output: unknown; lookups?: { name: string; input: unknown }[] }
  | { kind: 'malformed' }
  | { kind: 'declined' }
  | { kind: 'fail' }
  | { kind: 'slow'; ms: number; output: unknown };

export class FakeAi implements AiProvider {
  name = 'stand-in';
  model = 'stand-in-model';
  /** every request: its system text and its content, byte for byte, and what each lookup returned */
  requests: { purpose: string; system: string; content: string; lookups: { name: string; result: unknown }[] }[] = [];
  queue: Script[] = [];

  then(...s: Script[]) { this.queue.push(...s); return this; }

  async run<T>(call: AiCall<T>, signal: AbortSignal): Promise<AiAnswer<T>> {
    const s = this.queue.shift() ?? { kind: 'answer', output: { items: [] } };
    const rec = { purpose: call.purpose, system: call.system, content: call.content, lookups: [] as { name: string; result: unknown }[] };
    this.requests.push(rec);
    const usage = { inputTokens: 100, outputTokens: 50, bytesSent: Buffer.byteLength(call.system + call.content), rounds: 1 };
    if (s.kind === 'fail') throw Object.assign(new Error('overloaded'), { status: 529 });
    if (s.kind === 'declined') return { output: null, status: 'declined', ...usage };
    if (s.kind === 'malformed') return { output: null, status: 'malformed', ...usage };
    if (s.kind === 'slow') {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, s.ms);
        signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      });
    }
    if (s.kind === 'answer') {
      for (const l of s.lookups ?? []) {
        const lookup = call.lookups?.find((x) => x.name === l.name);
        const input = lookup?.input.safeParse(l.input);
        rec.lookups.push({ name: l.name, result: lookup && input?.success ? await lookup.run(input.data) : 'refused' });
      }
    }
    // what the real provider does with the structured output: it must fit the shape
    const parsed = call.shape.safeParse(s.output);
    return parsed.success ? { output: parsed.data, status: 'ok', ...usage } : { output: null, status: 'malformed', ...usage };
  }
}
