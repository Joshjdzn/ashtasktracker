// AI on the device (Phase 7): whether it's set up and on, what's sent (shown
// before the first request, and in Settings → AI), "Read with AI" for pasted
// text, and Settings → AI itself. Nothing is sent unless you press an AI
// button; any failure falls back to the rules with a plain message.

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { api, useSave } from '../api';
import { extract, type ExtractContext, type Extraction } from '../../../shared/capture/extract';
import { type AiCaptureItem, fromAi } from '../../../shared/capture/ai';
import { Button, Dialog, Field, Panel, useOnline, useToast } from './ui';

export interface AiStatus {
  available: boolean;
  enabled: boolean;
  consentedAt: string | null;
  provider: string | null;
  model: string | null;
  limits: { daily: number; monthly: number; maxInputChars: number } | null;
  used: { today: number; month: number };
  disclosure: { capture: string; assistant: string; provider: string };
}
export type AiResult<T> = { ok: true; value: T } | { ok: false; reason: string; message: string };

export function useAi(): { on: boolean; status: AiStatus | null } {
  const online = useOnline();
  const q = useQuery({ queryKey: ['ai-status'], queryFn: () => api<AiStatus>('/api/ai/status'), staleTime: 60_000, enabled: online, retry: false });
  return { on: !!q.data?.enabled && online, status: q.data ?? null };
}

/** Shown before sending: what goes, to whom, and why. Once you've seen it, you can skip it next time. */
export function AiDisclosure({ open, what, onCancel, onSend, status }: { open: boolean; what: 'capture' | 'assistant'; onCancel: () => void; onSend: () => void; status: AiStatus | null }) {
  return (
    <Dialog open={open} onClose={onCancel} title="Send this to AI?"
      footer={<><Button variant="ghost" onClick={onCancel}>Cancel</Button><Button variant="primary" icon={<Sparkles aria-hidden />} onClick={onSend}>Send</Button></>}>
      <div className="stack s3">
        <p>{status?.disclosure[what]}</p>
        <p className="dim small">{status?.disclosure.provider}</p>
        {status?.limits && <p className="dim small">{status.used.today} of {status.limits.daily} requests used today, {status.used.month} of {status.limits.monthly} this month.</p>}
      </div>
    </Dialog>
  );
}

/** "Read with AI": the text to the provider, its answer checked and matched to your records here. */
export function AiCapture({ text, ctx, onResult }: { text: string; ctx: ExtractContext; onResult: (e: Extraction, note?: string) => void }) {
  const { status } = useAi();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const read = useSave((t: string) => api<AiResult<{ items: AiCaptureItem[]; dropped: number }>>('/api/ai/capture', { body: { text: t } }), {
    onSuccess: (r, t) => {
      if (r.ok) { onResult(fromAi(r.value.items, t, ctx, r.value.dropped)); return; }
      toast({ kind: 'error', message: r.message });
      onResult(extract(t, ctx));
    },
  });
  return (
    <>
      <Button variant="ghost" icon={<Sparkles aria-hidden />} busy={read.isPending} disabled={!text.trim()} onClick={() => setAsking(true)}>Read with AI</Button>
      <AiDisclosure open={asking} what="capture" status={status} onCancel={() => setAsking(false)}
        onSend={() => { setAsking(false); read.mutate(text, { onError: () => { toast({ kind: 'error', message: 'The AI couldn’t be reached, so the rules read it instead.' }); onResult(extract(text, ctx)); } }); }} />
    </>
  );
}

/** Settings → AI: what it's for, what's sent, your consent, usage against your limits. */
export function AiSettings() {
  const { status } = useAi();
  const [agree, setAgree] = useState(false);
  const toast = useToast();
  const save = useSave((b: { enabled: boolean; consent?: boolean }) => api<{ ok: boolean; message?: string }>('/api/ai/settings', { method: 'PUT', body: b }), {
    onSuccess: (r) => toast(r.ok ? { kind: 'ok', message: 'Saved.' } : { kind: 'error', message: r.message ?? 'Not saved.' }),
  });
  if (!status) return <Panel><p className="dim">Connect to the internet to see AI settings. Everything else works without it.</p></Panel>;
  return (
    <div className="stack s4">
      <Panel title="What AI is for here" sub="Ash Tasks works fully without it. The rules order your day, make suggestions, read pasted text and answer the common questions, on your device.">
        <ul className="plain-bullets">
          <li><b>Reading pasted text</b>, when you press <i>Read with AI</i> on Capture text: it can understand messier writing than the rules.</li>
          <li><b>Free-form questions</b> on Ask, when the rules don’t know the question.</li>
        </ul>
        <p className="dim small">Never automatically, never on a schedule. What it suggests is shown for you to approve; it can’t change anything itself.</p>
      </Panel>
      {!status.available ? (
        <Panel title="Not set up"><p>This server has no AI provider configured. The owner can add one (docs/production.md §12): an Anthropic API key, and limits.</p></Panel>
      ) : (
        <Panel title="What’s sent" sub={`To ${status.provider === 'anthropic' ? 'Anthropic' : status.provider} (${status.model ?? ''}).`}>
          <div className="stack s3">
            <p>{status.disclosure.capture}</p>
            <p>{status.disclosure.assistant}</p>
            <p className="dim small">{status.disclosure.provider}</p>
            {status.enabled ? (
              <div className="row-flex">
                <span className="chip mint">On{status.consentedAt ? ` since ${new Date(status.consentedAt).toLocaleDateString()}` : ''}</span>
                <Button variant="ghost" busy={save.isPending} onClick={() => save.mutate({ enabled: false })}>Turn AI off</Button>
              </div>
            ) : (
              <>
                <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />I understand what’s sent, and to whom.</label>
                <div><Button variant="primary" disabled={!agree} busy={save.isPending} onClick={() => save.mutate({ enabled: true, consent: true })}>Turn AI on</Button></div>
              </>
            )}
          </div>
        </Panel>
      )}
      {status.limits && (
        <Panel title="Usage">
          <div className="fields g-2">
            <Field label="Today"><span className="tnum">{status.used.today} of {status.limits.daily} requests</span></Field>
            <Field label="This month"><span className="tnum">{status.used.month} of {status.limits.monthly} requests</span></Field>
          </div>
          <p className="dim small">At a limit, AI stops and the rules answer instead; it never spends past it. Limits are set by the server’s owner (AI_DAILY_LIMIT, AI_MONTHLY_LIMIT). Text longer than {status.limits.maxInputChars.toLocaleString()} characters is read by the rules.</p>
        </Panel>
      )}
    </div>
  );
}
