// Settings → Notifications: push on this device (and your other devices),
// Discord, where each kind goes, quiet hours, bundling, the defaults for tasks
// and routines, the morning agenda, the evening review and escalation. Every
// change saves at once; "Send a test" shows a channel working (or why not).

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Monitor, Send, Trash2 } from 'lucide-react';
import { CATEGORY_NAME, NOTIFY_CATEGORIES, type NotifySettings, type NotifyChannel } from '../../../shared/notify';
import { api, ApiError } from '../api';
import { disablePush, enablePush, pushHere, type NotifyState, type PushHere } from '../notify';
import { Button, ErrorState, Field, FormError, Loading, Panel, useToast } from '../components/ui';
import { ago, deviceName } from '../format';
import { useReauth } from '../reauth';

const LEADS = [null, 15, 30, 60, 120, 1440];

export function NotifySettingsPage() {
  const q = useQuery({ queryKey: ['notify-settings'], queryFn: () => api<NotifyState>('/api/notify/settings') });
  const qc = useQueryClient();
  const toast = useToast();
  const [s, setS] = useState<NotifySettings | null>(null);
  useEffect(() => { if (q.data && !s) setS(q.data.settings); }, [q.data, s]);
  if (q.isPending || !s) return q.error ? <ErrorState error={q.error} retry={() => void q.refetch()} /> : <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const state = q.data!;
  const save = async (next: NotifySettings) => {
    setS(next);
    try { await api('/api/notify/settings', { method: 'PUT', body: next as unknown as Record<string, unknown> }); toast({ kind: 'ok', message: 'Saved' }); }
    catch (e) { toast({ kind: 'error', message: (e as Error).message }); setS(state.settings); }
  };
  const setChannel = (cat: (typeof NOTIFY_CATEGORIES)[number], ch: NotifyChannel, on: boolean) => {
    const list = new Set(s.channels[cat]);
    if (on) list.add(ch); else list.delete(ch);
    void save({ ...s, channels: { ...s.channels, [cat]: [...list] } });
  };
  const test = async (channel: 'push' | 'discord') => {
    try {
      const r = await api<{ notification: { deliveries: { channel: string; state: string; error: string | null }[] } }>('/api/notify/test', { body: { channel } });
      const d = r.notification.deliveries.filter((x) => x.channel === channel);
      if (!d.length) toast({ kind: 'error', message: channel === 'push' ? 'No device has push on yet.' : 'Discord isn’t connected.' });
      else if (d.every((x) => x.state === 'sent')) toast({ kind: 'ok', message: channel === 'push' ? `Sent to ${d.length} ${d.length === 1 ? 'device' : 'devices'}. It should arrive in a few seconds.` : 'Sent to Discord.' });
      else toast({ kind: 'error', message: d.find((x) => x.error)?.error ?? 'It didn’t go through.' });
      await qc.invalidateQueries();
    } catch (e) { toast({ kind: 'error', message: (e as Error).message }); }
  };
  const discordOn = state.discord.configured;

  return (
    <div className="stack s4">
      <PushPanel state={state} onTest={() => void test('push')} />
      <DiscordPanel state={state} onTest={() => void test('discord')} />

      <Panel title="What goes where" sub="Everything is kept in the app (the bell). Choose which kinds also come as a push or to Discord.">
        <div className="notif-matrix" role="table" aria-label="Where each kind of notification goes">
          <div role="row" className="nm-row head"><span role="columnheader" /><span role="columnheader">Push</span><span role="columnheader">Discord</span></div>
          {NOTIFY_CATEGORIES.map((c) => (
            <div role="row" className="nm-row" key={c}>
              <span role="rowheader">{CATEGORY_NAME[c]}</span>
              {(['push', 'discord'] as const).map((ch) => (
                <span role="cell" key={ch}>
                  <input type="checkbox" aria-label={`${CATEGORY_NAME[c]} by ${ch === 'push' ? 'push' : 'Discord'}`} checked={s.channels[c].includes(ch)} disabled={ch === 'discord' && !discordOn}
                    onChange={(e) => setChannel(c, ch, e.target.checked)} />
                </span>
              ))}
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Timing">
        <div className="stack s3">
          <label className="check"><input type="checkbox" checked={s.quiet.on} onChange={(e) => void save({ ...s, quiet: { ...s.quiet, on: e.target.checked } })} />Quiet hours: hold push and Discord, keep them in the app</label>
          {s.quiet.on && (
            <div className="fields g-2 inset">
              <Field label="From" htmlFor="q-start"><input id="q-start" className="input" type="time" value={s.quiet.start} onChange={(e) => e.target.value && void save({ ...s, quiet: { ...s.quiet, start: e.target.value } })} /></Field>
              <Field label="Until" htmlFor="q-end" help="Held ones arrive together when it ends. Urgent and must-do ones still come."><input id="q-end" className="input" type="time" value={s.quiet.end} onChange={(e) => e.target.value && void save({ ...s, quiet: { ...s.quiet, end: e.target.value } })} /></Field>
            </div>
          )}
          <div className="fields g-2">
            <Field label="Several at once" htmlFor="n-bundle">
              <select id="n-bundle" className="select" value={s.bundleMin} onChange={(e) => void save({ ...s, bundleMin: Number(e.target.value) as NotifySettings['bundleMin'] })}>
                <option value={0}>Send each one</option><option value={5}>Combine into one message</option><option value={15}>Combine (patiently)</option>
              </select>
            </Field>
            <Field label="Don’t send if late by" htmlFor="n-stale" help="After the server was down, say.">
              <select id="n-stale" className="select" value={s.staleMin} onChange={(e) => void save({ ...s, staleMin: Number(e.target.value) })}>
                {[30, 60, 120, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} h`}</option>)}
              </select>
            </Field>
          </div>
        </div>
      </Panel>

      <Panel title="Defaults" sub="For tasks and routines that don’t have their own reminders (set those in a task’s details or a routine’s options).">
        <div className="stack s3">
          <label className="check"><input type="checkbox" checked={s.task.atTime} onChange={(e) => void save({ ...s, task: { ...s.task, atTime: e.target.checked } })} />A task with a time: remind me at that time</label>
          <Field label="A deadline with a time: remind me" htmlFor="n-lead">
            <select id="n-lead" className="select" value={s.task.deadlineLeadMin ?? ''} onChange={(e) => void save({ ...s, task: { ...s.task, deadlineLeadMin: e.target.value ? Number(e.target.value) : null } })}>
              {LEADS.map((m) => <option key={String(m)} value={m ?? ''}>{m === null ? 'Not at all' : m >= 1440 ? '1 day before' : m >= 60 ? `${m / 60} h before` : `${m} minutes before`}</option>)}
            </select>
          </Field>
          <label className="check"><input type="checkbox" checked={s.routine.atWindowStart} onChange={(e) => void save({ ...s, routine: { atWindowStart: e.target.checked } })} />Routines with a time: remind me when each session starts (a group’s session is one reminder)</label>
        </div>
      </Panel>

      <Panel title="Your day">
        <div className="stack s3">
          <div className="row-flex">
            <label className="check"><input type="checkbox" checked={s.agenda.on} onChange={(e) => void save({ ...s, agenda: { ...s.agenda, on: e.target.checked } })} />Morning agenda at</label>
            <input className="input auto" type="time" aria-label="Morning agenda time" value={s.agenda.at} disabled={!s.agenda.on} onChange={(e) => e.target.value && void save({ ...s, agenda: { ...s.agenda, at: e.target.value } })} />
          </div>
          <div className="row-flex">
            <label className="check"><input type="checkbox" checked={s.review.on} onChange={(e) => void save({ ...s, review: { ...s.review, on: e.target.checked } })} />Evening review reminder at</label>
            <input className="input auto" type="time" aria-label="Evening review time" value={s.review.at} disabled={!s.review.on} onChange={(e) => e.target.value && void save({ ...s, review: { ...s.review, at: e.target.value } })} />
          </div>
          <div className="row-flex">
            <label className="check"><input type="checkbox" checked={s.suggestions.on} onChange={(e) => void save({ ...s, suggestions: { ...s.suggestions, on: e.target.checked } })} />Urgent suggestions, once a day at most, at</label>
            <input className="input auto" type="time" aria-label="Urgent suggestions time" value={s.suggestions.at} disabled={!s.suggestions.on} onChange={(e) => e.target.value && void save({ ...s, suggestions: { ...s.suggestions, at: e.target.value } })} />
          </div>
          <p className="dim small">The review reminder doesn’t come if you’ve already reviewed the day. Urgent suggestions (an overdue promise, preparation for an appointment, too little time before a deadline) come only if one is still open then; the morning agenda mentions the rest.</p>
        </div>
      </Panel>

      <Panel title="Escalation" sub="For tasks and routines you mark “escalate”: if one is still not done after its reminder, one more message, somewhere harder to miss.">
        <div className="fields g-2">
          <Field label="After" htmlFor="n-esc">
            <select id="n-esc" className="select" value={s.escalate.afterMin} onChange={(e) => void save({ ...s, escalate: { ...s.escalate, afterMin: Number(e.target.value) } })}>
              {[10, 15, 30, 60, 120].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} h`}</option>)}
            </select>
          </Field>
          <Field label="By">
            <div className="row-flex">
              {(['push', 'discord'] as const).map((ch) => (
                <label key={ch} className="check"><input type="checkbox" checked={s.escalate.to.includes(ch)}
                  onChange={(e) => { const to = new Set(s.escalate.to); if (e.target.checked) to.add(ch); else to.delete(ch); if (to.size) void save({ ...s, escalate: { ...s.escalate, to: [...to] } }); }} />{ch === 'push' ? 'Push' : 'Discord'}</label>
              ))}
            </div>
          </Field>
        </div>
      </Panel>
    </div>
  );
}

function PushPanel({ state, onTest }: { state: NotifyState; onTest: () => void }) {
  const qc = useQueryClient();
  const reauth = useReauth();
  const [here, setHere] = useState<{ state: PushHere; endpoint: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { void pushHere().then(setHere); }, []);
  const active = state.push.subscriptions.filter((x) => !x.disabledAt);
  const mine = here?.endpoint ? state.push.subscriptions.find((x) => x.endpoint === here.endpoint) : undefined;
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); setHere(await pushHere()); await qc.invalidateQueries({ queryKey: ['notify-settings'] }); } catch (e) { setError(e); } finally { setBusy(false); } };
  return (
    <Panel title="Push" sub="Notifications on your phone and computer, even when Ash Tasks isn’t open.">
      <div className="stack s3">
        {!state.push.ready && <p className="nf-note">Push needs the server’s address (PUBLIC_URL) set before it can be used.</p>}
        <div className="row-flex">
          <BellRing aria-hidden className="ic-sm" />
          <b>This device:</b>
          <span>{here === null ? 'checking…' : here.state === 'on' ? (mine?.disabledAt ? 'off (its subscription expired)' : 'on') : here.state === 'off' ? 'off' : here.state === 'denied' ? 'blocked in the browser’s settings' : here.state === 'ios-install' ? 'add Ash Tasks to your Home Screen first (Share → Add to Home Screen), then open it from there' : 'not supported in this browser'}</span>
          {here && (here.state === 'off' || (here.state === 'on' && mine?.disabledAt)) && <Button variant="primary sm" busy={busy} onClick={() => void run(() => reauth(() => enablePush(state.push.publicKey)))}>Turn on push here</Button>}
          {here?.state === 'on' && !mine?.disabledAt && <Button variant="sm ghost" busy={busy} onClick={() => void run(disablePush)}>Turn off here</Button>}
          {active.length > 0 && <Button variant="sm" icon={<Send aria-hidden />} onClick={onTest}>Send a test</Button>}
        </div>
        <FormError error={error instanceof ApiError || error instanceof Error ? error : null} />
        {state.push.subscriptions.length > 0 && (
          <ul className="plain-list">
            {state.push.subscriptions.map((x) => (
              <li key={x.id}>
                <span className="row-flex"><Monitor aria-hidden className="ic-sm" /><b>{deviceName(x.userAgent)}</b>{x.endpoint === here?.endpoint && <span className="mchip plain">this device</span>}</span>
                <span className="small muted">
                  {x.disabledAt ? `Off: ${x.disabledReason === 'expired' ? 'its subscription expired (turn push on there again)' : x.disabledReason === 'removed' || !x.disabledReason ? 'removed' : x.disabledReason}` : x.lastSuccessAt ? `Last delivered ${ago(x.lastSuccessAt)}` : 'Nothing sent yet'}
                  {!x.disabledAt && x.lastError ? ` · last problem: ${x.lastError}` : ''}
                </span>
                {!x.disabledAt && <Button variant="sm ghost" icon={<Trash2 aria-hidden />} aria-label={`Stop push to ${deviceName(x.userAgent)}`} onClick={() => void api('/api/push/subscriptions/remove', { body: { id: x.id } }).then(() => qc.invalidateQueries({ queryKey: ['notify-settings'] }))}>Stop</Button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function DiscordPanel({ state, onTest }: { state: NotifyState; onTest: () => void }) {
  const qc = useQueryClient();
  const reauth = useReauth();
  const [url, setUrl] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const d = state.discord;
  const save = async (value: string | null) => {
    setBusy(true); setError(null);
    // where reminders go is set with a recent code
    try { await reauth(() => api('/api/notify/discord', { method: 'PUT', body: { url: value } })); setUrl(''); await qc.invalidateQueries({ queryKey: ['notify-settings'] }); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Panel title="Discord" sub="Messages to a private channel in your own Discord server.">
      {d.configured ? (
        <div className="stack s3">
          <div className="row-flex">
            <b>{d.label}</b>
            <span className={`mchip ${d.status === 'ok' ? 'mint' : d.status === 'broken' ? 'red' : 'plain'}`}>{d.status === 'ok' ? 'working' : d.status === 'broken' ? 'stopped working' : 'not tested yet'}</span>
            {d.lastSuccessAt && <span className="dim small">last delivered {ago(d.lastSuccessAt)}</span>}
          </div>
          {d.lastError && <p className="nf-note">{d.lastError} Paste a new webhook to fix it.</p>}
          <div className="row-flex">
            <Button variant="sm" icon={<Send aria-hidden />} onClick={onTest}>Send a test</Button>
            <Button variant="sm ghost" icon={<Trash2 aria-hidden />} busy={busy} onClick={() => void save(null)}>Disconnect</Button>
          </div>
        </div>
      ) : null}
      <form className="stack s3" onSubmit={(e) => { e.preventDefault(); void save(url); }}>
        <Field label={d.configured ? 'Replace the webhook' : 'Webhook address'} htmlFor="discord-url" error={error instanceof ApiError ? error.fields.url : undefined}
          help="In Discord: the channel’s settings → Integrations → Webhooks → New Webhook → Copy Webhook URL. It’s kept encrypted.">
          <input id="discord-url" className="input" value={url} placeholder="https://discord.com/api/webhooks/…" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <div className="row-flex"><Button type="submit" variant="primary sm" busy={busy} disabled={!url.trim()}>Save</Button></div>
        {!(error instanceof ApiError && error.fields.url) && <FormError error={error} />}
      </form>
    </Panel>
  );
}
