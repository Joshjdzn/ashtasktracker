// AI, when you ask for it (Phase 7): its status and your consent (Settings →
// AI), reading pasted text, and answering a free-form question. Signed-in use
// only (an API token can't spend AI requests). Each answer is checked here:
// items must quote the text, references and proposals must name records the
// lookups returned, dates must be real. Nothing here changes your data; a
// proposal is made only when you approve it, through the usual operations.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppCtx } from '../app';
import { parse } from '../http';
import { requireUser } from '../auth/guard';
import { AiCaptureShape, CAPTURE_SYSTEM, captureContent, checkItems } from '../../shared/capture/ai';
import { AiAskShape, ASK_SYSTEM, askContent } from '../../shared/intel/ask';
import { isRealDate } from '../../shared/time/civil';
import { civilOf } from '../../shared/time/zone';
import { logicalDate } from '../../shared/time/logicalday';
import { userTime } from '../routines/engine';
import { loadWorld } from '../intel/world';
import { lookups } from '../ai/lookups';
import { AI_MESSAGES, DISCLOSURE, aiSetting, aiUsage, runAi, saveAiSetting, type AiDeps } from '../ai/service';

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function registerAi(app: FastifyInstance, ctx: AppCtx) {
  const deps = (): AiDeps => ({ db: ctx.db, config: ctx.config.ai, provider: ctx.ai ?? null, now: ctx.now });

  app.get('/api/ai/status', async (req) => {
    const { user } = requireUser(req);
    const s = await aiSetting(ctx.db, user.id);
    const cfg = ctx.config.ai;
    return {
      available: !!cfg && !!ctx.ai, enabled: s.enabled && !!cfg, consentedAt: s.consentedAt,
      provider: ctx.ai?.name ?? null, model: ctx.ai?.model ?? null,
      limits: cfg ? { daily: cfg.dailyLimit, monthly: cfg.monthlyLimit, maxInputChars: cfg.maxInputChars } : null,
      used: await aiUsage(ctx.db, user.id, ctx.now()),
      disclosure: DISCLOSURE,
    };
  });

  app.put('/api/ai/settings', async (req) => {
    const { user } = requireUser(req);
    const body = parse(z.object({ enabled: z.boolean(), consent: z.boolean().optional() }), req.body);
    if (body.enabled && !ctx.config.ai) return { ok: false, message: AI_MESSAGES.off };
    if (body.enabled && body.consent !== true) return { ok: false, message: 'Turning AI on needs you to agree to what’s sent (shown above).' };
    const cur = await aiSetting(ctx.db, user.id);
    await saveAiSetting(ctx.db, user.id, { enabled: body.enabled, consentedAt: body.enabled ? new Date(ctx.now()).toISOString() : cur.consentedAt });
    return { ok: true, enabled: body.enabled };
  });

  app.post('/api/ai/capture', async (req) => {
    const { user } = requireUser(req);
    const { text } = parse(z.object({ text: z.string().trim().min(1, 'Paste some text first.').max(100_000) }), req.body);
    const u = await userTime(ctx.db, user.id);
    const now = ctx.now();
    const today = logicalDate(now, u.zone, u.rollover);
    const content = captureContent(text, { today, now: civilOf(now, u.zone).time, weekStart: u.weekStart });
    return runAi(deps(), user.id, 'capture', text, { purpose: 'capture', system: CAPTURE_SYSTEM, content, shape: AiCaptureShape },
      (out) => checkItems(out.items, text));
  });

  app.post('/api/ai/ask', async (req) => {
    const { user } = requireUser(req);
    const { question } = parse(z.object({ question: z.string().trim().min(1, 'Ask something first.').max(1000) }), req.body);
    const now = ctx.now();
    const { w, states } = await loadWorld(ctx.db, user.id, now);
    const { list, seen } = lookups(w, states);
    const content = askContent(question, { today: w.day.today, now: civilOf(now, w.day.tz).time, weekday: WEEKDAY[new Date(`${w.day.today}T12:00:00Z`).getUTCDay()]! });
    return runAi(deps(), user.id, 'assistant', question, { purpose: 'assistant', system: ASK_SYSTEM, content, shape: AiAskShape, lookups: list, maxRounds: 4 }, (out) => {
      // only records the lookups showed it; only dates that exist; only tasks it saw to change
      const refs = out.refs.filter((r) => (r.type === 'task' ? seen.tasks : r.type === 'project' ? seen.projects : seen.events).has(r.id)).slice(0, 30);
      const proposals = out.proposals.filter((p) => (p.action === 'create_task' ? !!p.title && p.title.trim().length > 0 && p.title.length <= 200 : p.taskId !== null && seen.tasks.has(p.taskId))
        && (p.action === 'complete' || p.action === 'create_task' ? p.date === null || isRealDate(p.date) : p.date !== null && isRealDate(p.date)) && p.why.length <= 400).slice(0, 10);
      const answer = out.answer.trim().slice(0, 3000);
      if (!answer) return null;
      return { answer, refs, proposals, dropped: out.refs.length - refs.length + out.proposals.length - proposals.length };
    });
  });
}
