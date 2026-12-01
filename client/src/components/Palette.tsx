// Search and go, from anywhere: ⌘K (or /). It searches this device's copy as
// you type (typos forgiven), then the server for older and finished tasks.
// A query in the filter language ("#errands due:week") offers to open it as a list.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, CornerDownLeft, Filter, Folder, ListPlus, Search, User, NotebookPen } from 'lucide-react';
import type { Area, Person, Project, Task } from '../../../shared/tasks/model';
import { searchScore } from '../../../shared/search/fuzzy';
import { TERMINAL } from '../../../shared/tasks/model';
import { api } from '../api';
import { useData } from '../store/react';
import { areaList, liveTasks, noteList, peopleList, projectList, viewList } from '../store/select';
import { find } from '../store/local';
import { NAV_META } from './Shell';
import { useQuickAdd } from './QuickAdd';

const Ctx = createContext<() => void>(() => undefined);
export const useOpenPalette = () => useContext(Ctx);

export function PaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !document.querySelector('dialog[open]')) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Ctx.Provider value={() => setOpen(true)}>
      {children}
      {open && <Palette onClose={() => setOpen(false)} />}
    </Ctx.Provider>
  );
}

interface Hit { id: string; kind: 'page' | 'task' | 'project' | 'area' | 'person' | 'view' | 'filter' | 'new' | 'note'; label: string; hint?: string; done?: boolean; go: () => void; score: number }

