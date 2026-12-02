// Settings, like a phone's: a menu, then one page per area: profile and time,
// navigation, notifications, fields, projects, security, devices, this device,
// API tokens, export, backups.

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, ArchiveRestore, ArrowDown, FileArchive, ArrowUp, BellRing, CalendarDays, Clock3, FolderKanban, SlidersHorizontal, Copy, DatabaseBackup, Download, Eye, EyeOff, HardDrive, KeyRound, LaptopMinimal, LogOut, PanelsTopLeft, Pin, PinOff, RefreshCw, ShieldCheck, Smartphone, Sparkles, Trash2, Upload } from 'lucide-react';
import { TOKEN_SCOPES, type ApiTokenInfo, type PasskeyInfo, type BackupStatus, type CleanupRunInfo, type Me, type SessionInfo, type TokenScope, type UndoResult } from '../../../shared/api';
import { api, ApiError, useSave } from '../api';
import { NAV_META, useBoot } from '../components/Shell';
import { DEFAULT_NAV, NAV_ITEMS, type NavPrefs } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { useData, useStore, useSyncState } from '../store/react';
import { Button, Dialog, Empty, ErrorState, Field, FormError, Loading, PageHead, Panel, fieldProps, useFieldId, useToast } from '../components/ui';
import { ago, bytes, deviceName, stamp } from '../format';
import { useReauth } from '../reauth';
import { addPasskey, passkeysHere } from '../passkeys';
import { canPromptInstall, isIos, isStandalone, onInstallChange, promptInstall } from '../install';
import { downloadText } from './SignIn';
import { NotifySettingsPage } from './NotifySettings';
import { CalendarSettings } from './CalendarSettings';
import { AiSettings } from '../components/Ai';
import { FieldSettings, ProjectHealthSettings } from './FieldSettings';
import { StatusSettings } from '../components/Status';

const SECTIONS: { to: string; title: string; sub: string; icon: ReactNode }[] = [
  { to: 'profile', title: 'Profile & time', sub: 'Name, time zones, when your day starts', icon: <Clock3 aria-hidden /> },
  { to: 'navigation', title: 'Navigation', sub: 'Your sections, their order, the phone tabs', icon: <PanelsTopLeft aria-hidden /> },
  { to: 'calendar', title: 'Calendar', sub: 'Google Calendar, your hours, protected time, reminders', icon: <CalendarDays aria-hidden /> },
  { to: 'ai', title: 'AI', sub: 'Optional: reading pasted text and free-form questions, what’s sent, your limits', icon: <Sparkles aria-hidden /> },
  { to: 'notifications', title: 'Notifications', sub: 'Push, Discord, quiet hours, reminders, agenda and review', icon: <BellRing aria-hidden /> },
  { to: 'fields', title: 'Fields', sub: 'Your own details on tasks: an amount, a room, paid or not', icon: <SlidersHorizontal aria-hidden /> },
  { to: 'projects', title: 'Projects', sub: 'When a project needs attention', icon: <FolderKanban aria-hidden /> },
  { to: 'security', title: 'Security', sub: 'Password, two-step sign-in, passkeys, recovery codes', icon: <ShieldCheck aria-hidden /> },
  { to: 'devices', title: 'Devices', sub: 'Where you’re signed in, and for how long', icon: <LaptopMinimal aria-hidden /> },
  { to: 'this-device', title: 'This device', sub: 'Its copy of your tasks, storage, changes waiting', icon: <HardDrive aria-hidden /> },
  { to: 'tokens', title: 'API tokens', sub: 'For Shortcuts and other tools', icon: <KeyRound aria-hidden /> },
  { to: 'export', title: 'Export your data', sub: 'Everything, in files you can open anywhere', icon: <FileArchive aria-hidden /> },
  { to: 'backups', title: 'Backups', sub: 'Encrypted copies, off-site status, restore', icon: <DatabaseBackup aria-hidden /> },
  { to: 'status', title: 'Status', sub: 'Backups, background jobs and connections: what needs you', icon: <Activity aria-hidden /> },
];

const ACTION_TEXT: Record<NonNullable<CleanupRunInfo['decisions']>[number]['action'], string> = { deleted: 'Deleted', would_delete: 'Would delete', kept: 'Kept', failed: 'Couldn’t delete' };

