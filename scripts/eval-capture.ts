// R40: the capture evaluation set (test/fixtures/capture-eval.ts) against the
// real AI provider, to record whether reading pasted text with AI reaches 90%
// precision. It sends every message in the set (written for the test, nothing
// of yours) to the configured provider and costs real requests, so it runs
// only by hand, with the provider's settings in the environment, and only
// with --yes. Never in CI.
//
//   AI_PROVIDER=anthropic ANTHROPIC_API_KEY=… npx tsx scripts/eval-capture.ts --yes
//
// Prints precision and recall for the AI and for the rules side by side, and
// every disagreement, for docs/plan.md §5 (what's verified where).

import { loadConfig } from '../server/config';
import { anthropicProvider } from '../server/ai/provider';
import { AiCaptureShape, CAPTURE_SYSTEM, captureContent, checkItems, fromAi } from '../shared/capture/ai';
import { extract } from '../shared/capture/extract';
import { EVAL, EVAL_CONTEXT, HELD_OUT, HELD_OUT_2 } from '../test/fixtures/capture-eval';
import { score } from '../test/fixtures/capture-score';

const cases = [...EVAL, ...HELD_OUT, ...HELD_OUT_2];
const config = loadConfig();
if (!config.ai) {
  console.error('Set AI_PROVIDER=anthropic and ANTHROPIC_API_KEY to run this (see docs/setup.md §8).');
  process.exit(1);
}
if (!process.argv.includes('--yes')) {
  console.error(`This sends ${cases.length} test messages to ${config.ai.model} (${cases.length} requests, billed to the key's account). Run again with --yes to go ahead.`);
  process.exit(1);
}
const provider = anthropicProvider(config.ai);
const answers = new Map<string, ReturnType<typeof fromAi>>();
let failures = 0, inputTokens = 0, outputTokens = 0;
for (const c of cases) {
  const content = captureContent(c.text, EVAL_CONTEXT);
  try {
    const a = await provider.run({ purpose: 'capture', system: CAPTURE_SYSTEM, content, shape: AiCaptureShape }, AbortSignal.timeout(config.ai.timeoutMs));
    inputTokens += a.inputTokens; outputTokens += a.outputTokens;
    if (!a.output) { failures++; answers.set(c.text, fromAi([], c.text, EVAL_CONTEXT)); console.log(`· ${c.name}: ${a.status}`); continue; }
    const checked = checkItems(a.output.items, c.text);
    answers.set(c.text, fromAi(checked.items, c.text, EVAL_CONTEXT, checked.dropped));
    console.log(`· ${c.name}: ${checked.items.length} items${checked.dropped ? `, ${checked.dropped} dropped` : ''}`);
  } catch (e) {
    failures++;
    answers.set(c.text, fromAi([], c.text, EVAL_CONTEXT));
    console.log(`· ${c.name}: failed (${e instanceof Error ? e.constructor.name : 'error'})`);
  }
}
const ai = score(cases, (t) => answers.get(t)!);
const rules = score(cases, (t) => extract(t, EVAL_CONTEXT));
const line = (name: string, s: typeof ai) => `${name}: precision ${(100 * s.correct / Math.max(1, s.proposals)).toFixed(1)}% (${s.correct}/${s.proposals}), recall ${(100 * s.found / Math.max(1, s.expected)).toFixed(1)}% (${s.found}/${s.expected})`;
console.log(`\n${cases.length} messages, ${config.ai.model}, effort ${config.ai.effort}; ${failures} requests failed; ${inputTokens} input and ${outputTokens} output tokens.`);
console.log(line('AI   ', ai));
console.log(line('Rules', rules));
console.log('\nWhere the AI and the set disagree:');
for (const m of ai.misses) console.log(`  ${m.case}: ${m.detail}`);
