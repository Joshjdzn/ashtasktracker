// Quick add, from anywhere: q (or n) on a keyboard, the + button on a phone.
// Type the way you'd say it: "call @Sam tomorrow 3pm #home". What's
// understood shows as chips you can remove (the words go back in the title).
// Enter saves and stays open for the next one. Paste a list, or press
// Shift+Enter, and it becomes bulk capture: every line a task, nested as
// typed, with "apply to all".
//
// It starts from where you are: added from Today it's for today, from a
// project it's in that project, from a person it involves them. Those show as
// chips too, and come off with one tap.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlarmClock, AtSign, CalendarClock, CalendarDays, CornerDownLeft, Flag, Folder, Gauge, Hash, Hourglass, ListPlus, MessageCircle, Plus, Sofa, Timer, Undo2, X,
} from 'lucide-react';
import { CHANNEL_LABEL, ROLE_LABEL, type Ref, type TaskChanges } from '../../../shared/tasks/model';
import { type CaptureContext, type CaptureToken, type ParsedCapture, type Span, parseCapture } from '../../../shared/capture/parse';
import { parseBulk, MAX_BULK_LINES } from '../../../shared/capture/bulk';
import { searchScore } from '../../../shared/search/fuzzy';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { captureNames } from '../store/select';
import { minutesLabel, whenInline, whenLabel } from '../format';
import { useOpenTask } from './TaskRow';
import { Button } from './ui';

/** Where you are adding from: defaults for new tasks, and how to say them. */
export interface CaptureScope { defaults: TaskChanges; label: string; icon?: ReactNode }

/** open(scope, text): text with line breaks opens bulk capture; a single line prefills the box. */
interface QuickAddApi { open: (scope?: CaptureScope | null, text?: string) => void; setScope: (s: CaptureScope | null) => void }
const QuickAddCtx = createContext<QuickAddApi>({ open: () => undefined, setScope: () => undefined });
export const useQuickAdd = () => useContext(QuickAddCtx);

/** A page says what adding from it means (Today → today, a project → that project). */
export function useCaptureScope(scope: CaptureScope | null) {
  const { setScope } = useQuickAdd();
  // pages build the scope each render; it only counts as new when what it says changes.
  // Set before paint, so a q pressed the moment the page appears already knows it.
  const latest = useRef(scope);
  latest.current = scope;
  const key = JSON.stringify(scope?.defaults ?? null) + (scope?.label ?? '');
  useLayoutEffect(() => {
    setScope(latest.current);
    return () => setScope(null);
  }, [key, setScope]);
}

export function QuickAddProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // where you are: read when quick add opens, so it's never a render behind
  const pageScope = useRef<CaptureScope | null>(null);
  const [scope, setScope] = useState<CaptureScope | null>(null);
  const [initial, setInitial] = useState<string | null>(null);
  const api = useMemo<QuickAddApi>(() => ({
    open: (s, text) => { setScope(s === undefined ? pageScope.current : s); setInitial(text ?? null); setOpen(true); },
    setScope: (s) => { pageScope.current = s; },
  }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || open) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (document.querySelector('dialog[open], .popover, .sheet-wrap')) return;
      if (e.key === 'q' || e.key === 'n') { e.preventDefault(); api.open(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api, open]);
  return (
    <QuickAddCtx.Provider value={api}>
      {children}
      {open && <QuickAddDialog scope={scope} initial={initial} onClose={() => setOpen(false)} />}
    </QuickAddCtx.Provider>
  );
}

// ── the dialog ────────────────────────────────────────────────────────────

export interface Added { ref: Ref; opId: string; title: string; where: string }

