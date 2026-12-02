// Settings → Calendar: connecting Google Calendar (what it's allowed to do, in
// plain words), which calendars are synced, shown and count as busy, your
// hours (working hours, buffers, protected time) for capacity, and reminders.

import '../styles/calendar.css';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AvailabilitySchema, DEFAULT_AVAILABILITY, type Availability, type Calendar } from '../../../shared/calendar/model';
import type { GoogleStatus } from '../../../shared/tasks/model';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, useSave } from '../api';
import { useReauth } from '../reauth';
import { useActions } from '../store/actions';
import { useData, useDay, useStore } from '../store/react';
import { ago, clock, minutesLabel, timeLabel } from '../format';
import { availabilityOf, liveCalendars, prefsOf } from '../calendar/use';
import { Button, Dialog, Field, FormError, Panel, fieldProps, useToast } from '../components/ui';

const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Google Calendar is connected. Your main calendar is syncing; choose any others below.' },
  denied: { ok: false, text: 'You didn’t allow access at Google, so nothing was connected.' },
  expired: { ok: false, text: 'That took too long or came back to a different session. Try connecting again.' },
  scopes: { ok: false, text: 'Google didn’t give the access Ash Tasks needs (to see your calendars and read events), so nothing was saved. Try again and leave those boxes ticked.' },
  failed: { ok: false, text: 'Connecting didn’t finish. Nothing was saved. Try again in a moment.' },
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function CalendarSettings() {
  return (
    <>
      <GoogleSection />
      <SubscriptionsSection />
      <HoursSection />
      <RemindersSection />
      <FeedSection />
    </>
  );
}

// ── Google ──

function GoogleSection() {
  const data = useData();
  const day = useDay();
  const store = useStore();
  const toast = useToast();
  const reauth = useReauth();
  const [params, setParams] = useSearchParams();
  const [result] = useState(() => params.get('google'));
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (params.has('google')) setParams((p) => { const n = new URLSearchParams(p); n.delete('google'); return n; }, { replace: true }); }, [params, setParams]);
  useEffect(() => { if (result === 'connected') void store.sync(); }, [result, store]);
  const g = data.google;
  const connect = useSave(() => reauth(() => api<{ url: string }>('/api/google/connect', { body: {} })), { onSuccess: (r) => { window.location.assign(r.url); } });
  const syncNow = useSave(() => api<{ result: { status: string; error?: string }; google: GoogleStatus | null; calendars: Calendar[] }>('/api/google/sync', { body: {} }), {
    onSuccess: (r) => {
      store.absorb({ google: r.google, calendars: r.calendars });
      void store.sync();
      toast(r.result.status === 'ok' ? { kind: 'ok', message: 'Google Calendar is up to date.' } : { kind: 'error', message: r.result.error ?? 'Google Calendar didn’t update. It tries again by itself.' });
    },
  });
  const disconnect = useSave(() => api<{ google: null; calendars: Calendar[] }>('/api/google/disconnect', { body: {} }), {
    onSuccess: (r) => { store.absorb({ google: null, calendars: r.calendars }); setConfirm(false); void store.sync(); toast({ kind: 'ok', message: 'Google Calendar is disconnected, and its access revoked.' }); },
  });
  const notice = result ? RESULT[result] : null;
  const google = liveCalendars(data).filter((c) => c.source === 'google').sort((a, b) => Number(b.isWriteTarget) - Number(a.isWriteTarget) || Number(b.selected) - Number(a.selected) || a.name.localeCompare(b.name));

  return (
    <Panel label="Google Calendar" title={<>Google Calendar <span className="chip yellow cal-chip">Beta</span></>} sub={g ? g.accountEmail : 'Not connected'}>
      <div className="stack s3">
        <p className="cal-help">Beta: checked against a stand-in that behaves as Google documents, not yet against a real Google account.</p>
        {notice && <div className={`cal-notice ${notice.ok ? 'ok' : 'warn'}`} role="status">{notice.ok ? <CheckCircle2 aria-hidden /> : <AlertTriangle aria-hidden />}<div><p>{notice.text}</p></div></div>}
        {!g || g.status === 'disconnected' ? (
          <>
            <p>See your Google events beside your tasks, tie tasks to appointments, and put time you block for tasks in a calendar of its own.</p>
            <ul className="cal-perms">
              <li>It <b>reads</b> your list of calendars and their events.</li>
              <li>It makes <b>one calendar of its own</b>, “Ash Tasks”, for your time blocks, and only ever writes there.</li>
              <li>It <b>can’t change</b> your other calendars or their events. You can revoke its access any time, here or in your Google account.</li>
            </ul>
            <p className="cal-help">You’ll confirm with a code from your authenticator app, then sign in at Google.</p>
            {connect.error && <FormError error={connect.error} />}
            <div className="cal-actions"><Button variant="primary" busy={connect.isPending} onClick={() => connect.mutate(undefined)}>Connect Google Calendar</Button></div>
          </>
        ) : (
          <>
            {g.status === 'needs_reauth' && (
              <div className="cal-notice warn" role="status"><AlertTriangle aria-hidden /><div><b>Google stopped accepting Ash Tasks’ access.</b><p>Your calendar isn’t updating; what’s here stays as it was. Connect again to carry on (nothing is duplicated).</p>
                <Button variant="sm primary" busy={connect.isPending} onClick={() => connect.mutate(undefined)}>Connect again</Button></div></div>
            )}
            {g.status !== 'needs_reauth' && g.lastError && (
              <div className="cal-notice" role="status"><AlertTriangle aria-hidden /><div><b>Not updating right now.</b><p>{g.lastError}{g.nextAttemptAt ? ` It tries again at ${clock(g.nextAttemptAt, day.tz)}.` : ''}</p></div></div>
            )}
            <p className="cal-help">{g.lastSyncAt ? `Updated ${ago(g.lastSyncAt)}.` : 'Not updated yet.'} Changes in Google arrive within a few minutes. {g.canWrite ? 'Time blocks go to your “Ash Tasks” calendar there.' : 'Time blocks stay here: writing to Google wasn’t allowed.'}</p>
            <div className="cal-actions">
              <Button variant="sm" icon={<RefreshCw aria-hidden />} busy={syncNow.isPending} onClick={() => syncNow.mutate(undefined)} disabled={g.status === 'needs_reauth'}>Update now</Button>
              <Button variant="sm ghost danger" onClick={() => setConfirm(true)}>Disconnect</Button>
            </div>
            {syncNow.error && <FormError error={syncNow.error} />}
            {google.length > 0 && <CalendarList cals={google} />}
          </>
        )}
      </div>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Disconnect Google Calendar?"
        footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Keep it</Button><Button variant="danger" busy={disconnect.isPending} onClick={() => disconnect.mutate(undefined)}>Disconnect</Button></>}>
        <p>Ash Tasks’ access is revoked at Google and its keys deleted here. Your Google calendars stop showing. Appointments your tasks are tied to are kept, so those tasks keep their dates. Your time blocks stay here; the “Ash Tasks” calendar in Google is left as it is (delete it there if you like).</p>
        {disconnect.error && <FormError error={disconnect.error} />}
      </Dialog>
    </Panel>
  );
}

