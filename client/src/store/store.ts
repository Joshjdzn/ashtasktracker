// The device's store: your tasks on this device, the changes waiting for the
// server, and keeping both in step with it (docs/../ARCHITECTURE.md §8).
//
//   · Everything opens from this device's copy (IndexedDB), so the app starts
//     instantly and works offline. The server stays the source of truth: the
//     copy is refreshed with deltas (GET /api/sync) and replaced when a restore
//     changes the sync epoch.
//   · A change is an op in the outbox: shown at once, written to IndexedDB at
//     once, then sent (POST /api/ops) whenever the server can be reached. Ops are
//     applied exactly once, however often they're sent.
//   · Several tabs share one outbox and one copy. Only the tab holding the lock
//     talks to the server; the others reload when it tells them something changed.
//   · Without IndexedDB (some private windows), it works from memory: changes
//     still save as soon as the server is reachable, but don't survive closing the tab.

import { createStore, del, delMany, entries, get, set, type UseStore } from 'idb-keyval';
import { MAX_OPS_PER_REQUEST, type Op, type OpResult } from '../../../shared/ops';
import type { Ref, Task, WorkingSet } from '../../../shared/tasks/model';
import { api, ApiError } from '../api';
import { type Data, type Entry, emptyData, find, fromLists, merge, project, toLists } from './local';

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
  /** IndexedDB is unavailable: changes are kept in memory only */
  memoryOnly: boolean;
  conflicts: ConflictNote[];
}
export interface Notice { kind: 'ok' | 'error'; message: string }
interface Undoable { opId: string; label: string; preview?: Op[] }

