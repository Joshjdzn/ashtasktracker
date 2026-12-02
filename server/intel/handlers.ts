// Approving proposals, and your decisions about suggestions (Phase 7).
//
// proposal.apply runs a proposal you approved (an accepted suggestion, what
// you kept from captured text, a schedule, an assistant's change) as one
// batch: each of its operations goes through its usual handler, with the same
// checks and history, so one Undo takes it all back. Only creating and editing
// operations can be in one (ApplyableOpSchema: nothing that deletes, undoes,
// changes settings or names another account's rows; every reference is
// resolved within your own). Accepting a suggestion records that in the same
// batch.
//
// suggestion.act: dismissed (with feedback, if you give it), snoozed to a day,
// or rated. One row per suggestion key (two devices at once update the same
// row); written through history, so Undo brings a dismissed one back.

import type { Op, SuggestionRef } from '../../shared/ops';
import type { SuggestionState } from '../../shared/intel/kinds';
import { loadSuggestionStates } from './load';
import type { Ref } from '../../shared/tasks/model';
import { badRequest } from '../http';
import { registerUndoable, writeWithHistory } from '../activity/undo';
import { resolveRef } from '../tasks/load';
import { resolveRoutineRef } from '../routines/load';
import type { Handlers, IntelOpType, OpCtx, Result } from '../ops/handlers';
import { HANDLERS } from '../ops/all';

registerUndoable('suggestion', {
  table: 'suggestion_states', owner: 'user_id = $2', label: 'suggestion',
  fields: {
    state: { read: 'state', label: 'what you decided' }, until: { read: `to_char(until, 'YYYY-MM-DD')`, label: 'the snooze' },
    fingerprint: { read: 'fingerprint', label: 'its facts' }, feedback: { read: 'feedback', label: 'your feedback' }, note: { read: 'note', label: 'your note' },
  },
  linked: [['state', 'until', 'fingerprint']],
});

const SUBJECT_TABLE = { task: 'tasks', project: 'projects', person: 'people', area: 'areas', event: 'events' } as const;

/** A suggestion's subject with its row resolved to your own id ("task:k:…" becomes "task:123"); a stranger's id is refused. */
async function resolveSubject(c: OpCtx, s: string): Promise<string> {
  const i = s.indexOf(':');
  const kind = s.slice(0, i), rest = s.slice(i + 1);
  if (kind === 'date') return s;
  const ref = (/^\d+$/.test(rest) ? Number(rest) : rest) as Ref;
  if (kind === 'routine') return `routine:${await resolveRoutineRef(c.db, c.userId, 'routines', ref)}`;
  const table = SUBJECT_TABLE[kind as keyof typeof SUBJECT_TABLE];
  if (!table) throw badRequest('That suggestion names something Ash Tasks doesn’t know.');
  return `${kind}:${await resolveRef(c.db, c.userId, table, ref)}`;
}

/** The suggestion's key, with its subjects resolved (the device made it the same way from canonical ids). */
export async function keyOf(c: OpCtx, s: SuggestionRef): Promise<string> {
  const subjects: string[] = [];
  for (const x of s.subjects) subjects.push(await resolveSubject(c, x));
  return `${s.kind}|${subjects.join('|')}`;
}

/** Set your decision on a suggestion, through history (its row is made first if it's the first time). */
async function decide(c: OpCtx, s: SuggestionRef, values: Partial<Record<'state' | 'until' | 'fingerprint' | 'feedback' | 'note', string | null>>): Promise<SuggestionState> {
  const key = await keyOf(c, s);
  await c.db.query(
    `INSERT INTO suggestion_states (user_id, key, kind, fingerprint) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, key) DO NOTHING`, [c.userId, key, s.kind, s.fingerprint]);
  const row = await c.db.one<{ id: number }>(`SELECT id FROM suggestion_states WHERE user_id = $1 AND key = $2`, [c.userId, key]);
  await writeWithHistory(c.db, { userId: c.userId, actor: c.actor, batchId: c.batchId, at: c.now, entity: 'suggestion', id: row!.id, values, action: String(values.state ?? 'feedback') });
  return (await loadSuggestionStates(c.db, c.userId, 'id = $2', [row!.id]))[0]!;
}

/** Several ops' results as one: lists joined, settings merged. */
function mergeResults(into: Result, r: Result): Result {
  const out: Record<string, unknown> = { ...into };
  for (const [k, v] of Object.entries(r)) {
    if (k === 'batchId') continue;
    const cur = out[k];
    if (Array.isArray(v)) out[k] = [...(Array.isArray(cur) ? cur : []), ...v];
    else if (k === 'settings' && v && typeof v === 'object') out[k] = { ...(cur as object | undefined), ...v };
    else out[k] = v;
  }
  return out as Result;
}

export const INTEL_HANDLERS: Pick<Handlers, IntelOpType> = {
  async 'proposal.apply'(c, op) {
    let result: Result = {};
    for (const sub of op.ops) {
      const handler = HANDLERS[sub.type] as (c: OpCtx, op: Op) => Promise<Result>;
      result = mergeResults(result, await handler(c, sub));
    }
    if (op.suggestion) {
      const state = await decide(c, op.suggestion, { state: 'accepted', until: null, fingerprint: op.suggestion.fingerprint });
      result = mergeResults(result, { suggestionStates: [state] });
    }
    return result;
  },

  async 'suggestion.act'(c, op) {
    const s = op.suggestion;
    if (op.action === 'snooze') {
      if (!op.until) throw badRequest('Pick a day to bring it back.');
      return { suggestionStates: [await decide(c, s, { state: 'snoozed', until: op.until, fingerprint: s.fingerprint, ...(op.note !== undefined ? { note: op.note } : {}) })] };
    }
    if (op.action === 'dismiss') {
      return { suggestionStates: [await decide(c, s, { state: 'dismissed', until: null, fingerprint: s.fingerprint, ...(op.feedback ? { feedback: op.feedback } : {}), ...(op.note !== undefined ? { note: op.note } : {}) })] };
    }
    if (op.action === 'reopen') return { suggestionStates: [await decide(c, s, { state: 'open', until: null })] };
    if (!op.feedback) throw badRequest('Say whether it was useful.');
    return { suggestionStates: [await decide(c, s, { feedback: op.feedback, ...(op.note !== undefined ? { note: op.note } : {}) })] };
  },
};
