// The device's store: your tasks on this device, the changes waiting for the
// server, and keeping both in step with it (docs/../ARCHITECTURE.md §8).
//
//   · Everything opens from this device's copy (IndexedDB), so the app starts
//     instantly and works offline. The server stays the source of truth: the
//     copy is refreshed with deltas (GET /api/sync) and replaced when a restore
//     changes the sync epoch.
//   · A change is an op in the outbox: shown at once, written down at once, then
//     sent (POST /api/ops) whenever the server can be reached. Ops are applied
//     exactly once, however often they're sent. The outbox is written
//     synchronously (localStorage, one key per change), so a change survives
//     even if the tab closes the moment after; IndexedDB takes over if that's
//     full. Your tasks themselves live on the server and in IndexedDB.
//   · Several tabs share one outbox and one copy. Only the tab holding the lock
//     talks to the server; the others reload when it tells them something changed.
//   · Without IndexedDB (some private windows), it works from memory: changes
//     still save as soon as the server is reachable, but don't survive closing the tab.

import { deleteAllSamples } from '../capture-samples';
import { createStore, del, delMany, entries, get, set, type UseStore } from 'idb-keyval';
import { MAX_OPS_PER_REQUEST, type Op, type OpResult } from '../../../shared/ops';
import type { Ref, Task, WorkingSet } from '../../../shared/tasks/model';
import { api, ApiError } from '../api';
import { type Data, type Entry, emptyData, find, fromLists, merge, project, toLists } from './local';
import type { WindowCtx } from '../../../shared/recurrence/window';
import { canSeal, sealEntries, type SealedBlob } from '../../../shared/outbox-seal';

interface Stored extends Entry { seq: string }
interface Saved { v: 1; cursor: string | null; epoch: string | null; fullAt: string | null; lists: ReturnType<typeof toLists> }

export interface ConflictNote { id: string; ref: Ref; entity: 'task' | 'project'; title: string; field: string; mine: unknown; theirs: unknown }
export interface SyncState {
  /** this device's copy is loaded (from storage or the server) */
  ready: boolean;
  /** changes not yet confirmed by the server */
  pending: number;
  syncing: boolean;
  /** the last attempt couldn't reach the server */
  offline: boolean;
  lastSyncAt: string | null;
  /** this device can't store anything: changes are kept in memory only */
  memoryOnly: boolean;
  conflicts: ConflictNote[];
  /** changes that couldn't be written down anywhere durable: they live only in this tab until sent */
  unsaved: number;
  /** after a restore: changes made on this device before it, waiting for you to apply or discard them */
  held: number;
  /** this device's copy couldn't be updated (storage full or unavailable); the server still has everything */
  copyStale: boolean;
  /** changes the server refused (kept so they don't vanish with a toast) */
  refused: { at: string; message: string }[];
  /** when the oldest waiting change was made */
  oldestPending: string | null;
}
export interface Notice { kind: 'ok' | 'error'; message: string }
interface Undoable { opId: string; label: string; preview?: Op[] }

const FULL_EVERY_MS = 24 * 3_600_000;
/** A request that hasn't answered by then is given up on (and retried): networks drop requests silently. */
const REQUEST_TIMEOUT_MS = 20_000;
const SYNC_EVERY_MS = 60_000;
const tab = Math.random().toString(36).slice(2, 8);
let counter = 0;
const nextSeq = () => `${Date.now().toString(36).padStart(9, '0')}-${(counter++).toString(36).padStart(4, '0')}-${tab}`;