const FULL_EVERY_MS = 24 * 3_600_000;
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
  state: SyncState = { ready: false, pending: 0, syncing: false, offline: false, lastSyncAt: null, memoryOnly: false, conflicts: [] };
  onNotice: (n: Notice) => void = () => undefined;

  private confirmed: Data = emptyData();
  private outbox: Stored[] = [];
  private inflight = new Set<string>();
  private cursor: string | null = null;
  private epoch: string | null = null;
  private fullAt: string | null = null;
  private listeners = new Set<() => void>();
  private idb: UseStore | null;
  private channel: BroadcastChannel | null = null;
  private timers: number[] = [];
  private retryTimer = 0;
  private backoff = 0;
  private busy = false;
  private queued: 'sync' | 'flush' | null = null;
  private loaded: Promise<void> | null = null;
  private stopListening: (() => void) | null = null;
  private undoStack: Undoable[] = [];

  constructor(public readonly userId: number, opts: { persist?: boolean } = {}) {
    let idb: UseStore | null = null;
    if (opts.persist !== false && typeof indexedDB !== 'undefined') {
      try { idb = createStore('ash-tasks', 'state'); } catch { idb = null; }
    }
    this.idb = idb;
    this.state = { ...this.state, memoryOnly: !idb };
  }

  // ── subscriptions (useSyncExternalStore) ────────────────────────────────

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit() { for (const fn of this.listeners) fn(); }
  private setState(patch: Partial<SyncState>) { this.state = { ...this.state, ...patch }; this.emit(); }
  private recompute() {
    this.view = project(this.confirmed, this.outbox);
    this.state = { ...this.state, pending: this.outbox.length };
    this.emit();
  }

  // ── lifecycle ───────────────────────────────────────────────────────────

  /** Load this device's copy, then start keeping it in step. Safe to call again. */
  async open(): Promise<void> {
    this.loaded ??= this.load();
    await this.loaded;
    if (this.stopListening) return;
    const onOnline = () => { this.backoff = 0; void this.sync(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void this.sync(); };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    this.timers.push(window.setInterval(() => { if (document.visibilityState === 'visible') void this.sync(); }, SYNC_EVERY_MS));
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ash-tasks:${this.userId}`);
      this.channel.onmessage = (e: MessageEvent<{ type: string; from: string }>) => { if (e.data.from !== tab) void this.reload(e.data.type); };
    }
    this.stopListening = () => {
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
    if (!this.idb) return;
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
      console.warn('[store] this device’s storage isn’t available; working from memory:', err);
      this.idb = null;
      this.setState({ memoryOnly: true });
    }
  }

  private async readOutbox(): Promise<Stored[]> {
    if (!this.idb) return this.outbox;
    const prefix = `op:${this.userId}:`;
    const all = await entries<string, Stored>(this.idb);
    return all.filter(([k]) => typeof k === 'string' && k.startsWith(prefix)).map(([, v]) => v).sort((a, b) => (a.seq < b.seq ? -1 : 1));
  }

  /** Another tab changed the shared copy or outbox. */
  private async reload(type: string) {
    if (!this.idb) return;
    try {
      if (type === 'confirmed') {
        const saved = await get<Saved>(`ws:${this.userId}`, this.idb);
        if (saved?.v === 1) { this.confirmed = fromLists(saved.lists); this.cursor = saved.cursor; this.epoch = saved.epoch; this.fullAt = saved.fullAt; }
      }
      this.outbox = await this.readOutbox();
      this.recompute();
      if (!this.state.ready && this.confirmed.tasks.size) this.setState({ ready: true });
    } catch { /* the next sync catches up */ }
  }

  private broadcast(type: 'outbox' | 'confirmed') { this.channel?.postMessage({ type, from: tab }); }

  private async persist() {
    if (!this.idb) return;
    const saved: Saved = { v: 1, cursor: this.cursor, epoch: this.epoch, fullAt: this.fullAt, lists: toLists(this.confirmed) };
    try { await set(`ws:${this.userId}`, saved, this.idb); this.broadcast('confirmed'); } catch (err) { console.warn('[store] couldn’t save this device’s copy:', err); }
  }

  /** Remove everything this device keeps for the account (signing out). */
  async clear(): Promise<void> {
    this.close();
    if (!this.idb) return;
    const prefix = `op:${this.userId}:`;
    const keys = (await entries<string, unknown>(this.idb)).map(([k]) => k).filter((k) => typeof k === 'string' && k.startsWith(prefix));
    await delMany(keys, this.idb);
    await del(`ws:${this.userId}`, this.idb);
  }

  // ── changes ─────────────────────────────────────────────────────────────

  /** Make a change: shown at once, kept on this device, sent when possible. */
  dispatch(op: Op, opts: { preview?: Op[] } = {}): Stored {
    const at = new Date().toISOString();
    const entry: Stored = { op: { ...op, at }, at, seq: nextSeq(), ...(opts.preview ? { preview: opts.preview } : {}) };
    this.outbox.push(entry);
    this.recompute();
    if (this.idb) {
      set(`op:${this.userId}:${entry.seq}`, entry, this.idb).then(() => this.broadcast('outbox'), (err: unknown) => console.warn('[store] couldn’t keep a change on this device:', err));
    }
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
    try {
      const work = () => (kind === 'sync' ? this.pull() : this.flush());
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
      this.busy = false;
      const next = this.queued;
      this.queued = null;
      if (next) void this.request(next);
    }
  }

  private async pull(): Promise<void> {
    this.setState({ syncing: true });
    try {
      const stale = !this.fullAt || Date.now() - Date.parse(this.fullAt) > FULL_EVERY_MS;
      const q = this.cursor && this.epoch && !stale ? `?since=${encodeURIComponent(this.cursor)}&epoch=${this.epoch}` : '';
      const ws = await api<WorkingSet>(`/api/sync${q}`);
      this.confirmed = ws.full ? fromLists(ws) : merge(this.confirmed, ws);
      this.cursor = ws.cursor;
      this.epoch = ws.epoch;
      if (ws.full) this.fullAt = new Date().toISOString();
      this.backoff = 0;
      this.recompute();
      this.setState({ ready: true, offline: false, lastSyncAt: new Date().toISOString() });
      await this.persist();
      await this.flush();
    } finally {
      this.setState({ syncing: false });
    }
  }

  private async flush(): Promise<void> {
    for (;;) {
      if (this.idb) this.outbox = await this.readOutbox();
      const batch = this.outbox.filter((e) => !this.inflight.has(e.op.id)).slice(0, MAX_OPS_PER_REQUEST);
      if (!batch.length) return;
      for (const e of batch) this.inflight.add(e.op.id);
      let results: OpResult[];
      try {
        results = (await api<{ results: OpResult[] }>('/api/ops', { body: { ops: batch.map((e) => e.op) } })).results;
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
        } else stop = true;
      }
      const gone = new Set(done.map((e) => e.seq));
      this.outbox = this.outbox.filter((e) => !gone.has(e.seq));
      if (this.idb && done.length) await delMany(done.map((e) => `op:${this.userId}:${e.seq}`), this.idb).catch(() => undefined);
      this.recompute();
      await this.persist();
      this.broadcast('outbox');
      if (stop) { this.retryLater(); return; }
      this.backoff = 0;
      if (this.state.offline) this.setState({ offline: false });
    }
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