function CalendarList({ cals }: { cals: Calendar[] }) {
  const act = useActions();
  return (
    <div className="cal-cals" role="table" aria-label="Your Google calendars">
      <div className="cal-cals-head" role="row"><span role="columnheader">Calendar</span><span role="columnheader">Sync</span><span role="columnheader">Show</span><span role="columnheader">Busy</span></div>
      {cals.map((c) => (
        <div key={String(c.id)} className="cal-cals-row" role="row">
          <span role="cell" className="name"><span className="cal-dot" style={{ background: c.color ?? 'var(--neutral)' }} /><span><b>{c.name}</b>
            <span className="cal-meta">{c.isWriteTarget ? 'Where your time blocks go' : c.accessRole === 'reader' || c.accessRole === 'freeBusyReader' ? 'Read only' : c.selected ? (c.syncError ?? (c.syncedAt ? `Updated ${ago(c.syncedAt)}` : 'Waiting for its first update')) : 'Not synced'}</span></span></span>
          <span role="cell"><input type="checkbox" aria-label={`Sync ${c.name}`} checked={c.selected} disabled={c.isWriteTarget}
            onChange={(e) => act.cal.updateCalendar(c, { selected: e.target.checked }, e.target.checked ? `Syncing ${c.name}` : `Stopped syncing ${c.name} (its events stay until removed)`)} /></span>
          <span role="cell"><input type="checkbox" aria-label={`Show ${c.name}`} checked={c.shown} onChange={(e) => act.cal.updateCalendar(c, { shown: e.target.checked }, e.target.checked ? `Showing ${c.name}` : `Hid ${c.name}`)} /></span>
          <span role="cell"><input type="checkbox" aria-label={`${c.name} counts as busy`} checked={c.countsAsBusy} disabled={c.isWriteTarget}
            onChange={(e) => act.cal.updateCalendar(c, { countsAsBusy: e.target.checked }, e.target.checked ? `${c.name} counts as busy` : `${c.name} doesn’t count as busy`)} /></span>
        </div>
      ))}
      <p className="cal-help">Busy calendars take time from your free time when Ash Tasks works out how full a day is. Your time blocks are counted as blocked time already.</p>
    </div>
  );
}

