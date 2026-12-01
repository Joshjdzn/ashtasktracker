// A project's Board: its tasks in columns (sections, status, priority, who
// it's with, or one of your choice fields). Moving a card is an ordinary
// change to the task (its section, its status...), so the List and the
// Timeline show it at once, and one Undo takes it back.
//
// Three ways to move a card, all one step:
//   · drag it (a mouse or a pen);
//   · its Move menu: to any column, up or down (a phone, or anyone);
//   · the keyboard: Alt+← → to another column, Alt+↑ ↓ within one,
//     announced to screen readers.
// Several selected cards (⌘/Ctrl-click, or a long press) move together.

import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, ArrowRightLeft, Check, Diamond, Flag, Hourglass, Link2, Plus } from 'lucide-react';
import { type GroupBy, type Project, type Ref, type Task, type TaskChanges, TERMINAL } from '../../../shared/tasks/model';
import { groupsOf } from '../../../shared/tasks/filter';
import { changesForMove, fixedColumns, rankAt } from '../../../shared/tasks/board';
import { derive } from '../../../shared/tasks/state';
import { ranksBetween } from '../../../shared/rank';
import { formatValue } from '../../../shared/fields';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay, useFilterCtx } from '../store/react';
import { fieldList, taskById } from '../store/select';
import { dayInline } from '../format';
import { Menu, Popover, usePopover } from './Popover';
import { useSelection } from './Selection';
import { useOpenTask } from './TaskRow';

interface Column { key: string; label: string; cards: Task[] }

const quote = (s: string) => `“${s}”`;

