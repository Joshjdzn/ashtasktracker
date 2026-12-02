// Choosing from a list you can type to narrow, with the arrow keys and Enter,
// and making a new one from what you typed when nothing fits. Projects, areas,
// tags and people all use it.

import { useMemo, useState, type ReactNode } from 'react';
import { Check, Plus } from 'lucide-react';
import { scorer } from '../../../shared/search/fuzzy';

export interface PickOption { id: string; label: string; hint?: string; icon?: ReactNode; group?: string }

export function Picker({ options, selected, onPick, onCreate, createLabel, placeholder, empty = 'Nothing matches.', multi }: {
  options: PickOption[];
  selected?: Set<string>;
  onPick: (id: string) => void;
  onCreate?: (text: string) => void;
  createLabel?: (text: string) => string;
  placeholder: string;
  empty?: string;
  multi?: boolean;
}) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const shown = useMemo(() => {
    const needle = q.trim();
    if (!needle) return options;
    const score = scorer(needle);
    return options.map((o) => ({ o, s: score(o.label) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.o);
  }, [options, q]);
  const exact = options.some((o) => o.label.toLowerCase() === q.trim().toLowerCase());
  const canCreate = !!onCreate && q.trim().length > 0 && !exact;
  const count = shown.length + (canCreate ? 1 : 0);

  const choose = (i: number) => {
    if (i < shown.length) { onPick(shown[i]!.id); if (multi) setQ(''); }
    else if (canCreate) { onCreate!(q.trim()); setQ(''); }
  };

  let lastGroup: string | undefined;
  return (
    <div className="picker">
      <input
        className="input" value={q} placeholder={placeholder} aria-label={placeholder} autoComplete="off" spellCheck={false}
        onChange={(e) => { setQ(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(count - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); if (count) choose(Math.min(active, count - 1)); }
        }}
      />
      <div className="pick-list" role="listbox" aria-multiselectable={multi || undefined}>
        {shown.map((o, i) => {
          const head = o.group && o.group !== lastGroup ? o.group : null;
          lastGroup = o.group;
          const on = selected?.has(o.id) ?? false;
          return (
            <div key={o.id}>
              {head && <div className="pick-group">{head}</div>}
              <button role="option" aria-selected={on} className={`pick ${i === active ? 'active' : ''} ${on ? 'on' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
                {o.icon}<span className="pl">{o.label}</span>{o.hint && <span className="ph">{o.hint}</span>}{on && <Check className="tick" aria-hidden />}
              </button>
            </div>
          );
        })}
        {canCreate && (
          <button className={`pick create ${active === shown.length ? 'active' : ''}`} onMouseEnter={() => setActive(shown.length)} onClick={() => choose(shown.length)}>
            <Plus aria-hidden /><span className="pl">{createLabel ? createLabel(q.trim()) : `Add “${q.trim()}”`}</span>
          </button>
        )}
        {!count && <div className="pick-empty">{empty}</div>}
      </div>
    </div>
  );
}