function Palette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const nav = useNavigate();
  const data = useData();
  const quick = useQuickAdd();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => { const t = window.setTimeout(() => setDebounced(q.trim()), 250); return () => window.clearTimeout(t); }, [q]);

  const go = useMemo(() => (fn: () => unknown) => () => { onClose(); void fn(); }, [onClose]);

  const local = useMemo((): Hit[] => {
    const openTask = (t: Task) => go(() => nav({ pathname: '/tasks', search: `?task=${String(t.id)}` }));
    const needle = q.trim();
    const hits: Hit[] = [];
    const pages = Object.entries(NAV_META).map(([key, m]) => ({ key, ...m }));
    for (const p of pages) {
      const s = needle ? searchScore(p.label, needle) : 0.5;
      if (s > 0) hits.push({ id: `page:${p.key}`, kind: 'page', label: p.label, hint: 'Go to', go: go(() => nav(p.to)), score: s * 0.9 });
    }
    if (!needle) return hits.slice(0, 9);
    for (const t of liveTasks(data)) {
      const s = Math.max(searchScore(t.title, needle), searchScore(t.description, needle) * 0.6, ...t.checklist.map((c) => searchScore(c.text, needle) * 0.5));
      if (s > 0) hits.push({ id: `task:${String(t.id)}`, kind: 'task', label: t.title, done: TERMINAL.has(t.status), go: openTask(t), score: s - (TERMINAL.has(t.status) ? 0.3 : 0) });
    }
    const named = <T extends Project | Area | Person>(list: T[], kind: 'project' | 'area' | 'person', to: (x: T) => string) => {
      for (const x of list) { const s = searchScore(x.name, needle); if (s > 0) hits.push({ id: `${kind}:${String(x.id)}`, kind, label: x.name, go: go(() => nav(to(x))), score: s + 0.05 }); }
    };
    named(projectList(data), 'project', (p) => `/projects/${String(p.id)}`);
    named(areaList(data), 'area', (a) => `/areas/${String(a.id)}`);
    named(peopleList(data).filter((p) => !p.isSelf), 'person', (p) => `/people/${String(p.id)}`);
    for (const v of viewList(data)) { const s = searchScore(v.name, needle); if (s > 0) hits.push({ id: `view:${String(v.id)}`, kind: 'view', label: v.name, hint: 'View', go: go(() => nav(`/views/${String(v.id)}`)), score: s }); }
    // notes: found on the device, opened where they live (the person, the project, or the task)
    for (const n of noteList(data)) {
      const s = searchScore(n.body, needle);
      if (s <= 0) continue;
      const person = n.personId != null ? find(data, data.people, n.personId) : undefined;
      const project = n.projectId != null ? find(data, data.projects, n.projectId) : undefined;
      const task = n.taskId != null ? find(data, data.tasks, n.taskId) : undefined;
      const to = person ? `/people/${String(person.id)}` : project ? `/projects/${String(project.id)}` : null;
      hits.push({ id: `note:${String(n.id)}`, kind: 'note', label: n.body.length > 90 ? `${n.body.slice(0, 88)}…` : n.body, hint: `Note${person ? ` · ${person.name}` : project ? ` · ${project.name}` : ''}`,
        go: to ? go(() => nav(to)) : task ? openTask(task) : go(() => undefined), score: s * 0.85 });
    }
    hits.sort((a, b) => b.score - a.score);
    const top = hits.slice(0, 14);
    if (/[:#@!]/.test(needle)) top.unshift({ id: 'filter', kind: 'filter', label: `Show every task matching “${needle}”`, go: go(() => nav(`/tasks?q=${encodeURIComponent(needle)}`)), score: 9 });
    top.push({ id: 'new', kind: 'new', label: `New task: “${needle}”`, go: go(() => quick.open(undefined, needle)), score: 0 });
    return top;
  }, [q, data, go, nav, quick]);

  const remote = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api<{ tasks: Task[] }>(`/api/search?q=${encodeURIComponent(debounced)}`),
    enabled: debounced.length >= 2 && navigator.onLine,
    staleTime: 30_000,
  });
  const extra: Hit[] = (remote.data?.tasks ?? [])
    .filter((t) => !local.some((h) => h.id === `task:${String(t.id)}`))
    .slice(0, 8)
    .map((t) => ({ id: `rtask:${String(t.id)}`, kind: 'task', label: t.title, hint: t.completedAt ? 'Finished' : undefined, done: !!t.completedAt, go: go(() => nav(`/archive?view=done&task=${String(t.id)}`)), score: 0 }));
  const all = [...local, ...extra];

  const icon = (h: Hit) => {
    switch (h.kind) {
      case 'page': return <ArrowRight aria-hidden />;
      case 'task': return h.done ? <Check aria-hidden /> : <span className="ring-ic" aria-hidden />;
      case 'project': return <Folder aria-hidden />;
      case 'area': return <i className="dot" aria-hidden />;
      case 'person': return <User aria-hidden />;
      case 'view': case 'filter': return <Filter aria-hidden />;
      case 'new': return <ListPlus aria-hidden />;
      case 'note': return <NotebookPen aria-hidden />;
    }
  };

  return (
    <dialog ref={ref} className="dialog palette" aria-label="Search" onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette-field">
        <Search aria-hidden />
        <input
          autoFocus value={q} placeholder="Search tasks, projects, people… or go to a page" aria-label="Search" spellCheck={false}
          onChange={(e) => { setQ(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(all.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); all[active]?.go(); }
          }}
        />
        <kbd className="hide-phone">Esc</kbd>
      </div>
      <div className="palette-list" role="listbox">
        {all.map((h, i) => (
          <button key={h.id} role="option" aria-selected={i === active} className={`phit ${i === active ? 'active' : ''} ${h.done ? 'done' : ''}`} onMouseEnter={() => setActive(i)} onClick={h.go}>
            <span className="phit-ic">{icon(h)}</span>
            <span className="phit-label">{h.label}</span>
            {h.hint && <span className="phit-hint">{h.hint}</span>}
            {i === active && <CornerDownLeft className="phit-enter" aria-hidden />}
          </button>
        ))}
        {debounced.length >= 2 && remote.isFetching && <div className="pick-empty">Looking further back…</div>}
        {q.trim() && !all.length && <div className="pick-empty">Nothing found.</div>}
      </div>
    </dialog>
  );
}
