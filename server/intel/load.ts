// Loading what you decided about suggestions (suggestion_states, migration 014).

import type { SuggestionState } from '../../shared/intel/kinds';
import type { Db } from '../db/db';

type Row = Record<string, unknown>;
const toState = (r: Row): SuggestionState => ({
  key: String(r.key), kind: String(r.kind) as SuggestionState['kind'], fingerprint: String(r.fingerprint), state: String(r.state) as SuggestionState['state'],
  until: r.until == null ? null : String(r.until), feedback: (r.feedback as SuggestionState['feedback']) ?? null, note: String(r.note ?? ''), updatedAt: String(r.updated_at),
});

export async function loadSuggestionStates(db: Db, userId: number, where = 'true', params: unknown[] = []): Promise<SuggestionState[]> {
  const rows = await db.query<Row>(
    `SELECT key, kind, fingerprint, state, to_char(until, 'YYYY-MM-DD') AS until, feedback, note, updated_at FROM suggestion_states
      WHERE user_id = $1 AND (${where}) ORDER BY id`, [userId, ...params]);
  return rows.map(toState);
}
