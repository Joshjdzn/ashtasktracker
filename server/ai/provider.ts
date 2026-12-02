// An AI provider behind one small interface (Phase 7, D66–D68): given
// instructions, the untrusted text as delimited data, an answer shape and,
// for questions, a few read-only lookups, it returns an answer in that shape
// or nothing. It can't act: the lookups only read, and whatever it returns is
// checked again and becomes, at most, proposals you approve.
//
// Anthropic is the first provider, through its official SDK. Tests use a
// stand-in (test/fake-ai.ts) that records each request byte for byte.

import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import type { AiConfig } from '../config';

export type AiPurpose = 'capture' | 'assistant';

/** A read-only lookup the model may call (questions only). Its input is checked; its output is your own records, as data. */
export interface AiLookup {
  name: string;
  description: string;
  /** JSON Schema for the input (strict: every property required, nothing else allowed) */
  inputSchema: Record<string, unknown>;
  input: z.ZodType;
  run(input: unknown): Promise<unknown>;
}

export interface AiCall<T> {
  purpose: AiPurpose;
  /** the rules: fixed text, the same for every request */
  system: string;
  /** what's sent: the date, the untrusted text or question inside tags */
  content: string;
  shape: z.ZodType<T>;
  lookups?: AiLookup[];
  /** at most this many rounds of lookups */
  maxRounds?: number;
  /** at most this many input tokens across every round (MAX_INPUT_TOKENS unless given) */
  maxInputTokens?: number;
}

/** A request's input across all its rounds: past it, it stops (a request is never allowed to run up costs unbounded). */
export const MAX_INPUT_TOKENS = 60_000;
/** Lookups answered per round, and the most characters of each answer. */
export const LOOKUPS_PER_ROUND = 3;
export const LOOKUP_CHARS = 12_000;

export interface AiAnswer<T> {
  /** null: no answer in the shape (malformed, cut off, declined, or over its token budget) */
  output: T | null;
  status: 'ok' | 'malformed' | 'declined' | 'limited';
  inputTokens: number;
  outputTokens: number;
  /** bytes of everything sent (the request bodies' content), for the usage ledger */
  bytesSent: number;
  rounds: number;
}

export interface AiProvider {
  name: string;
  model: string;
  run<T>(call: AiCall<T>, signal: AbortSignal): Promise<AiAnswer<T>>;
}

export const ANTHROPIC_API = 'https://api.anthropic.com';

/** Models that can fall back to another on a refusal, server-side (the "default" route chosen by the API). */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export function anthropicProvider(cfg: AiConfig, opts: { fetch?: typeof fetch; baseURL?: string } = {}): AiProvider {
  // the address and key are only ever the configured ones (never a stray ANTHROPIC_* variable the SDK would otherwise read)
  const client = new Anthropic({ apiKey: cfg.apiKey, baseURL: opts.baseURL ?? ANTHROPIC_API, maxRetries: 1, timeout: cfg.timeoutMs, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    name: 'anthropic',
    model: cfg.model,
    async run<T>(call: AiCall<T>, signal: AbortSignal): Promise<AiAnswer<T>> {
      const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: call.content }];
      const tools: Anthropic.Beta.BetaTool[] = (call.lookups ?? []).map((l) => ({ name: l.name, description: l.description, input_schema: l.inputSchema as Anthropic.Beta.BetaTool.InputSchema, strict: true }));
      let inputTokens = 0, outputTokens = 0, bytesSent = 0, rounds = 0;
      for (;;) {
        rounds++;
        const params = {
          model: cfg.model,
          max_tokens: cfg.maxOutputTokens,
          system: call.system,
          messages,
          ...(tools.length ? { tools } : {}),
          output_config: { effort: cfg.effort, format: betaZodOutputFormat(call.shape) },
          ...(FALLBACK_MODELS.has(cfg.model) ? { betas: ['server-side-fallback-2026-07-01'] as Anthropic.Beta.AnthropicBeta[], fallbacks: 'default' as const } : {}),
        };
        bytesSent += Buffer.byteLength(JSON.stringify({ system: call.system, messages }));
        const res = await client.beta.messages.parse(params, { signal });
        inputTokens += res.usage.input_tokens;
        outputTokens += res.usage.output_tokens;
        if (res.stop_reason === 'refusal') return { output: null, status: 'declined', inputTokens, outputTokens, bytesSent, rounds };
        const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        // a request has a budget of input tokens across all its rounds: past it, it stops (counted as limited)
        if (inputTokens > (call.maxInputTokens ?? MAX_INPUT_TOKENS)) return { output: null, status: 'limited', inputTokens, outputTokens, bytesSent, rounds };
        if (res.stop_reason === 'tool_use' && uses.length && rounds < (call.maxRounds ?? 4)) {
          messages.push({ role: 'assistant', content: res.content });
          const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
          for (const [n, u] of uses.entries()) {
            const lookup = call.lookups?.find((l) => l.name === u.name);
            const input = lookup?.input.safeParse(u.input);
            if (n >= LOOKUPS_PER_ROUND) { results.push({ type: 'tool_result', tool_use_id: u.id, content: `At most ${LOOKUPS_PER_ROUND} lookups at a time.`, is_error: true }); continue; }
            if (!lookup || !input?.success) { results.push({ type: 'tool_result', tool_use_id: u.id, content: 'That lookup or its input isn’t available.', is_error: true }); continue; }
            // each answer is capped, whatever the records hold
            const out = JSON.stringify(await lookup.run(input.data));
            results.push({ type: 'tool_result', tool_use_id: u.id, content: out.length > LOOKUP_CHARS ? `${out.slice(0, LOOKUP_CHARS)}… (cut short)` : out });
          }
          messages.push({ role: 'user', content: results });
          continue;
        }
        if (res.stop_reason === 'max_tokens' || res.parsed_output == null) return { output: null, status: 'malformed', inputTokens, outputTokens, bytesSent, rounds };
        return { output: res.parsed_output as T, status: 'ok', inputTokens, outputTokens, bytesSent, rounds };
      }
    },
  };
}
