// A small panel anchored to the control that opened it (desktop), or a bottom
// sheet within thumb reach (phone). Escape or a tap outside closes it, and
// focus goes back to where it came from. Pickers, date panels and menus use it.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const PHONE = '(max-width: 760px)';
export const isPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE).matches;

export function usePhone(): boolean {
  const [phone, setPhone] = useState(isPhone);
  useEffect(() => {
    const m = window.matchMedia(PHONE);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

export function Popover({ anchor, open, onClose, label, width = 320, children }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; label: string; width?: number; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || phone) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      if (!a) return;
      const vw = window.innerWidth, vh = window.innerHeight;
      const h = ref.current?.offsetHeight ?? 300;
      const below = vh - a.bottom - 12, above = a.top - 12;
      const top = below >= Math.min(h, 360) || below >= above ? a.bottom + 6 : Math.max(12, a.top - 6 - Math.min(h, above));
      const left = Math.min(Math.max(12, a.left), vw - width - 12);
      setPos({ top, left, maxHeight: Math.max(200, (top > a.top ? below : above) - 6) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, phone, anchor, width]);

  useEffect(() => {
    if (!open) return;
    const back = anchor.current;
    const el = ref.current;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); } };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, [data-autofocus], button');
    if (!isPhone() || first?.tagName !== 'INPUT') first?.focus();
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      if (back && document.activeElement && el?.contains(document.activeElement)) back.focus();
    };
  }, [open, onClose, anchor]);

  if (!open) return null;
  const host = anchor.current?.closest('dialog') ?? document.body;
  // React passes a portal's events up to its owner's ancestors: a pick here must not also click (or long-press) the
  // row or card the popover belongs to
  const contain = { onClick: (e: React.MouseEvent) => e.stopPropagation(), onPointerDown: (e: React.PointerEvent) => e.stopPropagation() };
  return createPortal(
    phone ? (
      <div className="sheet-wrap" onClick={contain.onClick} onPointerDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}>
        <div ref={ref} className="sheet" role="dialog" aria-label={label}>
          <div className="sheet-grip" aria-hidden />
          {children}
        </div>
      </div>
    ) : (
      <div ref={ref} className="popover" role="dialog" aria-label={label} {...contain}
        style={{ width, top: pos?.top ?? -9999, left: pos?.left ?? -9999, maxHeight: pos?.maxHeight }}>
        {children}
      </div>
    ),
    host,
  );
}

/** A button that opens a popover: the common case, in one line. */
export function usePopover() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return { anchor, open, show: () => setOpen(true), hide: () => setOpen(false), toggle: () => setOpen((o) => !o) };
}

/** A list of actions in a popover. */
export function Menu({ items, close }: { items: ({ label: string; icon?: ReactNode; run: () => void; danger?: boolean; hint?: string; keepOpen?: boolean } | null)[]; close: () => void }) {
  return (
    <div className="menu" role="menu">
      {items.map((it, i) => it ? (
        <button key={i} role="menuitem" className={`menu-item ${it.danger ? 'danger' : ''}`} onClick={() => { if (!it.keepOpen) close(); it.run(); }}>
          {it.icon}<span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
        </button>
      ) : <hr key={i} />)}
    </div>
  );
}