function QuickAddDialog({ scope, initial, onClose }: { scope: CaptureScope | null; initial: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [bulk, setBulk] = useState<string | null>(initial && initial.includes('\n') ? initial : null);
  const [added, setAdded] = useState<Added[]>([]);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className="dialog capture-dialog" aria-label="Add a task" onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="capture-body">
        {bulk === null
          ? <CaptureBox scope={scope} autoFocus initialText={initial && !initial.includes('\n') ? initial : ''} onAdded={(a) => setAdded((l) => [a, ...l].slice(0, 6))} onBulk={setBulk} onEscape={onClose} />
          : <BulkCapture scope={scope} initial={bulk} onDone={(n) => { setBulk(null); if (n) setAdded((l) => [{ ref: 'k:bulk' as Ref, opId: '', title: `${n} tasks`, where: scope?.label ?? 'your list' }, ...l].slice(0, 6)); }} />}
        {added.length > 0 && bulk === null && <AddedList items={added} onUndo={(a) => setAdded((l) => l.filter((x) => x !== a))} />}
        <div className="capture-hints">
          <span><kbd>Enter</kbd> add</span><span><kbd>⇧ Enter</kbd> several</span><span><kbd>Esc</kbd> close</span>
          <span className="hide-phone">Try <b>by fri</b>, <b>tomorrow 3pm</b>, <b>#tag</b>, <b>+project</b>, <b>@person</b>, <b>!high</b>, <b>~30m</b></span>
        </div>
      </div>
    </dialog>
  );
}

function AddedList({ items, onUndo }: { items: Added[]; onUndo: (a: Added) => void }) {
  const act = useActions();
  const open = useOpenTask();
  return (
    <ul className="added">
      {items.map((a, i) => (
        <li key={`${a.opId}${i}`}>
          <span className="added-title">{a.title}</span><span className="dim">→ {a.where}</span>
          {a.opId && <button className="link small" onClick={() => open(a.ref)}>Open</button>}
          {a.opId && <button className="link small" onClick={() => { act.undo(a.opId); onUndo(a); }}><Undo2 aria-hidden className="ic-sm" />Undo</button>}
        </li>
      ))}
    </ul>
  );
}

/**
 * What "where you are" adds to a line. A date from the page (Today, a day in
 * Upcoming) only fills in for a line that says no date of its own: "renew the
 * passport by fri", added from Today, is due Friday, not also for today.
 */
export function scopeFor(scope: CaptureScope | null, p: ParsedCapture): TaskChanges {
  if (!scope) return {};
  const { scheduledDate, ...rest } = scope.defaults;
  return p.scheduled || p.deadline || p.available || p.someday || scheduledDate === undefined ? rest : { ...rest, scheduledDate };
}

// ── one line ──────────────────────────────────────────────────────────────

type Ignored = Span & { text: string };

function useCaptureCtx(): CaptureContext {
  const day = useDay();
  const data = useData();
  const names = captureNames(data);
  return useMemo(() => ({ today: day.today, now: day.time, weekStart: day.weekStart, ...names }), [day.today, day.time, day.weekStart, names]);
}