/** How long off-site copies are kept, the last cleanup, and a dry run of the next one (plan.md R33). */
function OffsiteRetention({ offsite, zone }: { offsite: BackupStatus['offsite']; zone: string }) {
  const [preview, setPreview] = useState<CleanupRunInfo | null>(null);
  const run = useSave(() => api<CleanupRunInfo>('/api/backups/offsite-cleanup/preview', { body: {} }), { onSuccess: setPreview });
  const last = offsite.lastCleanup;
  const summary = (r: CleanupRunInfo) => r.outcome === 'kept_all' || r.outcome === 'skipped' ? r.reason ?? 'Everything was kept.'
    : `${r.mode === 'dry-run' ? 'Would remove' : 'Removed'} ${r.counts.snapshotsDeleted ?? 0} old snapshot${r.counts.snapshotsDeleted === 1 ? '' : 's'} and ${r.counts.filesDeleted ?? 0} file${r.counts.filesDeleted === 1 ? '' : 's'}; ${r.counts.filesNeeded ?? 0} file${r.counts.filesNeeded === 1 ? ' is' : 's are'} still needed${r.counts.filesKept ? `, ${r.counts.filesKept} waiting out the safety period` : ''}${r.counts.filesFailed ? `, ${r.counts.filesFailed} to try again` : ''}.`;
  return (
    <div className="stack s3">
      <p className="muted small">
        Kept off-site for {offsite.retentionDays} days. A file only an older copy needed is deleted {offsite.safetyDays} days after that, and never while anything
        here, in the trash or in a kept backup names it.{offsite.cleanup === 'dry-run' ? ' Cleanup is set to a dry run: it records what it would delete and deletes nothing.' : offsite.cleanup === 'off' ? ' Cleanup is off: nothing is deleted.' : ''}
      </p>
      {last && <p className="small">Last cleanup {ago(last.at)} ({stamp(last.at, zone)}){last.mode === 'dry-run' ? ', a dry run' : ''}: {summary(last)}</p>}
      <div><Button variant="sm" busy={run.isPending} onClick={() => run.mutate(undefined)}>Preview the next cleanup</Button></div>
      {preview && (
        <div className="stack s2" aria-live="polite">
          <p className="small">{summary(preview)}</p>
          {(preview.decisions ?? []).length > 0 && (
            <ul className="plain-list">
              {(preview.decisions ?? []).slice(0, 20).map((d) => <li key={d.key}><span className="small"><b>{ACTION_TEXT[d.action]}</b> {d.kind === 'snapshot' ? 'snapshot' : 'file'}: {d.reason}</span></li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function SettingsPage() {
  return (
    <Routes>
      <Route index element={<SettingsMenu />} />
      <Route path="profile" element={<Section title="Profile & time"><ProfileSettings /></Section>} />
      <Route path="navigation" element={<Section title="Navigation"><NavigationSettings /></Section>} />
      <Route path="calendar" element={<Section title="Calendar"><CalendarSettings /></Section>} />
      <Route path="ai" element={<Section title="AI"><AiSettings /></Section>} />
      <Route path="notifications" element={<Section title="Notifications"><NotifySettingsPage /></Section>} />
      <Route path="fields" element={<Section title="Fields"><FieldSettings /></Section>} />
      <Route path="projects" element={<Section title="Projects"><ProjectHealthSettings /></Section>} />
      <Route path="security" element={<Section title="Security"><SecuritySettings /></Section>} />
      <Route path="devices" element={<Section title="Devices"><TrustedDays /><DeviceSettings /></Section>} />
      <Route path="this-device" element={<Section title="This device"><ThisDevice /></Section>} />
      <Route path="tokens" element={<Section title="API tokens"><TokenSettings /></Section>} />
      <Route path="export" element={<Section title="Export your data"><ExportSettings /></Section>} />
      <Route path="backups" element={<Section title="Backups"><BackupSettings /></Section>} />
      <Route path="status" element={<Section title="Status"><StatusSettings /></Section>} />
      <Route path="*" element={<Navigate to="/settings" replace />} />
    </Routes>
  );
}

function SettingsMenu() {
  return (
    <>
      <PageHead title="Settings" />
      <nav className="set-menu" aria-label="Settings">
        {SECTIONS.map((s) => (
          <Link key={s.to} to={s.to}><span className="ic">{s.icon}</span><span><b>{s.title}</b><span>{s.sub}</span></span></Link>
        ))}
      </nav>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <PageHead title={title} crumbs={<Link to="/settings">Settings</Link>} />
      <div className="stack s4" style={{ maxWidth: 760 }}>{children}</div>
    </>
  );
}

// ── navigation ────────────────────────────────────────────────────────────

function NavigationSettings() {
  const data = useData();
  const act = useActions();
  const saved = data.nav ?? DEFAULT_NAV;
  const order = [...saved.order.filter((k) => k in NAV_META), ...NAV_ITEMS.filter((k) => !saved.order.includes(k))];
  const set = (patch: Partial<NavPrefs>) => act.setNav({ order, hidden: saved.hidden, tabs: saved.tabs, ...patch });
  const move = (i: number, dir: -1 | 1) => {
    const next = [...order];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    set({ order: next });
  };
  const toggleTab = (k: string) => {
    const tabs = saved.tabs.includes(k) ? saved.tabs.filter((t) => t !== k) : [...saved.tabs, k];
    if (tabs.length > 4 || tabs.length < 1) return;
    set({ tabs: order.filter((x) => tabs.includes(x)) });
  };
  return (
    <>
      <Panel title="Sections" sub="The order they appear in the sidebar, and which to show. Hidden ones are still in search (⌘K).">
        <ul className="nav-arrange">
          {order.map((k, i) => {
            const m = NAV_META[k]!;
            const hidden = saved.hidden.includes(k);
            const tab = saved.tabs.includes(k);
            return (
              <li key={k} className={hidden ? 'hidden' : ''}>
                <span className="na-ic">{m.icon}</span>
                <b>{m.label}</b>
                <button className={`na-tab ${tab ? 'on' : ''}`} aria-pressed={tab} onClick={() => toggleTab(k)} disabled={!tab && saved.tabs.length >= 4} title={tab ? 'In the phone tab bar' : 'Add to the phone tab bar'}>
                  <Smartphone aria-hidden /><span className="hide-phone">{tab ? 'Phone tab' : 'Add tab'}</span>
                </button>
                <button className="icon-btn sm" aria-label={hidden ? `Show ${m.label}` : `Hide ${m.label}`} onClick={() => set({ hidden: hidden ? saved.hidden.filter((x) => x !== k) : [...saved.hidden, k] })}>
                  {hidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                </button>
                <button className="icon-btn sm" aria-label={`Move ${m.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden /></button>
                <button className="icon-btn sm" aria-label={`Move ${m.label} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden /></button>
              </li>
            );
          })}
        </ul>
        <p className="dim small">The phone tab bar holds up to four sections ({saved.tabs.length} chosen); everything else is under More.</p>
        <div className="form-actions"><Button variant="ghost" onClick={() => act.setNav(DEFAULT_NAV)}>Back to the original</Button></div>
      </Panel>
    </>
  );
}

// ── profile & time (undoable) ─────────────────────────────────────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function ProfileSettings() {
  const { me } = useBoot();
  const toast = useToast();
  const zones = useMemo(() => (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'), []);
  const [form, setForm] = useState({ displayName: me.displayName, currentTz: me.currentTz, homeTz: me.homeTz, dayRollover: me.dayRollover, weekStart: me.weekStart });
  const ids = { name: useFieldId('name'), cur: useFieldId('cur'), home: useFieldId('home'), roll: useFieldId('roll'), week: useFieldId('week') };
  const undo = useSave((batchId: string) => api<UndoResult>(`/api/undo/${batchId}`, { body: {} }), {
    onSuccess: (r) => toast({ kind: r.skipped.length ? 'error' : 'ok', message: r.skipped.length ? `Undone, except ${r.skipped.map((s) => s.field).join(', ')}: ${r.skipped[0]!.reason}` : 'Undone.' }),
  });
  const save = useSave((body: typeof form) => api<{ me: Me; batchId: string | null }>('/api/me/profile', { method: 'PATCH', body }), {
    onSuccess: (r) => {
      if (!r.batchId) return toast({ kind: 'ok', message: 'Nothing changed.' });
      const batch = r.batchId;
      toast({ kind: 'ok', message: 'Saved.', action: { label: 'Undo', run: () => undo.mutate(batch) } });
    },
  });
  const err = save.error?.fields ?? {};
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const zoneSelect = (id: string, value: string, onChange: (v: string) => void, error?: string) => (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} {...fieldProps(id, error)}>
      {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
    </select>
  );
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <Panel>
      <form className="stack s4" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
        <Field label="Your name" optional htmlFor={ids.name} error={err.displayName}>
          <input className="input" value={form.displayName} maxLength={80} onChange={(e) => set('displayName', e.target.value)} {...fieldProps(ids.name, err.displayName)} />
        </Field>
        <div className="grid g-2">
          <Field label="Current time zone" htmlFor={ids.cur} error={err.currentTz} help="Where you are now. Routines that follow you use it.">
            {zoneSelect(ids.cur, form.currentTz, (v) => set('currentTz', v), err.currentTz)}
          </Field>
          <Field label="Home time zone" htmlFor={ids.home} error={err.homeTz} help="Where you usually are.">
            {zoneSelect(ids.home, form.homeTz, (v) => set('homeTz', v), err.homeTz)}
          </Field>
        </div>
        {browserZone !== form.currentTz && zones.includes(browserZone) && (
          <div className="note warn">This device says you’re in {browserZone.replace(/_/g, ' ')}. <button type="button" className="link" onClick={() => set('currentTz', browserZone)}>Use it</button></div>
        )}
        <div className="grid g-2">
          <Field label="Your day starts at" htmlFor={ids.roll} error={err.dayRollover} help="Until then, Today still shows the day you were finishing. Midnight to 6 AM.">
            <input className="input" type="time" value={form.dayRollover} onChange={(e) => set('dayRollover', e.target.value)} {...fieldProps(ids.roll, err.dayRollover)} />
          </Field>
          <Field label="Weeks start on" htmlFor={ids.week} error={err.weekStart}>
            <select className="select" value={form.weekStart} onChange={(e) => set('weekStart', Number(e.target.value))} {...fieldProps(ids.week, err.weekStart)}>
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </Field>
        </div>
        {save.error && !Object.keys(err).length && <FormError error={save.error} />}
        <div className="form-actions"><Button type="submit" variant="primary" busy={save.isPending}>Save</Button></div>
      </form>
    </Panel>
  );
}

// ── security ──────────────────────────────────────────────────────────────

function SecuritySettings() {
  const { me } = useBoot();
  const toast = useToast();
  const reauth = useReauth();
  const [pw, setPw] = useState({ current: '', next: '', code: '' });
  const [codes, setCodes] = useState<string[] | null>(null);
  const ids = { cur: useFieldId('cur'), next: useFieldId('next'), code: useFieldId('code') };
  const change = useSave((b: typeof pw) => api<{ signedOut: number }>('/api/me/password', { body: b }), {
    onSuccess: (r) => {
      setPw({ current: '', next: '', code: '' });
      toast({ kind: 'ok', message: r.signedOut ? `Password changed. ${r.signedOut} other device${r.signedOut === 1 ? ' was' : 's were'} signed out.` : 'Password changed.' });
    },
  });
  const newCodes = useSave(() => reauth(() => api<{ recoveryCodes: string[] }>('/api/me/recovery-codes', { body: {} })), { onSuccess: (r) => setCodes(r.recoveryCodes) });
  const err = change.error?.fields ?? {};

  return (
    <>
      <Panel title="Two-step sign-in" sub="Signing in needs your password and a code from your authenticator app, or a passkey on its own.">
        <div className="kv">
          <span><span className="chip mint"><ShieldCheck aria-hidden />On</span> <span className="muted">{me.recoveryCodesLeft} recovery code{me.recoveryCodesLeft === 1 ? '' : 's'} left</span></span>
          <Button onClick={() => newCodes.mutate(undefined)} busy={newCodes.isPending}>New recovery codes</Button>
        </div>
        {me.recoveryCodesLeft <= 3 && <div className="note warn" style={{ marginTop: 12 }}>You’re running low on recovery codes. Make new ones and save them.</div>}
        {newCodes.error && newCodes.error.code !== 'cancelled' && <div style={{ marginTop: 12 }}><FormError error={newCodes.error} /></div>}
        <MoveAuthenticator />
      </Panel>
      <PasskeysPanel />
      <Panel title="Password">
        <form className="stack s4" onSubmit={(e: FormEvent) => { e.preventDefault(); change.mutate(pw); }}>
          <Field label="Current password" htmlFor={ids.cur} error={err.current}>
            <input className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} {...fieldProps(ids.cur, err.current)} />
          </Field>
          <Field label="New password" htmlFor={ids.next} error={err.next} help="At least 12 characters. A few unrelated words work well.">
            <input className="input" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} {...fieldProps(ids.next, err.next)} />
          </Field>
          <Field label="Code from your app" htmlFor={ids.code} error={err.code}>
            <input className="input" inputMode="numeric" autoComplete="one-time-code" value={pw.code} onChange={(e) => setPw({ ...pw, code: e.target.value })} {...fieldProps(ids.code, err.code)} />
          </Field>
          {change.error && !Object.keys(err).length && <FormError error={change.error} />}
          <div className="form-actions"><Button type="submit" variant="primary" busy={change.isPending}>Change password</Button><span className="muted">Other devices will be signed out.</span></div>
          <p className="muted small">Changing your password doesn’t remove passkeys. If you think someone got in, use Devices → Sign out everywhere and turn off access.</p>
        </form>
      </Panel>
      <Dialog open={!!codes} onClose={() => setCodes(null)} title="Your new recovery codes" sub="The old ones no longer work. Save these now: they won’t be shown again."
        footer={<>
          <Button variant="ghost" icon={<Download aria-hidden />} onClick={() => downloadText('ash-tasks-recovery-codes.txt', `Ash Tasks recovery codes\n\n${codes?.join('\n')}\n`)}>Download</Button>
          <Button variant="primary" onClick={() => setCodes(null)}>I’ve saved them</Button>
        </>}>
        <ul className="codes">{codes?.map((c) => <li key={c}>{c}</li>)}</ul>
      </Dialog>
    </>
  );
}

/** A new phone, or an app that stopped working: codes come from a new authenticator app once one of its codes matches. */
function MoveAuthenticator() {
  const toast = useToast();
  const reauth = useReauth();
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [code, setCode] = useState('');
  const id = useFieldId('new-app-code');
  const start = useSave(() => reauth(() => api<{ secret: string; qrSvg: string }>('/api/me/authenticator/start', { body: {} })), { onSuccess: (r) => { setCode(''); setSetup(r); } });
  const confirm = useSave((c: string) => api('/api/me/authenticator/confirm', { body: { code: c } }), {
    onSuccess: () => { setSetup(null); toast({ kind: 'ok', message: 'Your new authenticator app is set up. Codes from the old one no longer work.' }); },
  });
  return (
    <div className="stack s2" style={{ marginTop: 12 }}>
      <div><Button variant="sm" onClick={() => start.mutate(undefined)} busy={start.isPending}>Move to a new authenticator app</Button></div>
      <p className="muted small">For a new phone, or if your app’s codes stopped working. Your recovery codes and passkeys stay as they are.</p>
      {start.error && start.error.code !== 'cancelled' && <FormError error={start.error} />}
      <Dialog open={!!setup} onClose={() => setSetup(null)} title="Move to a new authenticator app" sub="Scan this with the new app, then enter the code it shows. Until then, your old app keeps working."
        footer={<>
          <Button variant="ghost" onClick={() => setSetup(null)}>Cancel</Button>
          <Button variant="primary" busy={confirm.isPending} disabled={code.length !== 6} onClick={() => confirm.mutate(code)}>Use the new app</Button>
        </>}>
        {setup && (
          <div className="stack s3">
            <div className="qr" role="img" aria-label="QR code to add Ash Tasks to your new authenticator app" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
            <details>
              <summary className="link" style={{ display: 'inline' }}>Can’t scan? Enter the key instead</summary>
              <div className="secret-box" style={{ marginTop: 10 }} aria-label="Setup key">{setup.secret}</div>
            </details>
            <Field label="Code from the new app" htmlFor={id} error={confirm.error?.fields.code}>
              <input className="input code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} {...fieldProps(id, confirm.error?.fields.code)} />
            </Field>
            {confirm.error && !confirm.error.fields.code && <FormError error={confirm.error} />}
          </div>
        )}
      </Dialog>
    </div>
  );
}

/** Passkeys (R14): sign in with your face, fingerprint or device PIN, or use one instead of a code. */
function PasskeysPanel() {
  const { me } = useBoot();
  const toast = useToast();
  const reauth = useReauth();
  const q = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: PasskeyInfo[] }>('/api/passkeys') });
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [removing, setRemoving] = useState<PasskeyInfo | null>(null);
  const nameId = useFieldId('pkname'), codeId = useFieldId('pkcode'), renameId = useFieldId('pkrename');
  // a code typed for it: a passkey outlasts any session, so a stolen one can't add its own
  const add = useSave(() => addPasskey(code.trim(), name.trim() || undefined), {
    onSuccess: () => { setName(''); setCode(''); toast({ kind: 'ok', message: 'Passkey added. You can sign in with it now.' }); },
  });
  const rename = useSave((x: { id: number; name: string }) => api<{ passkeys: PasskeyInfo[] }>(`/api/passkeys/${x.id}`, { method: 'PATCH', body: { name: x.name } }), { onSuccess: () => setRenaming(null) });
  const remove = useSave((id: number) => reauth(() => api<{ passkeys: PasskeyInfo[] }>(`/api/passkeys/${id}`, { method: 'DELETE' })), {
    onSuccess: () => { setRemoving(null); toast({ kind: 'ok', message: 'Passkey removed. It can’t sign in any more.' }); },
  });
  const here = passkeysHere();
  return (
    <Panel title="Passkeys" sub="Sign in with your face, fingerprint or device PIN instead of a password and code. Your password, authenticator app and recovery codes keep working.">
      <div className="stack s4">
        {q.isPending ? <Loading height={60} /> : q.error ? <ErrorState error={q.error} /> : q.data.passkeys.length ? (
          <ul className="rows">
            {q.data.passkeys.map((p) => (
              <li key={p.id} className="item">
                <div className="stack s2">
                  <span className="title">{p.name}</span>
                  <span className="meta">
                    <span>{p.synced ? 'Synced across your devices' : 'On one device'}</span>
                    <span>Added {stamp(p.createdAt, me.currentTz)}</span>
                    <span>{p.lastUsedAt ? `Last used ${ago(p.lastUsedAt)}` : 'Not used yet'}</span>
                  </span>
                </div>
                <div className="side">
                  <Button variant="sm ghost" onClick={() => setRenaming({ id: p.id, name: p.name })}>Rename</Button>
                  <Button variant="sm danger" icon={<Trash2 aria-hidden />} onClick={() => setRemoving(p)} aria-label={`Remove ${p.name}`}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="muted small">No passkeys yet.</p>}
        {here ? (
          <form className="row-flex wrap" onSubmit={(e) => { e.preventDefault(); add.mutate(undefined); }}>
            <Field label="Name (optional)" htmlFor={nameId} help="Like “MacBook” or “iPhone”. It helps you tell them apart.">
              <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} {...fieldProps(nameId)} />
            </Field>
            <Field label="Code from your app" htmlFor={codeId} error={add.error?.fields.code} help="Or a recovery code.">
              <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} {...fieldProps(codeId, add.error?.fields.code)} />
            </Field>
            <Button type="submit" variant="primary" busy={add.isPending} disabled={!code.trim()}>Add a passkey on this device</Button>
          </form>
        ) : <p className="muted small">This browser can’t make passkeys.</p>}
        {add.error && add.error.code !== 'cancelled' && !add.error.fields.code && <FormError error={add.error} />}
      </div>
      <Dialog open={!!renaming} onClose={() => setRenaming(null)} title="Rename passkey"
        footer={<><Button variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button><Button variant="primary" busy={rename.isPending} onClick={() => renaming && rename.mutate(renaming)}>Save</Button></>}>
        <Field label="Name" htmlFor={renameId} error={rename.error?.fields.name}>
          <input className="input" value={renaming?.name ?? ''} maxLength={80} onChange={(e) => renaming && setRenaming({ ...renaming, name: e.target.value })} {...fieldProps(renameId, rename.error?.fields.name)} />
        </Field>
      </Dialog>
      <Dialog open={!!removing} onClose={() => setRemoving(null)} title={`Remove “${removing?.name ?? ''}”?`} sub="It won’t be able to sign in any more. You can add it again later."
        footer={<><Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger" busy={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>Remove</Button></>}>
        {remove.error && remove.error.code !== 'cancelled' && <FormError error={remove.error} />}
      </Dialog>
    </Panel>
  );
}

// ── devices ───────────────────────────────────────────────────────────────

function DeviceSettings() {
  const { me } = useBoot();
  const toast = useToast();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => api<{ sessions: SessionInfo[] }>('/api/sessions') });
  const revoke = useSave((id: string) => api(`/api/sessions/${id}`, { method: 'DELETE' }), { onSuccess: () => toast({ kind: 'ok', message: 'That device was signed out.' }) });
  const others = useSave(() => api<{ signedOut: number }>('/api/sessions/revoke-others', { body: {} }), {
    onSuccess: (r) => toast({ kind: 'ok', message: r.signedOut ? `Signed out ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}.` : 'No other devices were signed in.' }),
  });
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const list = q.data.sessions;
  return (
    <>
      <Panel title="Signed in" tools={list.length > 1 ? <Button variant="sm danger" icon={<LogOut aria-hidden />} busy={others.isPending} onClick={() => others.mutate(undefined)}>Sign out everywhere else</Button> : undefined}>
        <ul className="rows">
          {list.map((s) => (
            <li key={s.id} className={`item ${s.current ? 'edge-mint' : s.partial ? 'edge-red' : ''}`}>
              <div className="stack s2">
                <span className="title">{deviceName(s.userAgent)}{s.current && <span className="chip mint" style={{ marginLeft: 8 }}>This device</span>}
                  {s.partial && <span className="chip red" style={{ marginLeft: 8 }}>Password entered, no code yet</span>}</span>
                <span className="meta">
                  <span>Active {ago(s.lastSeenAt)}</span>
                  <span>{s.partial ? 'Ends by itself in 10 minutes' : s.trusted ? 'Kept signed in' : 'Signs out after 12 hours idle'}</span>
                  <span>Signed in {stamp(s.createdAt, me.currentTz)}</span>{s.ip && <span>{s.ip}</span>}
                </span>
                {s.partial && !s.current && <span className="small">If this wasn’t you, someone has your password: change it in Security.</span>}
              </div>
              <div className="side">{!s.current && <Button variant="sm" busy={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>Sign out</Button>}</div>
            </li>
          ))}
        </ul>
      </Panel>
      <Lockdown />
    </>
  );
}

/** A lost device, or someone may have your password: every other way in, turned off at once. */
function Lockdown() {
  const toast = useToast();
  const reauth = useReauth();
  const [open, setOpen] = useState(false);
  const run = useSave(() => reauth(() => api<{ sessions: number; tokens: number; feed: boolean; discord: boolean; passkeys: number }>('/api/me/lockdown', { body: {} })), {
    onSuccess: (r) => {
      setOpen(false);
      toast({ kind: 'ok', message: `Done: ${r.sessions} other device${r.sessions === 1 ? '' : 's'} signed out, ${r.tokens} token${r.tokens === 1 ? '' : 's'} revoked${r.feed ? ', the calendar feed off' : ''}${r.discord ? ', Discord removed' : ''}${r.passkeys ? `, ${r.passkeys} passkey${r.passkeys === 1 ? '' : 's'} removed` : ''}.` });
    },
  });
  return (
    <Panel title="Lost a device?" sub="Turn off every other way into your account at once. This device stays signed in.">
      <div><Button variant="danger" icon={<ShieldCheck aria-hidden />} onClick={() => setOpen(true)}>Sign out everywhere and turn off access</Button></div>
      <Dialog open={open} title="Turn off every other way in?" onClose={() => setOpen(false)}
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" busy={run.isPending} onClick={() => run.mutate(undefined)}>Turn it all off</Button></>}>
        <ul className="plain-list small">
          <li>Every other device is signed out, and push stops on them.</li>
          <li>Every API token stops working (your iPhone Shortcut needs a new one).</li>
          <li>The private calendar address stops working.</li>
          <li>The Discord webhook is removed (add it again if it’s yours).</li>
          <li>Every passkey is removed (add them again on the devices you still have).</li>
          <li>Other devices are forgotten: signing in on them asks for everything again.</li>
        </ul>
        <p className="small muted">If someone may know your password, change it next, in Security.</p>
        <FormError error={run.error} />
      </Dialog>
    </Panel>
  );
}

// How long a trusted device stays signed in: 90 days (default) or a year.
function TrustedDays() {
  const { me } = useBoot();
  const reauth = useReauth();
  const toast = useToast();
  const set = useSave((days: number) => reauth(() => api<{ me: Me }>('/api/me/trusted-days', { method: 'PUT', body: { days } })), {
    onSuccess: (_r, days) => toast({ kind: 'ok', message: days === 365 ? 'Trusted devices now stay signed in for a year after their last use.' : 'Trusted devices now stay signed in for 90 days after their last use.' }),
  });
  return (
    <Panel title="Keep trusted devices signed in" sub="A device where you chose “Keep me signed in” stays signed in this long after you last used it. Any other sign-in ends after 12 hours idle.">
      <div className="seg" role="radiogroup" aria-label="How long">
        {[90, 365].map((d) => (
          <button key={d} role="radio" aria-checked={me.trustedDays === d} className={me.trustedDays === d ? 'on' : ''} disabled={set.isPending}
            onClick={() => { if (d !== me.trustedDays) set.mutate(d); }}>{d === 90 ? '90 days (recommended)' : '1 year'}</button>
        ))}
      </div>
      <p className="dim small" style={{ marginTop: 10 }}>Choosing a year asks for a code first. Going back to 90 days applies to every trusted device at once.</p>
      <FormError error={set.error} />
    </Panel>
  );
}

// What this device keeps, and anything at risk on it.
function ThisDevice() {
  const store = useStore();
  const s = useSyncState();
  const { me } = useBoot();
  const est = useQuery({
    queryKey: ['storage-estimate'],
    queryFn: async () => ({
      usage: (await navigator.storage?.estimate?.())?.usage ?? null,
      quota: (await navigator.storage?.estimate?.())?.quota ?? null,
      persisted: (await navigator.storage?.persisted?.()) ?? null,
    }),
    staleTime: 10_000,
  });
  return (
    <>
      <Panel title="Saving" sub="Every change is kept on this device the moment you make it, then sent to the server. Nothing counts as saved until the server confirms it.">
        <div className="kv">
          <span>Changes waiting to be saved</span><b className="tnum">{s.pending}{s.oldestPending ? ` · oldest ${ago(s.oldestPending)}` : ''}</b>
          <span>Last time in step with the server</span><b>{s.lastSyncAt ? stamp(s.lastSyncAt, me.currentTz) : 'Not yet'}</b>
          <span>Status</span><b>{s.held ? 'Waiting for you (see the note at the top)' : s.offline ? 'Can’t reach the server; will keep trying' : s.pending ? 'Saving' : 'All saved'}</b>
        </div>
        {s.unsaved > 0 && <p className="note bad" style={{ marginTop: 12 }}>{s.unsaved} change{s.unsaved === 1 ? ' is' : 's are'} only in this tab, because this device’s storage is full. Keep the tab open until it says All saved, or free up space.</p>}
        <div className="form-actions" style={{ marginTop: 12 }}>
          <Button icon={<RefreshCw aria-hidden />} onClick={() => store.retryNow()} disabled={s.syncing}>Check now</Button>
        </div>
      </Panel>
      {s.refused.length > 0 && (
        <Panel title="Changes the server didn’t accept" tools={<Button variant="sm ghost" onClick={() => store.dismissRefused()}>Clear</Button>}
          sub="These couldn’t be saved, usually because the task was deleted or changed elsewhere first. Nothing else was affected.">
          <ul className="rows">
            {s.refused.map((r, i) => <li key={i} className="item"><span className="title" style={{ whiteSpace: 'normal' }}>{r.message}</span><span className="meta">{ago(r.at)}</span></li>)}
          </ul>
        </Panel>
      )}
      <Panel title="Storage" sub="This device keeps a copy of your open tasks so the app opens instantly and works offline. Your tasks themselves live on the server.">
        <div className="kv">
          <span>Used here</span><b>{est.data?.usage != null ? bytes(est.data.usage) : 'Unknown'}{est.data?.quota ? ` of ${bytes(est.data.quota)} available` : ''}</b>
          <span>Protected from automatic clearing</span><b>{est.data?.persisted == null ? 'Unknown' : est.data.persisted ? 'Yes' : 'No (the browser may clear it if space runs low; the server keeps everything)'}</b>
          <span>This device’s copy</span><b>{s.memoryOnly ? 'Not kept (private window?)' : s.copyStale ? 'Couldn’t be updated: storage is full. It will open with older data offline.' : 'Up to date'}</b>
        </div>
      </Panel>
      <InstallPanel />
      <Panel title="Signing out" sub="Signing out removes this device’s copy of your tasks. If your session ends by itself (or is signed out from another device), the copy is removed too, and any changes not yet saved are kept until you sign back in.">
        <p className="dim small">If a different account signs in on this device, everything kept for the previous account is removed.</p>
      </Panel>
    </>
  );
}

/** Installing the app here: the browser's prompt where there is one, the steps on an iPhone, or that it's done. */
function InstallPanel() {
  const [, redraw] = useState(0);
  useEffect(() => onInstallChange(() => redraw((n) => n + 1)), []);
  const toast = useToast();
  const install = async () => { if (await promptInstall()) toast({ kind: 'ok', message: 'Installed. Open Ash Tasks from your home screen or dock.' }); };
  return (
    <Panel title="The app" sub="Installed, Ash Tasks opens in its own window, works offline from its own icon, and (on an iPhone) can send you push notifications.">
      {isStandalone() ? <p className="muted">You’re using the installed app.</p>
        : canPromptInstall() ? <Button variant="primary" icon={<Download aria-hidden />} onClick={() => void install()}>Install Ash Tasks</Button>
          : isIos() ? <p className="muted">In Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Open Ash Tasks from there to turn on notifications.</p>
            : <p className="muted">Your browser can install it from its menu: look for <b>Install Ash Tasks</b> or <b>Add to Home screen</b>.</p>}
    </Panel>
  );
}

// ── API tokens ────────────────────────────────────────────────────────────

const SCOPE_TEXT: Record<TokenScope, string> = { capture: 'Add tasks', read: 'Read', write: 'Change things', backup: 'Download backups' };

function TokenSettings() {
  const { me } = useBoot();
  const toast = useToast();
  const reauth = useReauth();
  const q = useQuery({ queryKey: ['tokens'], queryFn: () => api<{ tokens: ApiTokenInfo[] }>('/api/tokens') });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(['capture']);
  const [expires, setExpires] = useState<number | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const nameId = useFieldId('tname');
  const expId = useFieldId('texp');
  const create = useSave((b: { name: string; scopes: TokenScope[]; expiresInDays: number | null }) => reauth(() => api<{ token: string }>('/api/tokens', { body: b })), {
    onSuccess: (r) => { setMade(r.token); setName(''); },
  });
  const revoke = useSave((id: number) => api(`/api/tokens/${id}`, { method: 'DELETE' }), { onSuccess: () => toast({ kind: 'ok', message: 'Token revoked. Anything using it stops working now.' }) });
  const err = create.error?.fields ?? {};

  return (
    <>
      <Panel title="New token" sub="For an iPhone Shortcut or another tool that can’t sign in. It’s shown once; keep it like a password.">
        <form className="stack s4" onSubmit={(e) => { e.preventDefault(); create.mutate({ name, scopes, expiresInDays: expires }); }}>
          <Field label="Name" htmlFor={nameId} error={err.name} help="Where it’s used, like “iPhone Shortcut”.">
            <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} {...fieldProps(nameId, err.name)} />
          </Field>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="lbl" style={{ fontSize: 13, fontWeight: 650, marginBottom: 4 }}>It may</legend>
            {TOKEN_SCOPES.map((s) => (
              <label key={s} className="check"><input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />{SCOPE_TEXT[s]}</label>
            ))}
            {err.scopes && <span className="err">{err.scopes}</span>}
          </fieldset>
          <Field label="Works for" htmlFor={expId} help="After that it stops by itself. You can revoke it any time.">
            <select className="select" id={expId} value={expires ?? ''} onChange={(e) => setExpires(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Until you revoke it</option>
              <option value="90">90 days</option>
              <option value="365">A year</option>
            </select>
          </Field>
          {create.error && create.error.code !== 'cancelled' && !Object.keys(err).length && <FormError error={create.error} />}
          <div className="form-actions"><Button type="submit" variant="primary" busy={create.isPending}>Create token</Button></div>
        </form>
      </Panel>
      <Panel title="Your tokens">
        {q.isPending ? <Loading height={80} /> : q.error ? <ErrorState error={q.error} /> : q.data.tokens.length ? (
          <ul className="rows">
            {q.data.tokens.map((t) => (
              <li key={t.id} className="item">
                <div className="stack s2">
                  <span className="title">{t.name}</span>
                  <span className="meta"><code>{t.prefix}…</code><span>{t.scopes.map((s) => SCOPE_TEXT[s]).join(' · ')}</span><span>{t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : 'Never used'}</span><span>Made {stamp(t.createdAt, me.currentTz)}</span>
                    {t.expiresAt && <span>{Date.parse(t.expiresAt) < Date.now() ? 'Expired' : 'Stops'} {stamp(t.expiresAt, me.currentTz)}</span>}</span>
                </div>
                <div className="side"><Button variant="sm danger" icon={<Trash2 aria-hidden />} onClick={() => revoke.mutate(t.id)}>Revoke</Button></div>
              </li>
            ))}
          </ul>
        ) : <Empty title="No tokens yet">Create one when you set up a Shortcut or another tool.</Empty>}
      </Panel>
      <Dialog open={!!made} onClose={() => setMade(null)} title="Your new token" sub="Copy it now. For your security it won’t be shown again."
        footer={<><Button variant="ghost" icon={<Copy aria-hidden />} onClick={() => void navigator.clipboard?.writeText(made ?? '')}>Copy</Button><Button variant="primary" onClick={() => setMade(null)}>Done</Button></>}>
        <div className="secret-box">{made}</div>
      </Dialog>
    </>
  );
}

// ── backups ───────────────────────────────────────────────────────────────

const REASON: Record<string, string> = {
  scheduled: 'Automatic', startup: 'At start-up', manual: 'You made it', before_restore: 'Before a restore', before_import: 'Before an import', uploaded: 'Uploaded',
};

// ── export ────────────────────────────────────────────────────────────────

/** Everything as one .zip (R30, server/export): checked for a recent code first, then saved by the browser straight to a file. */
function ExportSettings() {
  const toast = useToast();
  const reauth = useReauth();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await reauth(() => api('/api/export/check', { body: {} }));
      // a plain download, so even a large export never has to fit in this page's memory
      Object.assign(document.createElement('a'), { href: '/api/export', download: '' }).click();
      toast({ kind: 'ok', message: 'Your export is downloading. It can take a minute with many files.' });
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'cancelled')) toast({ kind: 'error', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Panel title="Export everything" sub="All your tasks, routines, projects, people, notes, time, calendar and files, in one .zip that opens without Ash Tasks.">
        <div className="stack s3">
          <ul className="plain-list small">
            <li><b>Readable notes</b> (Markdown): open tasks by project, finished tasks by year, projects, people, routines and notes.</li>
            <li><b>Spreadsheets</b> (CSV): tasks, routines and each time they were due, commitments, recorded time, your calendar, custom fields and your history.</li>
            <li><b>The complete record</b> (JSON), a <b>calendar file</b> for any calendar app, and your <b>attachments</b> in a folder per task or project.</li>
          </ul>
          <p className="muted small">Passwords, codes, passkeys, tokens and other credentials are never included. The file isn’t encrypted, so keep it somewhere private.</p>
          <div><Button variant="primary" icon={<Download aria-hidden />} busy={busy} onClick={() => void start()}>Export everything</Button></div>
        </div>
      </Panel>
      <Panel title="Check it’s complete" sub="Every file is listed with its checksum.">
        <p className="small">Unzip it, open a terminal in the folder and run <code>sha256sum -c SHA256SUMS</code> (on a Mac, <code>shasum -a 256 -c SHA256SUMS</code>). Every line should end in OK. The README inside explains every folder.</p>
      </Panel>
      <Panel title="Export or backup?">
        <p className="small">An export is for you: open files you can read, search or take elsewhere. A <Link to="/settings/backups">backup</Link> is for bringing Ash Tasks itself back after a problem: encrypted with your backup key, and only Ash Tasks can read it.</p>
      </Panel>
    </>
  );
}

function BackupSettings() {
  const { me } = useBoot();
  const toast = useToast();
  const reauth = useReauth();
  const q = useQuery({ queryKey: ['backups'], queryFn: () => api<BackupStatus>('/api/backups') });
  const [restoring, setRestoring] = useState<{ id?: number; file?: File } | null>(null);
  // an uploaded file is read first: what it is and when it was made, before anything is replaced
  const inspect = useSave((f: File) => reauth(() => api<{ createdAt: string; schemaVersion: string; counts: Record<string, number> }>('/api/backups/inspect-upload', { raw: f })));
  const now = useSave(() => api('/api/backups', { body: {} }), { onSuccess: () => toast({ kind: 'ok', message: 'Backed up.' }) });
  const pin = useSave((b: { id: number; pinned: boolean }) => api(`/api/backups/${b.id}`, { method: 'PATCH', body: { pinned: b.pinned } }));
  const restore = useSave((r: { id?: number; file?: File }) => reauth(() => (r.file
    ? api<{ restored: Record<string, number> }>('/api/backups/restore-upload', { raw: r.file })
    : api<{ restored: Record<string, number> }>(`/api/backups/${r.id}/restore`, { body: {} }))), {
    onSuccess: () => { setRestoring(null); toast({ kind: 'ok', message: 'Restored. A backup of how things were just before is in the list.' }); },
  });
  const download = async (id: number) => {
    try {
      await reauth(async () => {
        const res = await fetch(`/api/backups/${id}/download`, { credentials: 'same-origin' });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: { message: string; code?: string } } | null;
          throw new ApiError(res.status, body?.error?.message ?? 'The download failed.', {}, body?.error?.code);
        }
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'ash-tasks-backup.atb';
        const url = URL.createObjectURL(await res.blob());
        Object.assign(document.createElement('a'), { href: url, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'cancelled')) toast({ kind: 'error', message: (err as Error).message });
    }
  };

  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const { backups, offsite } = q.data;

  return (
    <>
      <Panel title="Off-site copy" sub="Each night the newest backup is copied to your own storage, already encrypted.">
        {!offsite.configured ? (
          <div className="note warn">Not connected yet. Backups are kept on the server only. Add your storage bucket’s details on Railway (see .env.example: BACKUP_S3_…) to turn on the nightly off-site copy.</div>
        ) : offsite.stale ? (
          <div className="note bad">No off-site copy in the last two days{offsite.lastError ? `: ${offsite.lastError}` : '.'} The server keeps trying each night.</div>
        ) : (
          <div className="note">Last copied {offsite.lastCopyAt ? `${ago(offsite.lastCopyAt)} (${stamp(offsite.lastCopyAt, me.currentTz)})` : 'not yet: the first copy runs tonight'}.</div>
        )}
        {offsite.configured && <OffsiteRetention offsite={offsite} zone={me.currentTz} />}
      </Panel>
      <Panel title="Backups" sub="Every 3 hours when something changed, and at every start. Kept: the last 2 days, one a day for a month, one a week for 6 months, and any you pin."
        tools={<>
          <label className="btn sm" style={{ cursor: 'pointer' }}><Upload aria-hidden />Restore from a file
            <input type="file" accept=".atb,application/octet-stream" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setRestoring({ file: f }); inspect.mutate(f); } e.target.value = ''; }} />
          </label>
          <Button variant="sm primary" icon={<DatabaseBackup aria-hidden />} busy={now.isPending} onClick={() => now.mutate(undefined)}>Back up now</Button>
        </>}>
        {backups.length ? (
          <ul className="rows">
            {backups.map((b) => (
              <li key={b.id} className={`item ${b.pinned ? 'edge-salmon' : ''}`}>
                <div className="stack s2">
                  <span className="title">{stamp(b.createdAt, me.currentTz)}</span>
                  <span className="meta">
                    <span>{REASON[b.reason] ?? b.reason}</span><span>{bytes(b.sizeBytes)}</span>
                    {b.offsiteAt ? <span className="chip mint">Off-site</span> : b.offsiteError ? <span className="chip red" title={b.offsiteError}>Off-site failed</span> : null}
                    {b.pinned && <span className="chip salmon">Pinned</span>}
                  </span>
                </div>
                <div className="side">
                  <Button variant="sm ghost" aria-label={b.pinned ? 'Unpin' : 'Pin (keep it)'} title={b.pinned ? 'Unpin' : 'Pin (keep it)'} icon={b.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />} onClick={() => pin.mutate({ id: b.id, pinned: !b.pinned })} />
                  <Button variant="sm" icon={<Download aria-hidden />} onClick={() => void download(b.id)}>Download</Button>
                  <Button variant="sm" icon={<ArchiveRestore aria-hidden />} onClick={() => setRestoring({ id: b.id })}>Restore</Button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty title="No backups yet">The first one is taken at start-up.</Empty>}
      </Panel>
      <Dialog open={!!restoring} onClose={() => setRestoring(null)} title="Restore this backup?"
        sub={restoring?.file ? `From ${restoring.file.name}. ` + 'Everything is put back as it was then.' : 'Everything is put back as it was then.'}
        footer={<><Button variant="ghost" onClick={() => setRestoring(null)}>Cancel</Button>
          <Button variant="danger" busy={restore.isPending} disabled={!!restoring?.file && !inspect.data} onClick={() => restoring && restore.mutate(restoring)}>Restore</Button></>}>
        {restoring?.file && (inspect.isPending ? <p className="small muted">Reading the file…</p>
          : inspect.data ? (
            <div className="note">
              <b>Made {stamp(inspect.data.createdAt, me.currentTz)}</b> ({ago(inspect.data.createdAt)}): {inspect.data.counts.tasks} tasks, {inspect.data.counts.projects} projects,
              {' '}{inspect.data.counts.people} people, {inspect.data.counts.routines} routines, {inspect.data.counts.notes} notes. Check that’s the one you mean.
            </div>
          ) : inspect.error && inspect.error.code !== 'cancelled' ? <FormError error={inspect.error} /> : null)}
        <div className="note">A backup of how things are right now is taken first, so you can go back. Your password, two-step sign-in, devices and API tokens are not affected.</div>
        {restore.error && restore.error.code !== 'cancelled' && <FormError error={restore.error} />}
      </Dialog>
    </>
  );
}
