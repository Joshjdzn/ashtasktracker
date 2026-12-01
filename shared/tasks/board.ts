// The Board: a project's tasks in columns. A column is a value of the
// grouping (a section, a status, a priority, a person, a custom field's
// choice), so moving a card between columns is an ordinary change to that
// task (its section, status...), and its place in a column is its rank. The
// List and the Timeline read the same tasks, so a move shows everywhere.

import { rankBetween, ranksBetween } from '../rank';
import { type GroupBy, PRIORITIES, type Ref, type Task, type TaskChanges, TERMINAL } from './model';
import { type FilterContext, type StatusGroup, fieldNamed, valueOf } from './filter';

/** The groupings a project's Board can have (the rest don't make sense as columns of one project). */
export const BOARD_GROUPS = ['section', 'status', 'priority', 'person'] as const;
export const isBoardGroup = (g: GroupBy) => (BOARD_GROUPS as readonly string[]).includes(g) || g.startsWith('field:');

const asRef = (k: string): Ref => (/^\d+$/.test(k) ? Number(k) : (k as Ref));

/**
 * What moving a card from one column to another changes. Null when it can't
 * (a field that isn't a choice, a column that names nothing).
 */
export function changesForMove(t: Pick<Task, 'people' | 'status' | 'fields'>, by: GroupBy, from: string, to: string, ctx: Pick<FilterContext, 'fields' | 'selfId'>): TaskChanges | null {
  if (from === to) return {};
  switch (by) {
    case 'section': return { sectionId: to === '~' ? null : asRef(to) };
    case 'priority': {
      const p = PRIORITIES[Number(to)];
      return p ? { priority: p } : null;
    }
    case 'status': {
      const s = to as StatusGroup;
      // the people who make it "waiting" stay; moving out of Waiting only changes the status
      if (s === 'done') return { status: 'done' };
      if (s === 'doing') return { status: 'in_progress' };
      if (s === 'waiting') return { status: 'waiting' };
      return { status: TERMINAL.has(t.status) || t.status === 'in_progress' || t.status === 'waiting' || t.status === 'missed' ? 'open' : t.status };
    }
    case 'person': {
      // handed to someone (or back to you): the person it's delegated to changes; other roles stay
      const rest = t.people.filter((p) => p.role !== 'responsible' && p.role !== 'waiting_on');
      if (to === '~' || String(to) === String(ctx.selfId)) return { people: rest };
      return { people: [...rest, { personId: asRef(to), role: 'responsible' }] };
    }
    default: {
      if (!by.startsWith('field:')) return null;
      const f = fieldNamed(ctx, by.slice(6));
      if (!f) return null;
      const id = String(f.id);
      if (to === '~') return { fields: { [id]: null } };
      if (f.type === 'select') return { fields: { [id]: to } };
      if (f.type === 'checkbox') return { fields: { [id]: to === 'yes' } };
      if (f.type === 'multi_select') {
        const cur = (valueOf(t, f) as string[] | undefined) ?? [];
        return { fields: { [id]: [...new Set([...cur.filter((x) => x !== from), to])] } };
      }
      return null;
    }
  }
}

export interface MoveColumn { key: string; label: string; cards: Task[] }

/**
 * Moving cards (or a project List's rows) into a column at a place: the change each one needs (its group and its
 * rank between its new neighbours), for one step that moves them all. The Board and the List both use this, so an
 * order made in one is the order in the other, and in any saved view sorted by hand.
 */
export function planMove(columns: MoveColumn[], cards: Task[], from: string, to: string, index: number, by: GroupBy, ctx: Pick<FilterContext, 'fields' | 'selfId'>)
  : { items: { task: Task; changes: TaskChanges }[]; at: number; size: number; label: string } | null {
  const col = columns.find((c) => c.key === to);
  if (!col) return null;
  const moving = new Set(cards.map((c) => String(c.id)));
  const rest = col.cards.filter((c) => !moving.has(String(c.id)));
  const at = Math.max(0, Math.min(index, rest.length));
  const ranks = cards.length === 1 ? [rankAt(rest, at)]
    : ranksBetween(rest[at - 1]?.rank ?? null, rest[at]?.rank && (!rest[at - 1] || rest[at - 1]!.rank < rest[at]!.rank) ? rest[at]!.rank : null, cards.length);
  const items: { task: Task; changes: TaskChanges }[] = [];
  for (const [i, t] of cards.entries()) {
    const ch = changesForMove(t, by, from, to, ctx);
    if (ch === null) continue;
    items.push({ task: t, changes: { ...ch, rank: ranks[i]! } });
  }
  return items.length ? { items, at, size: rest.length + items.length, label: col.label } : null;
}

/** A rank that puts a card at `index` in a column (the column's cards in their order, without the card itself). */
export function rankAt(column: Task[], index: number): string {
  const before = column[index - 1]?.rank ?? null;
  const after = column[index]?.rank ?? null;
  if (before !== null && after !== null && before >= after) return rankBetween(before, null);
  return rankBetween(before, after);
}

/** The columns a grouping always shows, even empty (a section with nothing in it yet, Done before anything is). */
export function fixedColumns(by: GroupBy, ctx: Pick<FilterContext, 'fields'> & { sections: { id: Ref; name: string }[] }): { key: string; label: string }[] {
  switch (by) {
    case 'section': return [...ctx.sections.map((s) => ({ key: String(s.id), label: s.name })), { key: '~', label: 'No section' }];
    case 'status': return [{ key: 'todo', label: 'To do' }, { key: 'doing', label: 'Doing' }, { key: 'waiting', label: 'Waiting' }, { key: 'done', label: 'Done' }];
    case 'priority': return PRIORITIES.map((p, i) => ({ key: String(i), label: p[0]!.toUpperCase() + p.slice(1) }));
    default: {
      if (!by.startsWith('field:')) return [];
      const f = fieldNamed(ctx, by.slice(6));
      if (!f) return [];
      if (f.type === 'checkbox') return [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }];
      return [...(f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ key: c.id, label: c.label })), { key: '~', label: `No ${f.name}` }];
    }
  }
}