/** A chip for something understood. */
function tokenChip(t: CaptureToken, p: ParsedCapture, today: string): { icon: ReactNode; label: string; tone?: string } {
  switch (t.kind) {
    case 'scheduled': return { icon: <CalendarDays aria-hidden />, label: p.scheduled ? whenLabel(p.scheduled.date, p.scheduled.time, today) : t.text, tone: 'cyan' };
    case 'deadline': return { icon: <Flag aria-hidden />, label: p.deadline ? `Due ${whenInline(p.deadline.date, p.deadline.time, today)}` : t.text, tone: 'yellow' };
    case 'available': return { icon: <AlarmClock aria-hidden />, label: p.available ? `From ${whenLabel(p.available.date, p.available.time, today)}` : t.text };
    case 'followUp': return { icon: <CalendarClock aria-hidden />, label: p.followUp ? `Follow up ${whenInline(p.followUp.date, null, today)}` : t.text, tone: 'cyan' };
    case 'tag': return { icon: <Hash aria-hidden />, label: t.text.replace(/^#/, ''), tone: 'tag' };
    case 'project': return { icon: <Folder aria-hidden />, label: `${p.project?.name ?? t.text}${p.project && p.project.id == null ? ' (new project)' : ''}` };
    case 'area': return { icon: <i className="dot" aria-hidden />, label: `${p.area?.name ?? t.text}${p.area && p.area.id == null ? ' (new area)' : ''}` };
    case 'person': {
      const name = t.text.replace(/^@"?|"$/g, '');
      const who = p.people.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? p.people[0];
      return { icon: <AtSign aria-hidden />, label: `${who?.name ?? name}${who && who.id == null ? ' (new)' : ''} · ${who ? ROLE_LABEL[who.role].toLowerCase() : 'with'}`, tone: 'pink' };
    }
    case 'priority': return { icon: <Gauge aria-hidden />, label: p.priority === 'urgent' ? 'Urgent' : p.priority === 'high' ? 'High priority' : p.priority === 'low' ? 'Low priority' : 'Normal', tone: p.priority === 'urgent' ? 'red' : '' };
    case 'necessity': return { icon: <Gauge aria-hidden />, label: p.necessity === 'must' ? 'Must do' : 'Optional' };
    case 'estimate': return { icon: <Timer aria-hidden />, label: p.estimateMin ? `about ${minutesLabel(p.estimateMin)}` : t.text };
    case 'duration': return { icon: <Timer aria-hidden />, label: p.durationMin ? `for ${minutesLabel(p.durationMin)}` : t.text };
    case 'channel': return { icon: <MessageCircle aria-hidden />, label: p.channel ? `via ${CHANNEL_LABEL[p.channel]}` : t.text, tone: 'pink' };
    case 'someday': return { icon: <Sofa aria-hidden />, label: 'Someday' };
  }
}

/** The token being typed at the caret (+proj, ^area, @person, #tag), for suggestions. */
function tokenAtCaret(text: string, caret: number): { sigil: string; partial: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)([+^@#])("?)([^\s"]*)$/.exec(before);
  if (!m) return null;
  return { sigil: m[2]!, partial: m[4]!, start: before.length - m[2]!.length - m[3]!.length - m[4]!.length };
}

export function CaptureBox({ scope, autoFocus, onAdded, onBulk, onEscape, compact, placeholder, initialText = '' }: {
  scope: CaptureScope | null; autoFocus?: boolean; onAdded?: (a: Added) => void; onBulk?: (text: string) => void; onEscape?: () => void; compact?: boolean; placeholder?: string; initialText?: string;
}) {
  const ctx = useCaptureCtx();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const quick = useQuickAdd();
  // inline boxes hand a pasted list to the dialog's bulk mode, keeping where you are
  const toBulk = onBulk ?? ((t: string) => { quick.open(scope, t); setText(''); });
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initialText);
  const [ignored, setIgnored] = useState<Ignored[]>([]);
  const [useScope, setUseScope] = useState(true);
  const [caret, setCaret] = useState(0);
  const [hi, setHi] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);

  // a removed chip stays removed while its words are still there
  const live = useMemo(() => ignored.filter((s) => text.slice(s.start, s.end) === s.text), [ignored, text]);
  const parsed = useMemo(() => parseCapture(text, ctx, { ignore: live }), [text, ctx, live]);
  const defaults = useScope ? scopeFor(scope, parsed) : {};

  const tok = tokenAtCaret(text, caret);
  const sigil = tok?.sigil, partial = tok?.partial;
  const suggestions = useMemo(() => {
    if (sigil === undefined || partial === undefined) return [];
    const pool = sigil === '+' ? ctx.projects.map((p) => p.name) : sigil === '^' ? ctx.areas.map((a) => a.name) : sigil === '@' ? ctx.people.map((p) => p.name) : data.tags;
    const q = partial.toLowerCase();
    const list = q ? pool.map((n) => ({ n, s: n.toLowerCase().startsWith(q) ? 2 : searchScore(n, q) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.n) : pool;
    return list.filter((n) => n.toLowerCase() !== q).slice(0, 6);
  }, [sigil, partial, ctx, data.tags]);

  const accept = (name: string) => {
    if (!tok) return;
    const needsQuotes = /\s/.test(name) && tok.sigil !== '#';
    const insert = `${tok.sigil}${needsQuotes ? `"${name}"` : name} `;
    const next = text.slice(0, tok.start) + insert + text.slice(caret).replace(/^\S*\s?/, '');
    setText(next);
    const pos = tok.start + insert.length;
    requestAnimationFrame(() => { input.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  const save = () => {
    if (!parsed.title.trim()) { setFlash('Give it a few words of title, too.'); return; }
    const { ref, opId } = act.capture(parsed, defaults);
    const placeOf = () => {
      if (parsed.project) return parsed.project.name;
      if (defaults.projectId != null) return find(data, data.projects, defaults.projectId)?.name ?? 'the project';
      if (parsed.scheduled) return whenLabel(parsed.scheduled.date, parsed.scheduled.time, day.today);
      if (defaults.scheduledDate) return whenLabel(defaults.scheduledDate, null, day.today);
      if (parsed.deadline || parsed.area || defaults.areaId != null || parsed.people.length || defaults.people?.length) return 'your list';
      if (parsed.someday) return 'Someday';
      return 'Inbox';
    };
    onAdded?.({ ref, opId, title: parsed.title, where: placeOf() });
    setText('');
    setIgnored([]);
    setFlash(null);
  };

  return (
    <div className={`capture ${compact ? 'compact' : ''}`}>
      <div className="capture-field">
        <ListPlus className="capture-ic" aria-hidden />
        <input
          ref={input} className="capture-input" value={text} aria-label="New task"
          placeholder={placeholder ?? 'Add a task… e.g. “call @Sam tomorrow 3pm #home”'}
          autoComplete="off" spellCheck enterKeyHint="done"
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); setHi(0); setFlash(null); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text');
            if (/\n/.test(t.trim())) { e.preventDefault(); toBulk((text ? `${text}\n` : '') + t); }
          }}
          onKeyDown={(e) => {
            if (suggestions.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length); return; }
            if (suggestions.length && (e.key === 'Tab' || (e.key === 'Enter' && tok && tok.partial))) { e.preventDefault(); accept(suggestions[Math.min(hi, suggestions.length - 1)]!); return; }
            if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); toBulk(`${text}\n`); return; }
            if (e.key === 'Enter') { e.preventDefault(); save(); return; }
            if (e.key === 'Escape' && onEscape) { e.preventDefault(); if (text) { setText(''); setIgnored([]); } else onEscape(); }
          }}
        />
        <button className="capture-go" onClick={save} disabled={!text.trim()} aria-label="Add the task"><CornerDownLeft aria-hidden /></button>
      </div>
      {suggestions.length > 0 && (
        <div className="suggest" role="listbox" aria-label="Suggestions">
          {suggestions.map((n, i) => (
            <button key={n} role="option" aria-selected={i === hi} className={i === hi ? 'active' : ''} onPointerDown={(e) => { e.preventDefault(); accept(n); }}>
              <span className="sig">{tok!.sigil}</span>{n}
            </button>
          ))}
        </div>
      )}
      {(parsed.tokens.length > 0 || (scope && (!compact || text)) || parsed.waiting) && (
        <div className="capture-chips" aria-label="Understood">
          {scope && (!compact || text) && <ScopeChip scope={scope} on={useScope} set={setUseScope} overridden={useScope && scope.defaults.scheduledDate !== undefined && scopeFor(scope, parsed).scheduledDate === undefined} />}
          {parsed.tokens.map((t) => {
            const c = tokenChip(t, parsed, day.today);
            return (
              <button key={`${t.kind}${t.start}`} className={`cchip ${c.tone ?? ''}`} title={`From “${t.text}”: tap to keep the words in the title instead`}
                onClick={() => setIgnored((l) => [...l, { start: t.start, end: t.end, text: text.slice(t.start, t.end) }])}
                aria-label={`${c.label}, from “${t.text}”. Remove`}>
                {c.icon}{c.label}<X aria-hidden />
              </button>
            );
          })}
          {parsed.waiting && <span className="cchip lavender"><Hourglass aria-hidden />Waiting</span>}
        </div>
      )}
      {text.trim() && parsed.title !== text.trim() && <div className="capture-title-preview"><span className="dim">Title:</span> {parsed.title || <i className="dim">add a few words</i>}</div>}
      {flash && <div className="capture-flash" role="alert">{flash}</div>}
    </div>
  );
}

