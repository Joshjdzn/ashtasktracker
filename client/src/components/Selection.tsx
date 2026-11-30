// Selecting several tasks to change at once: ⌘/Ctrl-click or x on desktop,
// a long press on a phone, Shift-click for a range. The bulk bar appears while
// anything is selected; Escape or changing page clears it.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

interface Selection {
  ids: Set<string>;
  has: (id: string) => boolean;
  toggle: (id: string) => void;
  range: (to: string) => void;
  clear: () => void;
  set: (ids: string[]) => void;
}

const Ctx = createContext<Selection | null>(null);

/** The rows on screen, in order (for ranges and j/k). */
export const visibleRows = () => [...document.querySelectorAll<HTMLElement>('[data-task-row]')];

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const loc = useLocation();
  useEffect(() => { setIds(new Set()); }, [loc.pathname]);
  useEffect(() => {
    if (!ids.size) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.popover, .sheet, dialog[open]')) setIds(new Set()); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ids]);

  const toggle = useCallback((id: string) => {
    setAnchor(id);
    setIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }, []);
  const range = useCallback((to: string) => {
    const order = visibleRows().map((r) => r.dataset.taskRow!);
    const a = anchor ? order.indexOf(anchor) : -1, b = order.indexOf(to);
    if (a < 0 || b < 0) { toggle(to); return; }
    const [lo, hi] = a < b ? [a, b] : [b, a];
    setIds((s) => new Set([...s, ...order.slice(lo, hi + 1)]));
  }, [anchor, toggle]);
  const value = useMemo<Selection>(() => ({
    ids, has: (id) => ids.has(id), toggle, range, clear: () => setIds(new Set()), set: (list) => setIds(new Set(list)),
  }), [ids, toggle, range]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelection(): Selection {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSelection outside its provider');
  return s;
}