export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class Store {
  view: Data = emptyData();
  state: SyncState = {
    ready: false, pending: 0, syncing: false, offline: false, lastSyncAt: null, memoryOnly: false, conflicts: [],
    unsaved: 0, held: 0, copyStale: false, refused: [], oldestPending: null,
  };
  onNotice: (n: Notice) => void = () => undefined;

  private confirmed: Data = emptyData();
  private outbox: Stored[] = [];
  private inflight = new Set<string>();
  private cursor: string | null = null;
  private epoch: string | null = null;
  private fullAt: string | null = null;
  private listeners = new Set<() => void>();
  /** this instance, for messages between stores (two can briefly share a page) */
  private readonly self = Math.random().toString(36).slice(2, 10);
  private idb: UseStore | null;
  private ls: Storage | null = null;
  /** changes still being written down (or that can't be): part of the outbox meanwhile */
  private unsaved = new Map<string, Stored>();
  /** of those, the ones whose IndexedDB write is still in progress (not yet a failure) */
  private idbPending = new Set<string>();
  private channel: BroadcastChannel | null = null;
  private timers: number[] = [];
  private retryTimer = 0;
  private backoff = 0;
  private busy = false;
  /** cancels the conversation in progress (on timeout, or when the network comes back) */
  private abort: AbortController | null = null;
  private queued: 'sync' | 'flush' | null = null;
  private loaded: Promise<void> | null = null;
  private stopListening: (() => void) | null = null;
  private undoStack: Undoable[] = [];
  /** your zone and day, for routine occurrences made on this device */
  private ctx: WindowCtx | undefined;

  constructor(public readonly userId: number, opts: { persist?: boolean } = {}) {
    let idb: UseStore | null = null;
    if (opts.persist !== false && typeof indexedDB !== 'undefined') {
      try { idb = createStore('ash-tasks', 'state'); } catch { idb = null; }
    }
    this.idb = idb;
    if (opts.persist !== false) {
      try { localStorage.setItem('at.probe', '1'); localStorage.removeItem('at.probe'); this.ls = localStorage; } catch { this.ls = null; }
    }
    this.state = { ...this.state, memoryOnly: !idb && !this.ls };
  }

  private get opPrefix() { return `op:${this.userId}:`; }
  private get lsPrefix() { return `at.op:${this.userId}:`; }

  /** Keep a change on this device, synchronously when possible. */
  private writeEntry(e: Stored) {
    if (this.ls) {
      try { this.ls.setItem(this.lsPrefix + e.seq, JSON.stringify(e)); return; } catch { /* full: IndexedDB below */ }
    }
    this.unsaved.set(e.seq, e);
    if (this.idb) {
      this.idbPending.add(e.seq);
      set(this.opPrefix + e.seq, e, this.idb).then(
        () => { this.unsaved.delete(e.seq); this.idbPending.delete(e.seq); this.broadcast('outbox'); this.recompute(); },
        (err: unknown) => {
          // nowhere durable to keep it: it stays in this tab until it's sent, and you're told
          console.warn('[store] couldn’t keep a change on this device:', err);
          this.idbPending.delete(e.seq);
          this.recompute();
        },
      );
    }
  }

  private async removeEntries(list: Stored[]) {
    for (const e of list) { this.unsaved.delete(e.seq); try { this.ls?.removeItem(this.lsPrefix + e.seq); } catch { /* gone already */ } }
    if (this.idb && list.length) await delMany(list.map((e) => this.opPrefix + e.seq), this.idb).catch(() => undefined);
  }

  // ── subscriptions (useSyncExternalStore) ────────────────────────────────

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit() { for (const fn of this.listeners) fn(); }
  private setState(patch: Partial<SyncState>) { this.state = { ...this.state, ...patch }; this.emit(); }
  /** Your time settings (zone, rollover, week start): routine changes made here use them. */
  setTime(ctx: WindowCtx) {
    if (this.ctx && this.ctx.zone === ctx.zone && this.ctx.rollover === ctx.rollover && this.ctx.weekStart === ctx.weekStart) return;
    this.ctx = ctx;
    this.recompute();
  }

  private recompute() {
    this.view = project(this.confirmed, this.outbox, this.ctx);
    const unsaved = this.outbox.filter((e) => this.unsaved.has(e.seq) && !this.idbPending.has(e.seq)).length;
    this.state = { ...this.state, pending: this.outbox.length, unsaved, oldestPending: this.outbox[0]?.at ?? null };
    this.emit();
  }

  // ── lifecycle ───────────────────────────────────────────────────────────

  /** Load this device's copy, then start keeping it in step. Safe to call again. */
  async open(): Promise<void> {
    // ask the browser to keep this site's storage under pressure (it may say no; Settings → This device shows which)
    void navigator.storage?.persist?.().catch(() => false);
    this.loaded ??= this.load();
    await this.loaded;
    if (this.stopListening) return;
    // changes sealed when the server signed this device out: opened (by the server, for this account only) and sent
    void unsealRetained(this.userId).then(async (n) => { if (n) { await this.reload('outbox'); void this.request('flush'); this.onNotice({ kind: 'ok', message: `${n} change${n === 1 ? '' : 's'} made before you were signed out ${n === 1 ? 'is' : 'are'} being saved now.` }); } });
    // back online: whatever was in flight was probably lost with the old network; start again
    const onOnline = () => { this.backoff = 0; this.abort?.abort(); void this.sync(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void this.sync(); };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    this.timers.push(window.setInterval(() => { if (document.visibilityState === 'visible') void this.sync(); }, SYNC_EVERY_MS));
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ash-tasks:${this.userId}`);
      this.channel.onmessage = (e: MessageEvent<{ type: string; from: string }>) => { if (e.data.from !== this.self) void this.reload(e.data.type); };
    }
    const onStorage = (e: StorageEvent) => { if (e.key?.startsWith(this.lsPrefix)) void this.reload('outbox'); };
    window.addEventListener('storage', onStorage);
    this.stopListening = () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    void this.sync();
  }

  close() {
    this.stopListening?.();
    this.stopListening = null;
    for (const t of this.timers) window.clearInterval(t);
    this.timers = [];
    window.clearTimeout(this.retryTimer);
    this.channel?.close();
    this.channel = null;
  }

  private async load() {
    try {
      const r = this.ls?.getItem(`at.refused:${this.userId}`);
      if (r) this.state = { ...this.state, refused: JSON.parse(r) as SyncState['refused'] };
    } catch { /* not important */ }
    if (!this.idb) { this.outbox = await this.readOutbox(); this.recompute(); return; }
    try {
      const saved = await get<Saved>(`ws:${this.userId}`, this.idb);
      if (saved?.v === 1) {
        this.confirmed = fromLists(saved.lists);
        this.cursor = saved.cursor;
        this.epoch = saved.epoch;
        this.fullAt = saved.fullAt;
      }
      this.outbox = await this.readOutbox();
      this.recompute();
      if (saved?.v === 1) this.setState({ ready: true });
    } catch (err) {
      console.warn('[store] this device’s database isn’t available:', err);
      this.idb = null;
      this.outbox = await this.readOutbox();
      this.recompute();
      this.setState({ memoryOnly: !this.ls });
    }
  }

  /** Every change waiting on this device, from both places, in the order made. */
  private async readOutbox(): Promise<Stored[]> {
    const bySeq = new Map<string, Stored>(this.unsaved);
    if (this.ls) {
      for (let i = 0; i < this.ls.length; i++) {
        const k = this.ls.key(i);
        if (!k?.startsWith(this.lsPrefix)) continue;
        try { const e = JSON.parse(this.ls.getItem(k) ?? '') as Stored; bySeq.set(e.seq, e); } catch { /* unreadable: skip */ }
      }
    }
    if (this.idb) {
      const all = await entries<string, Stored>(this.idb);
      for (const [k, v] of all) if (typeof k === 'string' && k.startsWith(this.opPrefix)) bySeq.set(v.seq, v);
    }
    return [...bySeq.values()].sort((a, b) => (a.seq < b.seq ? -1 : 1));
  }

  /** Another tab changed the shared copy or outbox. */
  private async reload(type: string) {
    try {
      if (type === 'confirmed' && this.idb) {
        const saved = await get<Saved>(`ws:${this.userId}`, this.idb);
        if (saved?.v === 1) { this.confirmed = fromLists(saved.lists); this.cursor = saved.cursor; this.epoch = saved.epoch; this.fullAt = saved.fullAt; }
      }
      this.outbox = await this.readOutbox();
      this.recompute();
      if (!this.state.ready && this.confirmed.tasks.size) this.setState({ ready: true });
    } catch { /* the next sync catches up */ }
  }

  private broadcast(type: 'outbox' | 'confirmed') { this.channel?.postMessage({ type, from: this.self }); }

  private async persist() {
    if (!this.idb) return;
    const saved: Saved = { v: 1, cursor: this.cursor, epoch: this.epoch, fullAt: this.fullAt, lists: toLists(this.confirmed) };
    try {
      await set(`ws:${this.userId}`, saved, this.idb);
      this.broadcast('confirmed');
      if (this.state.copyStale) this.setState({ copyStale: false });
    } catch (err) {
      console.warn('[store] couldn’t save this device’s copy:', err);
      if (!this.state.copyStale) this.setState({ copyStale: true });
    }
  }

  /** Remove everything this device keeps for the account (signing out). */
  async clear(): Promise<void> {
    this.close();
    try { this.ls?.removeItem(`at.refused:${this.userId}`); } catch { /* fine */ }
    try { for (const k of Object.keys(localStorage)) if (k.startsWith(`at.sealed:${this.userId}:`)) localStorage.removeItem(k); } catch { /* fine */ }
    await this.removeEntries(await this.readOutbox());
    // capture test samples are kept on this device for this account: they go too
    await deleteAllSamples(this.userId).catch(() => undefined);
    if (!this.idb) return;
    await del(`ws:${this.userId}`, this.idb);
  }

  // ── changes ─────────────────────────────────────────────────────────────

  /** Make a change: shown at once, kept on this device, sent when possible. */
  dispatch(op: Op, opts: { preview?: Op[] } = {}): Stored {
    const at = new Date().toISOString();
    const entry: Stored = { op: { ...op, at }, at, seq: nextSeq(), ...(opts.preview ? { preview: opts.preview } : {}) };
    this.writeEntry(entry);
    this.outbox.push(entry);
    this.recompute();
    this.broadcast('outbox');
    this.schedule(0);
    return entry;
  }

  /** Remember a change for ⌘Z and the toast's Undo. */
  remember(u: Undoable) {
    this.undoStack = [...this.undoStack.filter((x) => x.opId !== u.opId), u].slice(-30);
  }

  /** Undo a change (one action, however many records it touched). Returns its label, or null. */
  undo(opId?: string): string | null {
    const u = opId ? this.undoStack.find((x) => x.opId === opId) : this.undoStack[this.undoStack.length - 1];
    if (!u) return null;
    this.undoStack = this.undoStack.filter((x) => x !== u);
    this.dispatch({ id: uuid(), type: 'undo', batchId: u.opId }, { preview: u.preview });
    return u.label;
  }

  canUndo() { return this.undoStack.length > 0; }

  /** Take server copies fetched elsewhere (the archive), so they open and edit like any task. */
  adopt(tasks: Task[]) {
    if (!tasks.length) return;
    this.confirmed = merge(this.confirmed, { tasks });
    this.recompute();
  }

  /** Records the server sent outside an op (an uploaded attachment's task or project, Google's connection): taken like an op's answer, and kept. */
  absorb(r: Parameters<typeof merge>[1]) {
    this.confirmed = merge(this.confirmed, r);
    this.recompute();
    void this.persist();
  }

  /** After a restore: send what this device had waiting, or throw it away. */
  async resolveHeld(apply: boolean) {
    if (!apply) {
      await this.removeEntries(await this.readOutbox());
      this.outbox = [];
      this.broadcast('outbox');
    }
    this.state = { ...this.state, held: 0 };
    this.recompute();
    if (apply) this.schedule(0);
  }

  /** Try sending now (a button, not a wait). */
  retryNow() { this.backoff = 0; void this.sync(); }

  dismissConflict(id: string) { this.setState({ conflicts: this.state.conflicts.filter((c) => c.id !== id) }); }

  // ── talking to the server ───────────────────────────────────────────────

  private schedule(ms: number, kind: 'sync' | 'flush' = 'flush') {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => void this.request(kind), ms);
  }

  /** Fetch what changed on the server, then send what's waiting. */
  sync(): Promise<void> { return this.request('sync'); }

  /**
   * One conversation with the server at a time, across tabs: the tab holding
   * the lock talks; a request made meanwhile runs right after (a sync wins over
   * a plain send, since it sends too).
   */
  private async request(kind: 'sync' | 'flush'): Promise<void> {
    if (this.busy) { if (kind === 'sync' || !this.queued) this.queued = kind; return; }
    this.busy = true;
    const abort = new AbortController();
    this.abort = abort;
    const timer = window.setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const work = () => (kind === 'sync' ? this.pull(abort.signal) : this.flush(abort.signal));
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      if (locks) {
        await locks.request(`ash-tasks:${this.userId}`, { ifAvailable: true }, async (lock) => {
          if (!lock) { this.schedule(1500, kind); return; } // another tab is talking to the server
          await work();
        });
      } else await work();
    } catch (err) {
      this.failed(err);
    } finally {
      window.clearTimeout(timer);
      if (this.abort === abort) this.abort = null;
      this.busy = false;
      const next = this.queued;
      this.queued = null;
      if (next) void this.request(next);
    }
  }

  private async pull(signal: AbortSignal): Promise<void> {
    this.setState({ syncing: true });
    try {
      const stale = !this.fullAt || Date.now() - Date.parse(this.fullAt) > FULL_EVERY_MS;
      const q = this.cursor && this.epoch && !stale ? `?since=${encodeURIComponent(this.cursor)}&epoch=${this.epoch}` : '';
      const ws = await api<WorkingSet>(`/api/sync${q}`, { signal });
      // restored from a backup since we last synced: changes made here before
      // that were made against data that's no longer there. Hold them for you to decide.
      const restored = this.epoch !== null && ws.epoch !== this.epoch;
      if (restored && this.outbox.length) this.state = { ...this.state, held: this.outbox.length };
      this.confirmed = ws.full ? fromLists(ws) : merge(this.confirmed, ws);
      this.cursor = ws.cursor;
      this.epoch = ws.epoch;
      if (ws.full) this.fullAt = new Date().toISOString();
      this.backoff = 0;
      this.recompute();
      this.setState({ ready: true, offline: false, lastSyncAt: new Date().toISOString() });
      await this.persist();
      if (restored) this.onNotice({ kind: 'ok', message: 'Your tasks were restored from a backup. This device has reloaded them.' });
      await this.flush(signal);
    } finally {
      this.setState({ syncing: false });
    }
  }

  private async flush(signal: AbortSignal): Promise<void> {
    if (this.state.held) return; // waiting for you to apply or discard what was made before a restore
    for (;;) {
      const before = this.outbox.length;
      this.outbox = await this.readOutbox();
      const batch = this.outbox.filter((e) => !this.inflight.has(e.op.id)).slice(0, MAX_OPS_PER_REQUEST);
      // sent meanwhile by another tab (or another copy of the app): show it
      if (this.outbox.length !== before) this.recompute();
      if (!batch.length) return;
      for (const e of batch) this.inflight.add(e.op.id);
      let results: OpResult[];
      try {
        results = (await api<{ results: OpResult[] }>('/api/ops', { body: { ops: batch.map((e) => e.op) }, signal })).results;
      } catch (err) {
        for (const e of batch) this.inflight.delete(e.op.id);
        this.failed(err);
        return;
      }
      const byId = new Map(results.map((r) => [r.id, r]));
      const done: Stored[] = [];
      let stop = false;
      for (const e of batch) {
        this.inflight.delete(e.op.id);
        const r = byId.get(e.op.id);
        if (!r || stop) continue;
        if (r.ok) {
          this.confirmed = merge(this.confirmed, r);
          done.push(e);
          if (r.conflicts?.length) this.noteConflicts(e.op, r);
          if (r.undo?.skipped.length) this.onNotice({ kind: 'ok', message: r.undo.skipped[0]!.reason });
        } else if (r.error && !r.error.retry) {
          done.push(e);
          this.onNotice({ kind: 'error', message: `That change wasn’t saved: ${r.error.message}` });
          this.noteRefused(r.error.message);
        } else stop = true;
      }
      const gone = new Set(done.map((e) => e.seq));
      this.outbox = this.outbox.filter((e) => !gone.has(e.seq));
      await this.removeEntries(done);
      this.recompute();
      await this.persist();
      this.broadcast('outbox');
      if (stop) { this.retryLater(); return; }
      this.backoff = 0;
      if (this.state.offline) this.setState({ offline: false });
    }
  }

  private noteRefused(message: string) {
    const refused = [{ at: new Date().toISOString(), message }, ...this.state.refused].slice(0, 20);
    try { this.ls?.setItem(`at.refused:${this.userId}`, JSON.stringify(refused)); } catch { /* shown this session at least */ }
    this.setState({ refused });
  }

  dismissRefused() {
    try { this.ls?.removeItem(`at.refused:${this.userId}`); } catch { /* fine */ }
    this.setState({ refused: [] });
  }

  private failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) return; // signed out: the app shows sign-in; the outbox waits
    const reachable = err instanceof ApiError && err.status > 0 && err.status < 500;
    if (!reachable) this.setState({ offline: true });
    else console.warn('[store] the server refused a sync request:', err);
    this.retryLater();
  }

  private retryLater() {
    this.backoff = Math.min(60_000, this.backoff ? this.backoff * 2 : 2000);
    window.clearTimeout(this.retryTimer);
    this.schedule(this.backoff, 'sync');
  }

  private noteConflicts(op: Op, r: OpResult) {
    const notes: ConflictNote[] = [];
    for (const c of r.conflicts ?? []) {
      if (op.type === 'task.update' || op.type === 'task.bulkUpdate') {
        const [refPart, field] = op.type === 'task.bulkUpdate' ? [c.field.slice(0, c.field.lastIndexOf('.')), c.field.slice(c.field.lastIndexOf('.') + 1)] : [String(op.ref), c.field];
        const t = find(this.confirmed, this.confirmed.tasks, /^\d+$/.test(refPart) ? Number(refPart) : refPart);
        if (t) notes.push({ id: uuid(), ref: t.id, entity: 'task', title: t.title, field, mine: c.mine, theirs: c.theirs });
      } else if (op.type === 'project.update') {
        const p = find(this.confirmed, this.confirmed.projects, op.ref);
        if (p) notes.push({ id: uuid(), ref: p.id, entity: 'project', title: p.name, field: c.field.replace(/^project\./, ''), mine: c.mine, theirs: c.theirs });
      }
    }
    if (notes.length) this.setState({ conflicts: [...this.state.conflicts, ...notes].slice(-20) });
  }
}

// ── what this device keeps, across accounts ───────────────────────────────
// Used outside a signed-in store: at sign-out, when a session has expired, and
// when a different account signs in on this device.

const opKey = /^(?:at\.)?op:(\d+):/;
const sealedKey = /^at\.sealed:(\d+):/;

async function deviceKeys(): Promise<{ ls: string[]; idb: string[]; store: UseStore | null }> {
  const ls: string[] = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) ls.push(k); } } catch { /* none */ }
  let store: UseStore | null = null;
  let idb: string[] = [];
  try {
    if (typeof indexedDB !== 'undefined') {
      store = createStore('ash-tasks', 'state');
      idb = (await entries<string, unknown>(store)).map(([k]) => String(k));
    }
  } catch { store = null; }
  return { ls, idb, store };
}

/** Changes waiting on this device, per account id. */
export async function waitingByAccount(): Promise<Map<number, number>> {
  const { ls, idb } = await deviceKeys();
  const out = new Map<number, number>();
  const seen = new Set<string>();
  // sealed ones: only their count is readable
  for (const k of ls) {
    const m = sealedKey.exec(k);
    if (!m) continue;
    try { out.set(Number(m[1]), (out.get(Number(m[1])) ?? 0) + Number((JSON.parse(localStorage.getItem(k) ?? '{}') as { n?: number }).n ?? 0)); } catch { /* unreadable: skip */ }
  }
  for (const k of [...ls, ...idb]) {
    const m = opKey.exec(k);
    if (!m) continue;
    const seq = k.slice(m[0].length);
    if (seen.has(`${m[1]}:${seq}`)) continue;
    seen.add(`${m[1]}:${seq}`);
    out.set(Number(m[1]), (out.get(Number(m[1])) ?? 0) + 1);
  }
  return out;
}

/**
 * Signed out by the server (expired, or revoked from another device): remove
 * this device's copy of the account's tasks. Changes not yet saved are kept,
 * so they can be sent once you sign back in as the same account.
 */
export async function forgetCopy(userId: number): Promise<void> {
  const { store } = await deviceKeys();
  if (store) await del(`ws:${userId}`, store).catch(() => undefined);
  try { localStorage.removeItem(`at.refused:${userId}`); } catch { /* fine */ }
}

/** A different account signed in here: remove everything kept for any other account. Returns how many unsaved changes went with it. */
export async function purgeOtherAccounts(keep: number): Promise<number> {
  const { ls, idb, store } = await deviceKeys();
  const other = (k: string) => {
    const m = opKey.exec(k) ?? sealedKey.exec(k) ?? /^(?:ws|at\.refused):(\d+)$/.exec(k);
    return m && Number(m[1]) !== keep;
  };
  const lsGone = ls.filter(other);
  const idbGone = idb.filter(other);
  const sealedCount = lsGone.filter((k) => sealedKey.test(k)).reduce((n, k) => { try { return n + Number((JSON.parse(localStorage.getItem(k) ?? '{}') as { n?: number }).n ?? 0); } catch { return n; } }, 0);
  const ops = new Set([...lsGone, ...idbGone].filter((k) => opKey.test(k)).map((k) => k.replace(/^at\./, ''))).size + sealedCount;
  for (const k of lsGone) { try { localStorage.removeItem(k); } catch { /* fine */ } }
  if (store && idbGone.length) await delMany(idbGone, store).catch(() => undefined);
  return ops;
}

/**
 * The server signed this device out: seal what it couldn't save to the
 * account's public key (shared/outbox-seal.ts), so only the server, for that
 * same account, can open it again. Returns how many were sealed. Where
 * WebCrypto isn't available (an insecure address), they're left as they are.
 */
export async function sealRetained(userId: number, publicKey: string): Promise<number> {
  if (!publicKey || !canSeal()) return 0;
  const { ls, idb, store } = await deviceKeys();
  const mine = (k: string) => { const m = opKey.exec(k); return !!m && Number(m[1]) === userId; };
  const found = new Map<string, unknown>();
  const lsKeys = ls.filter(mine), idbKeys = idb.filter(mine);
  for (const k of lsKeys) { try { const v = localStorage.getItem(k); if (v) found.set(k.replace(/^at\./, ''), JSON.parse(v)); } catch { /* skip */ } }
  if (store) for (const k of idbKeys) { const v = await get(k, store).catch(() => undefined); if (v !== undefined && !found.has(k)) found.set(k, v); }
  if (!found.size) return 0;
  const blob = await sealEntries(publicKey, [...found.values()]);
  const key = `at.sealed:${userId}:${Date.now().toString(36)}`;
  try { localStorage.setItem(key, JSON.stringify(blob)); } catch {
    if (!store) return 0; // nowhere to keep the sealed copy: leave them as they are rather than lose them
    await set(key, blob, store);
  }
  for (const k of lsKeys) { try { localStorage.removeItem(k); } catch { /* fine */ } }
  if (store && idbKeys.length) await delMany(idbKeys, store).catch(() => undefined);
  return found.size;
}

/** Signed back in as the same account: the server opens what was sealed, and it goes back in the outbox to be sent. */
async function unsealRetained(userId: number): Promise<number> {
  const { ls, idb, store } = await deviceKeys();
  const keys = [...new Set([...ls, ...idb].filter((k) => { const m = sealedKey.exec(k); return !!m && Number(m[1]) === userId; }))];
  if (!keys.length) return 0;
  const blobs: { key: string; blob: SealedBlob }[] = [];
  for (const k of keys) {
    try {
      const v = ls.includes(k) ? (JSON.parse(localStorage.getItem(k) ?? 'null') as SealedBlob | null) : store ? ((await get(k, store)) as SealedBlob | undefined) ?? null : null;
      if (v) blobs.push({ key: k, blob: v });
    } catch { /* skip */ }
  }
  let res: { entries: Stored[][]; failed: number };
  try { res = await api<{ entries: Stored[][]; failed: number }>('/api/outbox/unseal', { body: { blobs: blobs.map((b) => b.blob) } }); } catch { return 0; } // offline: try next time
  let n = 0;
  for (const [i, b] of blobs.entries()) {
    const list = res.entries[i] ?? [];
    if (!list.length) continue; // couldn't be opened for this account: kept, untouched
    for (const e of list) {
      try { localStorage.setItem(`at.op:${userId}:${e.seq}`, JSON.stringify(e)); } catch { if (store) await set(`op:${userId}:${e.seq}`, e, store); }
      n++;
    }
    try { localStorage.removeItem(b.key); } catch { /* fine */ }
    if (store) await del(b.key, store).catch(() => undefined);
  }
  return n;
}