/** Where you're adding from, as a chip: tap to leave it off, tap again to put it back. */
function ScopeChip({ scope, on, set, overridden }: { scope: CaptureScope; on: boolean; set: (v: boolean) => void; overridden?: boolean }) {
  if (!on) return <button className="cchip off" onClick={() => set(true)} aria-label={`Add to ${scope.label}`}><Plus aria-hidden />{scope.label}</button>;
  return (
    <button className={`cchip scope ${overridden ? 'muted' : ''}`} onClick={() => set(false)} aria-label={`Don’t add to ${scope.label}`}
      title={overridden ? 'This line has its own date, so it isn’t also put on this day' : undefined}>
      {scope.icon}{scope.label}{overridden ? ' (has its own date)' : ''}<X aria-hidden />
    </button>
  );
}

// ── many lines ────────────────────────────────────────────────────────────

function BulkCapture({ scope, initial, onDone }: { scope: CaptureScope | null; initial: string; onDone: (count: number) => void }) {
  const ctx = useCaptureCtx();
  const day = useDay();
  const act = useActions();
  const [text, setText] = useState(initial);
  const [shared, setShared] = useState('');
  // pasting a list is usually planning: a date from the page starts off (one tap turns it on)
  const [useScope, setUseScope] = useState(!scope || scope.defaults.scheduledDate === undefined);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const result = useMemo(() => parseBulk(text, shared, ctx), [text, shared, ctx]);
  const tasks = result.items.filter((i) => !(((scope?.defaults.projectId != null && useScope) || result.shared.project) && i.line.heading));
  const add = useCallback(() => {
    if (!result.items.length) return;
    const { count } = act.captureMany(result.items, useScope && scope ? scope.defaults : {}, result.shared);
    onDone(count);
  }, [act, result.items, result.shared, scope, useScope, onDone]);
  const inProject = (scope?.defaults.projectId != null && useScope) || !!result.shared.project;

  return (
    <div className="bulk">
      <div className="bulk-head">
        <b>Add several</b><span className="dim">One task per line. Indent (or end a line with “:”) to nest. Each line understands dates, #tags, @people.</span>
      </div>
      <textarea
        ref={area} className="bulk-text" value={text} aria-label="Tasks, one per line" rows={7}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); }
          if (e.key === 'Tab') {
            e.preventDefault();
            const el = e.currentTarget, s = el.selectionStart, lineStart = el.value.lastIndexOf('\n', s - 1) + 1;
            const v = e.shiftKey ? el.value.slice(0, lineStart) + el.value.slice(lineStart).replace(/^ {1,2}/, '') : `${el.value.slice(0, lineStart)}  ${el.value.slice(lineStart)}`;
            setText(v);
            requestAnimationFrame(() => el.setSelectionRange(s + (e.shiftKey ? -2 : 2), s + (e.shiftKey ? -2 : 2)));
          }
        }}
      />
      <label className="bulk-shared">
        <span>Apply to all</span>
        <input className="input" value={shared} onChange={(e) => setShared(e.target.value)} placeholder="e.g. +Move apartment #packing by sat" aria-label="Apply to all" />
      </label>
      {(scope || result.shared.tokens.length > 0) && (
        <div className="capture-chips">
          {scope && <ScopeChip scope={scope} on={useScope} set={setUseScope} />}
          {result.shared.tokens.map((t) => { const c = tokenChip(t, result.shared, day.today); return <span key={`${t.kind}${t.start}`} className={`cchip ${c.tone ?? ''}`}>{c.icon}{c.label}</span>; })}
        </div>
      )}
      <ol className="bulk-preview" aria-label="Preview">
        {result.items.map((it, i) => (
          <li key={i} style={{ paddingLeft: Math.min(it.line.depth, 4) * 18 + (it.parent !== null && !it.line.depth ? 18 : 0) }} className={it.line.heading ? 'heading' : ''}>
            <span className="bp-title">{it.line.heading && inProject ? <span className="dim">Section: </span> : null}{it.parsed.title || <i className="dim">(no title)</i>}</span>
            <span className="bp-meta">
              {it.parsed.scheduled && <span className="mchip cyan"><CalendarDays aria-hidden />{whenLabel(it.parsed.scheduled.date, it.parsed.scheduled.time, day.today)}</span>}
              {it.parsed.deadline && <span className="mchip yellow"><Flag aria-hidden />Due {whenInline(it.parsed.deadline.date, it.parsed.deadline.time, day.today)}</span>}
              {it.parsed.project && <span className="mchip plain"><Folder aria-hidden />{it.parsed.project.name}</span>}
              {it.parsed.tags.map((t) => <span key={t} className="mchip tag">#{t}</span>)}
              {it.parsed.people.map((p) => <span key={p.name} className="mchip pink"><AtSign aria-hidden />{p.name}</span>)}
            </span>
          </li>
        ))}
      </ol>
      {result.truncated && <p className="note warn">Only the first {MAX_BULK_LINES} lines are added at once.</p>}
      <div className="form-actions">
        <Button variant="primary" onClick={add} disabled={!tasks.length}>{tasks.length ? `Add ${tasks.length} task${tasks.length === 1 ? '' : 's'}` : 'Add'}</Button>
        <Button variant="ghost" onClick={() => onDone(0)}>Back to one at a time</Button>
        <span className="dim small hide-phone"><kbd>⌘ Enter</kbd> adds them all</span>
      </div>
    </div>
  );
}

