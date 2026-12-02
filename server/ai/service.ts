// Using an AI provider safely (Phase 7, D66–D68): only when one is
// configured, you've turned it on (after seeing what's sent), and you ask;
// within your daily and monthly limits; with a deadline; with its answer
// checked; and with a ledger of each request (counts and sizes, never text).
// Whatever goes wrong (off, at the limit, too long, slow, failing, malformed,
// declined), the answer is a plain message and the app falls back to its rules.

import type { Db } from '../db/db';
import type { AiConfig } from '../config';
import { userTime } from '../routines/engine';
import { civilOf, resolve } from '../../shared/time/zone';
import { monthStartOf } from '../../shared/time/civil';
import type { AiCall, AiProvider, AiPurpose } from './provider';

export interface AiDeps { db: Db; config: AiConfig | null; provider: AiProvider | null; now: () => Date }

export type AiFailure = 'off' | 'not_enabled' | 'limit' | 'too_long' | 'timeout' | 'failed' | 'malformed' | 'declined' | 'budget';
export type AiOutcome<T> = { ok: true; value: T } | { ok: false; reason: AiFailure; message: string };

export const AI_MESSAGES: Record<AiFailure, string> = {
  off: 'AI isn’t set up on this server, so the rules read it instead.',
  not_enabled: 'AI is off. Turn it on in Settings → AI to use it; the rules read it instead.',
  limit: 'You’ve reached your AI limit for now, so the rules read it instead. It resets tomorrow (or next month for the monthly limit).',
  too_long: 'That’s longer than AI is set to read, so the rules read it instead.',
  timeout: 'The AI took too long to answer, so the rules read it instead.',
  failed: 'The AI couldn’t be reached just now, so the rules read it instead.',
  malformed: 'The AI’s answer didn’t come back in the expected shape, so the rules read it instead.',
  declined: 'The AI declined this one, so the rules read it instead.',
  budget: 'That needed more reading than one AI request is allowed, so the rules answer it instead.',
};

/** What's sent, for whom, and why: shown before the first request, and in Settings → AI. */
export const DISCLOSURE = {
  capture: 'Reading text with AI sends the text you pasted and today’s date and time. Not your people, projects, tasks or anything else.',
  assistant: 'Asking with AI sends your question and today’s date, then the records it looks up to answer: task titles, dates and status, project names, the names of people a task is with and their role, appointment titles and times, and free time. Never descriptions, notes, attachments, contact details or passwords.',
  provider: 'It goes to Anthropic (Claude), under your server’s API key, and only when you press the AI button. Nothing is sent automatically or on a schedule. Anthropic doesn’t train on API requests by default.',
};

export interface AiSetting { enabled: boolean; consentedAt: string | null }

export async function aiSetting(db: Db, userId: number): Promise<AiSetting> {
  const row = await db.one<{ value: AiSetting }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'ai'`, [userId]);
  return { enabled: !!row?.value?.enabled, consentedAt: row?.value?.consentedAt ?? null };
}

export async function saveAiSetting(db: Db, userId: number, s: AiSetting): Promise<void> {
  await db.query(`INSERT INTO user_settings (user_id, key, value) VALUES ($1, 'ai', $2) ON CONFLICT (user_id, key) DO UPDATE SET value = $2, updated_at = now()`, [userId, JSON.stringify(s)]);
}

/** Requests made today and this month (your days, where you are). */
export async function aiUsage(db: Db, userId: number, now: Date): Promise<{ today: number; month: number }> {
  const u = await userTime(db, userId);
  const local = civilOf(now, u.zone);
  const dayStart = resolve(local.date, '00:00', u.zone), monthStart = resolve(monthStartOf(local.date), '00:00', u.zone);
  const r = await db.one<{ today: string; month: string }>(
    `SELECT count(*) FILTER (WHERE created_at >= $2) AS today, count(*) FILTER (WHERE created_at >= $3) AS month FROM ai_requests WHERE user_id = $1 AND status <> 'limited'`,
    [userId, dayStart.toISOString(), monthStart.toISOString()]);
  return { today: Number(r?.today ?? 0), month: Number(r?.month ?? 0) };
}

/**
 * Run one request, if everything allows it. `input` is what the limit on length applies to (the pasted text or the
 * question); `check` turns the provider's answer into what's returned, or null when it doesn't hold up.
 */
export async function runAi<T, R>(deps: AiDeps, userId: number, purpose: AiPurpose, input: string, call: AiCall<T>, check: (out: T) => R | null): Promise<AiOutcome<R>> {
  const fail = (reason: AiFailure): AiOutcome<R> => ({ ok: false, reason, message: AI_MESSAGES[reason] });
  if (!deps.config || !deps.provider) return fail('off');
  if (!(await aiSetting(deps.db, userId)).enabled) return fail('not_enabled');
  if (input.length > deps.config.maxInputChars) return fail('too_long');
  const cfg = deps.config, provider = deps.provider;
  // the limit check and the ledger row together, one request at a time per account, so two at once can't both slip under
  const reserved = await deps.db.tx(async (t) => {
    await t.query(`SELECT pg_advisory_xact_lock(hashtext('ai:' || $1::text))`, [userId]);
    const used = await aiUsage(t, userId, deps.now());
    if (used.today >= cfg.dailyLimit || used.month >= cfg.monthlyLimit) {
      await t.query(`INSERT INTO ai_requests (user_id, purpose, provider, model, status, created_at) VALUES ($1, $2, $3, $4, 'limited', $5)`, [userId, purpose, provider.name, provider.model, deps.now().toISOString()]);
      return null;
    }
    return (await t.one<{ id: number }>(`INSERT INTO ai_requests (user_id, purpose, provider, model, status, created_at) VALUES ($1, $2, $3, $4, 'failed', $5) RETURNING id`, [userId, purpose, provider.name, provider.model, deps.now().toISOString()]))!.id;
  });
  if (reserved === null) return fail('limit');
  const started = Date.now();
  const deadline = AbortSignal.timeout(cfg.timeoutMs);
  const finish = (status: string, a?: { inputTokens: number; outputTokens: number; bytesSent: number }) => deps.db.query(
    `UPDATE ai_requests SET status = $2, input_tokens = $3, output_tokens = $4, bytes_sent = $5, duration_ms = $6 WHERE id = $1`,
    [reserved, status, a?.inputTokens ?? null, a?.outputTokens ?? null, a?.bytesSent ?? Buffer.byteLength(call.system + call.content), Date.now() - started]);
  try {
    const answer = await Promise.race([
      provider.run(call, deadline),
      new Promise<never>((_, reject) => deadline.addEventListener('abort', () => reject(new Error('timeout')), { once: true })),
    ]);
    if (answer.status === 'declined') { await finish('failed', answer); return fail('declined'); }
    // over its token budget: it still counts against your limits (it used tokens)
    if (answer.status === 'limited') { await finish('failed', answer); return fail('budget'); }
    const value = answer.output === null ? null : check(answer.output);
    if (value === null) { await finish('malformed', answer); return fail('malformed'); }
    await finish('ok', answer);
    return { ok: true, value };
  } catch (err) {
    const timedOut = deadline.aborted;
    await finish(timedOut ? 'timeout' : 'failed');
    // never the text or the answer: only what kind of failure it was
    console.warn(`[ai] ${purpose} ${timedOut ? 'timed out' : `failed: ${err instanceof Error ? err.constructor.name : 'error'}${typeof (err as { status?: unknown }).status === 'number' ? ` ${String((err as { status: number }).status)}` : ''}`}`);
    return fail(timedOut ? 'timeout' : 'failed');
  }
}