// ── your hours ──

function HoursSection() {
  const data = useData();
  const act = useActions();
  const saved = availabilityOf(data);
  const [a, setA] = useState<Availability>(saved);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(saved);
  useEffect(() => { setA(JSON.parse(key) as Availability); }, [key]);
  const dirty = JSON.stringify(a) !== key;
  const setDay = (wd: number, ranges: [string, string][]) => setA((x) => ({ ...x, days: { ...x.days, [String(wd)]: ranges } }));
  const save = () => {
    const r = AvailabilitySchema.safeParse(a);
    if (!r.success) { setError(r.error.issues[0]?.message ?? 'Check the times.'); return; }
    setError(null);
    act.cal.setAvailability(r.data);
  };
  return (
    <Panel title="Your hours" sub="For how full each day is: the hours you’ll take on tasks, time kept clear around events, and time that isn’t for tasks.">
      <div className="stack s3">
        <div className="cal-hours-days">
          {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
            const ranges = (a.days[String(wd) as keyof Availability['days']] ?? []) as [string, string][];
            return (
              <div key={wd} className="cal-hours-day">
                <label className="check"><input type="checkbox" checked={ranges.length > 0} onChange={(e) => setDay(wd, e.target.checked ? [['09:00', '17:00']] : [])} />{WEEKDAYS[wd]}</label>
                {ranges.length === 0 ? <span className="cal-meta">Not a working day</span> : (
                  <div className="cal-ranges">
                    {ranges.map(([f, t], i) => (
                      <span key={i} className="cal-range">
                        <input className="input sm" type="time" step={900} aria-label={`${WEEKDAYS[wd]} from`} value={f} onChange={(e) => setDay(wd, ranges.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
                        <span>to</span>
                        <input className="input sm" type="time" step={900} aria-label={`${WEEKDAYS[wd]} to`} value={t} onChange={(e) => setDay(wd, ranges.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
                        {ranges.length > 1 && <button className="icon-btn" aria-label="Remove these hours" onClick={() => setDay(wd, ranges.filter((_, j) => j !== i))}><Trash2 aria-hidden /></button>}
                      </span>
                    ))}
                    {ranges.length < 3 && <button className="link" onClick={() => setDay(wd, [...ranges, ['18:00', '20:00']])}>Add hours</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <label className="cal-lbl cal-narrow">Keep clear around each busy event
          <select className="select sm" value={a.bufferMin} onChange={(e) => setA((x) => ({ ...x, bufferMin: Number(e.target.value) }))}>
            {[0, 5, 10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m ? minutesLabel(m) : 'Nothing'}</option>)}
          </select>
        </label>
        <div className="stack s2">
          <b>Protected time</b>
          <p className="cal-help">Lunch, a school run, a morning kept for deep work: never counted as free.</p>
          {a.protected.map((p, i) => (
            <div key={i} className="cal-protect">
              <input className="input sm" aria-label="What it’s for" value={p.label} maxLength={60} onChange={(e) => setA((x) => ({ ...x, protected: x.protected.map((q, j) => (j === i ? { ...q, label: e.target.value } : q)) }))} />
              <div className="seg" role="group" aria-label={`Days for ${p.label || 'this'}`}>
                {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
                  <button key={wd} className={p.weekdays.includes(wd) ? 'on' : ''} aria-pressed={p.weekdays.includes(wd)}
                    onClick={() => setA((x) => ({ ...x, protected: x.protected.map((q, j) => (j === i ? { ...q, weekdays: q.weekdays.includes(wd) ? q.weekdays.filter((d) => d !== wd) : [...q.weekdays, wd].sort() } : q)) }))}>{WEEKDAYS[wd]!.slice(0, 2)}<span className="sr-only"> ({WEEKDAYS[wd]})</span></button>
                ))}
              </div>
              <input className="input sm" type="time" step={900} aria-label="From" value={p.from} onChange={(e) => setA((x) => ({ ...x, protected: x.protected.map((q, j) => (j === i ? { ...q, from: e.target.value } : q)) }))} />
              <input className="input sm" type="time" step={900} aria-label="To" value={p.to} onChange={(e) => setA((x) => ({ ...x, protected: x.protected.map((q, j) => (j === i ? { ...q, to: e.target.value } : q)) }))} />
              <button className="icon-btn" aria-label={`Remove ${p.label || 'this'}`} onClick={() => setA((x) => ({ ...x, protected: x.protected.filter((_, j) => j !== i) }))}><Trash2 aria-hidden /></button>
            </div>
          ))}
          {a.protected.length < 20 && <div><Button variant="sm ghost" icon={<Plus aria-hidden />} onClick={() => setA((x) => ({ ...x, protected: [...x.protected, { label: 'Focus', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '10:30' }] }))}>Add protected time</Button></div>}
        </div>
        {error && <FormError error={new ApiError(400, error)} />}
        <div className="cal-actions">
          <Button variant="primary" onClick={save} disabled={!dirty}>Save your hours</Button>
          {data.settings.availability && <Button variant="ghost" onClick={() => act.cal.setAvailability(null)}>Back to the usual hours</Button>}
          {dirty && <Button variant="ghost" onClick={() => setA(saved)}>Undo changes</Button>}
        </div>
        {!data.settings.availability && <p className="cal-help">These are the usual hours ({describe(DEFAULT_AVAILABILITY)}) until you save your own.</p>}
      </div>
    </Panel>
  );
}
const describe = (a: Availability) => `weekdays ${(a.days['1']?.[0] ?? []).map(timeLabel).join('–')}, lunch kept clear, ${a.bufferMin} min around events`;

// ── reminders ──

function RemindersSection() {
  const data = useData();
  const act = useActions();
  const prefs = prefsOf(data);
  return (
    <Panel title="Calendar reminders" sub="Through your usual notifications (Settings → Notifications decides where they go and your quiet hours).">
      <div className="stack s3">
        <label className="cal-lbl cal-narrow">Before each appointment
          <select className="select" value={prefs.appointmentReminderMin ?? ''} onChange={(e) => {
            const v = e.target.value === '' ? null : Number(e.target.value);
            act.cal.setPrefs({ ...prefs, appointmentReminderMin: v }, v === null ? 'No reminders before appointments' : `Reminders ${minutesLabel(v)} before appointments`);
          }}>
            <option value="">No reminder</option>
            {[10, 15, 30, 60, 120, 1440].map((m) => <option key={m} value={m}>{m === 1440 ? 'A day before' : `${minutesLabel(m)} before`}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={prefs.blockReminders} onChange={(e) => act.cal.setPrefs({ ...prefs, blockReminders: e.target.checked }, e.target.checked ? 'Reminders when a time block starts' : 'No reminders for time blocks')} />Remind me when a time block starts</label>
        <p className="cal-help">Appointments are yours (made here) and Google events you’ve tied a task to or marked as an appointment. Other Google events don’t remind you here; Google does that.</p>
      </div>
    </Panel>
  );
}

// ── other calendars (ICS addresses) ──

function SubscriptionsSection() {
  const data = useData();
  const store = useStore();
  const act = useActions();
  const toast = useToast();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const subs = liveCalendars(data).filter((c) => c.source === 'ics').sort((a, b) => a.name.localeCompare(b.name));
  const done = (r: { calendars: Calendar[]; result?: { error: string | null } }, message: string) => {
    store.absorb({ calendars: r.calendars });
    void store.sync();
    toast(r.result?.error ? { kind: 'error', message: r.result.error } : { kind: 'ok', message });
  };
  const add = useSave((b: { name: string; url: string }) => api<{ calendars: Calendar[]; result: { error: string | null } }>('/api/calendar/subscriptions', { body: b }), {
    onSuccess: (r, b) => { setName(''); setUrl(''); done(r, `Subscribed to ${b.name}`); },
  });
  const refresh = useSave((c: Calendar) => api<{ calendars: Calendar[]; result: { error: string | null } }>(`/api/calendar/subscriptions/${String(c.id)}/refresh`, { body: {} }), {
    onSuccess: (r, c) => done(r, `${c.name} is up to date`),
  });
  const remove = useSave((c: Calendar) => api<{ calendars: Calendar[] }>(`/api/calendar/subscriptions/${String(c.id)}`, { method: 'DELETE' }), {
    onSuccess: (r, c) => done(r, `Unsubscribed from ${c.name}`),
  });
  const err = add.error?.fields ?? {};
  return (
    <Panel title="Other calendars" sub="Subscribe to a calendar’s ICS (iCal) address: a school or club calendar, a shared family one, a work calendar. Read-only, updated every hour.">
      <div className="stack s3">
        {subs.map((c) => (
          <div key={String(c.id)} className="cal-sub-row">
            <span className="cal-dot" style={{ background: c.color ?? 'var(--neutral)' }} />
            <span className="name"><b>{c.name}</b><span className="cal-meta">{c.syncError ?? (c.syncedAt ? `Updated ${ago(c.syncedAt)}` : 'Not updated yet')}</span></span>
            <label className="check"><input type="checkbox" checked={c.shown} onChange={(e) => act.cal.updateCalendar(c, { shown: e.target.checked }, e.target.checked ? `Showing ${c.name}` : `Hid ${c.name}`)} />Show</label>
            <label className="check"><input type="checkbox" checked={c.countsAsBusy} onChange={(e) => act.cal.updateCalendar(c, { countsAsBusy: e.target.checked }, e.target.checked ? `${c.name} counts as busy` : `${c.name} doesn’t count as busy`)} />Busy</label>
            <Button variant="sm ghost" icon={<RefreshCw aria-hidden />} busy={refresh.isPending && refresh.variables === c} onClick={() => refresh.mutate(c)} aria-label={`Update ${c.name} now`}>Update</Button>
            <Button variant="sm ghost danger" icon={<Trash2 aria-hidden />} onClick={() => remove.mutate(c)} aria-label={`Unsubscribe from ${c.name}`}>Remove</Button>
          </div>
        ))}
        <form className="cal-sub-add" onSubmit={(e) => { e.preventDefault(); add.mutate({ name: name.trim() || 'Calendar', url }); }} noValidate>
          <Field label="Name" htmlFor="ics-name" error={err.name}>
            <input id="ics-name" className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="School" />
          </Field>
          <Field label="Address" htmlFor="ics-url" error={err.url} help="Starts with https:// or webcal://. Ash Tasks only fetches public addresses.">
            <input {...fieldProps('ics-url', err.url)} className="input" value={url} maxLength={2000} inputMode="url" onChange={(e) => setUrl(e.target.value)} placeholder="webcal://…/calendar.ics" />
          </Field>
          {add.error && !Object.keys(err).length && <FormError error={add.error} />}
          <div className="cal-actions"><Button type="submit" variant="primary" busy={add.isPending} disabled={!url.trim()}>Subscribe</Button></div>
        </form>
      </div>
    </Panel>
  );
}

// ── your private feed ──

function FeedSection() {
  const reauth = useReauth();
  const toast = useToast();
  const status = useQuery({ queryKey: ['calendar-feed'], queryFn: () => api<{ active: boolean; createdAt: string | null; lastUsedAt: string | null }>('/api/calendar/feed') });
  const [url, setUrl] = useState<string | null>(null);
  const make = useSave(() => reauth(() => api<{ url: string }>('/api/calendar/feed', { body: {} })), { onSuccess: (r) => setUrl(r.url) });
  const stop = useSave(() => api<{ active: boolean }>('/api/calendar/feed', { method: 'DELETE' }), { onSuccess: () => { setUrl(null); toast({ kind: 'ok', message: 'Your calendar address is turned off.' }); } });
  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); toast({ kind: 'ok', message: 'Copied the address.' }); } catch { toast({ kind: 'error', message: 'Couldn’t copy it: select the address and copy it yourself.' }); }
  };
  const active = status.data?.active;
  return (
    <Panel title="Your calendar in other apps" sub="A private address Apple Calendar, Outlook or Google can subscribe to: your tasks with a day, deadlines, time blocks and the appointments you made here.">
      <div className="stack s3">
        <p className="cal-help">Anyone with the address can see those titles, so keep it to yourself. Making a new one turns the old one off. Other apps check it every half hour or so.</p>
        {url && (
          <div className="cal-feed">
            <input className="input" readOnly value={url} aria-label="Your calendar address" onFocus={(e) => e.target.select()} />
            <Button variant="sm" onClick={() => { void copy(); }}>Copy</Button>
          </div>
        )}
        {url && <p className="cal-help">Shown once: copy it now. If you lose it, make a new one.</p>}
        {!url && active && <p className="cal-help">On since {status.data!.createdAt ? ago(status.data!.createdAt) : 'earlier'}{status.data!.lastUsedAt ? `; last read ${ago(status.data!.lastUsedAt)}` : '; not read yet'}.</p>}
        {make.error && <FormError error={make.error} />}
        <div className="cal-actions">
          <Button variant={active ? 'sm' : 'primary'} busy={make.isPending} onClick={() => make.mutate(undefined)}>{active ? 'Make a new address' : 'Make an address'}</Button>
          {active && <Button variant="sm ghost danger" busy={stop.isPending} onClick={() => stop.mutate(undefined)}>Turn it off</Button>}
        </div>
      </div>
    </Panel>
  );
}