export function Board({ p, tasks, groupBy, cardFields = [], showDone = false }: { p: Project; tasks: Task[]; groupBy: GroupBy; cardFields?: Ref[]; showDone?: boolean }) {
  const ctx = useFilterCtx();
  const act = useActions();
  const data = useData();
  const sel = useSelection();
  const [drag, setDrag] = useState<{ ids: string[]; from: string } | null>(null);
  const [drop, setDrop] = useState<{ col: string; index: number } | null>(null);
  const [said, setSaid] = useState('');

  const columns: Column[] = useMemo(() => {
    const visible = tasks.filter((t) => groupBy === 'status' || showDone || !TERMINAL.has(t.status));
    const sorted = [...visible].sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
    const cols = new Map<string, Column>(fixedColumns(groupBy, { fields: ctx.fields, sections: p.sections }).map((c) => [c.key, { ...c, cards: [] }]));
    for (const t of sorted) {
      for (const g of groupsOf(t, groupBy, ctx)) {
        // a section from before (or a choice since removed) still gets its column, so nothing hides
        if (!cols.has(g.key)) cols.set(g.key, { ...g, cards: [] });
        cols.get(g.key)!.cards.push(t);
      }
    }
    const list = [...cols.values()];
    // "no value" last; empty "no value" columns go, except for sections (a place to drop out of one)
    return list.filter((c) => c.key !== '~' || c.cards.length || groupBy === 'section').sort((a, b) => (a.key === '~' ? 1 : b.key === '~' ? -1 : 0));
  }, [tasks, groupBy, ctx, p.sections, showDone]);

  /** Move cards into a column at a place: one change each, one step for all. */
  function moveTo(cards: Task[], from: string, to: string, index: number) {
    const col = columns.find((c) => c.key === to);
    if (!col) return;
    const moving = new Set(cards.map((c) => String(c.id)));
    const rest = col.cards.filter((c) => !moving.has(String(c.id)));
    const at = Math.max(0, Math.min(index, rest.length));
    const ranks = cards.length === 1 ? [rankAt(rest, at)] : ranksBetween(rest[at - 1]?.rank ?? null, rest[at]?.rank && (!rest[at - 1] || rest[at - 1]!.rank < rest[at]!.rank) ? rest[at]!.rank : null, cards.length);
    const items: { task: Task; changes: TaskChanges }[] = [];
    for (const [i, t] of cards.entries()) {
      const ch = changesForMove(t, groupBy, from, to, ctx);
      if (ch === null) continue;
      items.push({ task: t, changes: { ...ch, rank: ranks[i]! } });
    }
    if (!items.length) return;
    const where = col.label;
    const label = items.length === 1 ? `Moved ${quote(items[0]!.task.title)} to ${where}` : `Moved ${items.length} cards to ${where}`;
    act.updateEach(items, label);
    setSaid(`${items.length === 1 ? quote(items[0]!.task.title) : `${items.length} cards`} moved to ${where}, ${at + 1} of ${rest.length + items.length}.`);
  }

  const cardsFor = (t: Task) => (sel.has(String(t.id)) && sel.ids.size > 1 ? tasks.filter((x) => sel.has(String(x.id))) : [t]);

  const onDragStart = (e: DragEvent, t: Task, from: string) => {
    const ids = cardsFor(t).map((x) => String(x.id));
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', ids.join(','));
    setDrag({ ids, from });
  };
  const indexAt = (e: DragEvent, colEl: HTMLElement) => {
    const cards = [...colEl.querySelectorAll<HTMLElement>('[data-card]')].filter((c) => !drag?.ids.includes(c.dataset.card!));
    const y = e.clientY;
    const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    return i < 0 ? cards.length : i;
  };
  const onDrop = (e: DragEvent, to: string, colEl: HTMLElement) => {
    e.preventDefault();
    if (!drag) return;
    const cards = drag.ids.map((id) => find(data, data.tasks, id)).filter((t): t is Task => !!t);
    moveTo(cards, drag.from, to, indexAt(e, colEl));
    setDrag(null); setDrop(null);
    if (cards.length > 1) sel.clear();
  };

  const keyMove = (e: KeyboardEvent, t: Task, from: string) => {
    if (!e.altKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const ci = columns.findIndex((c) => c.key === from);
    const col = columns[ci]!;
    const i = col.cards.findIndex((c) => String(c.id) === String(t.id));
    if (e.key === 'ArrowUp' && i > 0) moveTo([t], from, from, i - 1);
    else if (e.key === 'ArrowDown' && i < col.cards.length - 1) moveTo([t], from, from, i + 1);
    else if (e.key === 'ArrowLeft' && ci > 0) moveTo([t], from, columns[ci - 1]!.key, columns[ci - 1]!.cards.length);
    else if (e.key === 'ArrowRight' && ci < columns.length - 1) moveTo([t], from, columns[ci + 1]!.key, columns[ci + 1]!.cards.length);
    // keep the focus on the card as it moves
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card="${String(t.id)}"] .card-open`)?.focus());
  };

  return (
    <div className="board-wrap">
      <p className="sr-only" aria-live="polite">{said}</p>
      <div className="board" role="list" aria-label="Board">
        {columns.map((col) => (
          <section key={col.key} className={`board-col ${drop?.col === col.key ? 'over' : ''}`} aria-label={col.label} role="listitem"
            onDragOver={(e) => { if (!drag) return; e.preventDefault(); setDrop({ col: col.key, index: indexAt(e, e.currentTarget) }); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.col === col.key ? null : d)); }}
            onDrop={(e) => onDrop(e, col.key, e.currentTarget)}>
            <div className="board-col-head"><h3>{col.label}</h3><span className="lane-count tnum">{col.cards.length}</span></div>
            <div className="board-cards" role="list" aria-label={`${col.label} cards`}>
              {col.cards.map((t, i) => (
                <div key={String(t.key ?? t.id)} className="board-slot">
                  {drop?.col === col.key && drop.index === i && <div className="drop-line" aria-hidden />}
                  <Card t={t} col={col} columns={columns} cardFields={cardFields} dragging={!!drag?.ids.includes(String(t.id))}
                    onDragStart={(e) => onDragStart(e, t, col.key)} onDragEnd={() => { setDrag(null); setDrop(null); }}
                    onKey={(e) => keyMove(e, t, col.key)} onMove={(to, index) => moveTo(cardsFor(t), col.key, to, index)} index={i} />
                </div>
              ))}
              {drop?.col === col.key && drop.index >= col.cards.length && <div className="drop-line" aria-hidden />}
            </div>
            {!p.archivedAt && <AddCard p={p} col={col} groupBy={groupBy} />}
          </section>
        ))}
      </div>
    </div>
  );
}

function Card({ t, col, columns, cardFields, dragging, onDragStart, onDragEnd, onKey, onMove, index }: {
  t: Task; col: Column; columns: Column[]; cardFields: Ref[]; dragging: boolean; index: number;
  onDragStart: (e: DragEvent) => void; onDragEnd: () => void; onKey: (e: KeyboardEvent) => void; onMove: (to: string, index: number) => void;
}) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const sel = useSelection();
  const openTask = useOpenTask();
  const menu = usePopover();
  const press = useRef(0);
  const pressed = useRef(false);
  const d = useMemo(() => derive(t, day, taskById(data)), [t, day, data]);
  const fields = fieldList(data);
  const id = String(t.id);
  const done = TERMINAL.has(t.status);
  const who = t.people.filter((x) => !sameRef(data, x.personId, day.selfId)).map((x) => find(data, data.people, x.personId)?.name).filter(Boolean);
  const shown = cardFields.map((r) => fields.find((f) => sameRef(data, f.id, r))).filter((f): f is NonNullable<typeof f> => !!f);
  const open = (e: React.MouseEvent) => {
    if (pressed.current) { pressed.current = false; return; }
    if (e.shiftKey) { sel.range(id); return; }
    if (e.metaKey || e.ctrlKey || sel.ids.size) { sel.toggle(id); return; }
    openTask(t.id);
  };
  return (
    <article className={`board-card ${dragging ? 'dragging' : ''} ${sel.has(id) ? 'selected' : ''} ${done ? 'done' : ''}`} data-card={id} data-task-row={id}
      draggable onDragStart={onDragStart} onDragEnd={onDragEnd} aria-label={t.title}
      onPointerDown={(e) => { if (e.pointerType !== 'touch') return; pressed.current = false; press.current = window.setTimeout(() => { pressed.current = true; sel.toggle(id); navigator.vibrate?.(10); }, 450); }}
      onPointerUp={() => window.clearTimeout(press.current)} onPointerCancel={() => window.clearTimeout(press.current)}>
      <div className="card-top">
        <button className={`tcheck ${done ? 'on' : ''}`} aria-label={done ? `Mark not done: ${t.title}` : `Mark done: ${t.title}`} onClick={() => act.toggle(t)}><span className="ring">{done && <Check aria-hidden />}</span></button>
        <button className="card-open" onClick={open} onKeyDown={onKey} aria-describedby={`card-hint-${id}`}>
          {t.kind === 'milestone' && <Diamond className="ms" aria-label="Milestone" />}{t.title}
        </button>
        <button ref={menu.anchor} className="icon-btn sm" aria-label={`Move ${t.title}`} onClick={menu.toggle}><ArrowRightLeft aria-hidden /></button>
      </div>
      <span id={`card-hint-${id}`} className="sr-only">In {col.label}, {index + 1} of {col.cards.length}. Alt and arrow keys move it.</span>
      <div className="tmeta">
        {t.deadlineDate && <span className={`mchip ${d.overdue ? 'red' : ''}`}><Flag aria-hidden />{dayInline(t.deadlineDate, day.today)}</span>}
        {!t.deadlineDate && t.scheduledDate && <span className="mchip plain">{dayInline(t.scheduledDate, day.today)}</span>}
        {d.blocked && <span className="mchip lavender"><Link2 aria-hidden />Waits for {t.dependsOn.length === 1 ? 'a task' : `${t.dependsOn.length} tasks`}</span>}
        {who.length > 0 && <span className="mchip pink">{who.join(', ')}</span>}
        {d.delegated && !who.length && <span className="mchip lavender"><Hourglass aria-hidden />Waiting</span>}
        {shown.map((f) => t.fields[String(f.id)] !== undefined && <span key={String(f.id)} className="mchip plain" title={f.name}>{formatValue(f, t.fields[String(f.id)])}</span>)}
        {t.checklist.length > 0 && <span className="mchip plain tnum">{t.checklist.filter((c) => c.done).length}/{t.checklist.length}</span>}
      </div>
      <Popover anchor={menu.anchor} open={menu.open} onClose={menu.hide} label={`Move ${t.title}`} width={260}>
        <Menu close={menu.hide} items={[
          index > 0 ? { label: 'Move up', icon: <ArrowUp aria-hidden />, run: () => onMove(col.key, index - 1) } : null,
          index < col.cards.length - 1 ? { label: 'Move down', icon: <ArrowDown aria-hidden />, run: () => onMove(col.key, index + 1) } : null,
          ...columns.filter((c) => c.key !== col.key).map((c) => ({ label: `Move to ${c.label}`, run: () => onMove(c.key, c.cards.length) })),
        ]} />
      </Popover>
    </article>
  );
}

function AddCard({ p, col, groupBy }: { p: Project; col: Column; groupBy: GroupBy }) {
  const act = useActions();
  const ctx = useFilterCtx();
  const [text, setText] = useState<string | null>(null);
  const add = () => {
    const title = (text ?? '').trim();
    if (!title) return;
    const into = changesForMove({ people: [], status: 'open', fields: {} }, groupBy, '__new__', col.key, ctx) ?? {};
    act.create({ title, projectId: p.id, status: 'open', ...into, rank: rankAt(col.cards, col.cards.length) }, `Added ${quote(title)} to ${col.label}`);
    setText('');
  };
  if (text === null) return <button className="board-add" onClick={() => setText('')}><Plus aria-hidden />Add a card</button>;
  return (
    <div className="board-add-form">
      <input className="input sm" autoFocus value={text} placeholder={`A card in ${col.label}`} aria-label={`New card in ${col.label}`}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); if (e.key === 'Escape') setText(null); }} onBlur={() => { if (!text?.trim()) setText(null); }} />
    </div>
  );
}
