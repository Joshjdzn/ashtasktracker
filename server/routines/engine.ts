// Routines on the server: turning rules into occurrence rows (materialising),
// applying missed policies, and keeping floating times right when you travel
// (docs/recurrence.md §11–§13).
//
// Idempotent by construction: an occurrence is (routine_id, occurrence_key),
// inserted with ON CONFLICT DO NOTHING, so running any of this twice, from two
// processes or from a device acting on a future occurrence first, can never
// make a second row. A key, once taken, stays taken (even if soft-deleted).

import type { Db } from '../db/db';
import { addDays, type CivilDate } from '../../shared/time/civil';
import { civilOf } from '../../shared/time/zone';
import { logicalDate } from '../../shared/time/logicalday';
import { type RuleVersion, normalizeSpec } from '../../shared/recurrence/rule';
import type { PauseRange } from '../../shared/recurrence/expand';
import { type Planned, plan, planNext } from '../../shared/recurrence/plan';
import type { WindowCtx } from '../../shared/recurrence/window';
import type { Routine, RoutinePause } from '../../shared/tasks/model';
import { SPECS, resolveInstants } from '../tasks/specs';
import { loadPauses, loadRoutines } from './load';

/** Occurrences exist this long before their window opens (the device shows later ones itself). */
export const LEAD_MS = 6 * 3_600_000;
/** How often the planning horizon is topped up. */
const REFRESH_MS = 15 * 60_000;
/** After downtime, missed occurrences are recorded this far back at most. */
export const CATCH_UP_DAYS = 31;
/** How far before its date a window can open (flex windows, week and month windows). */
const LOOKBACK_DAYS = 40;

export interface UserTime { zone: string; rollover: string; weekStart: number }

export async function userTime(db: Db, userId: number): Promise<UserTime> {
  const u = await db.one<{ zone: string; roll: string; ws: number }>(
    `SELECT current_tz AS zone, to_char(day_rollover, 'HH24:MI') AS roll, week_start AS ws FROM users WHERE id = $1`, [userId]);
  return { zone: u!.zone, rollover: u!.roll, weekStart: Number(u!.ws) };
}

export const ctxOf = (u: UserTime): WindowCtx => ({ zone: u.zone, rollover: u.rollover, weekStart: u.weekStart });

export function versionsOf(r: Routine): RuleVersion[] {
  return r.rules.map((x) => ({ id: x.id, layer: x.layer, effectiveFrom: x.effectiveFrom, effectiveUntil: x.effectiveUntil, spec: normalizeSpec(x.spec) }));
}

/** The pauses that apply to a routine: its own, its group's, and Away Mode unless it's kept going. */
export function pausesFor(r: Routine, pauses: RoutinePause[]): PauseRange[] {
  return pauses
    .filter((p) => !p.deletedAt && ((p.routineId !== null && Number(p.routineId) === Number(r.id))
      || (p.groupId !== null && r.groupId !== null && Number(p.groupId) === Number(r.groupId))
      || (p.routineId === null && p.groupId === null && !p.exceptRoutines.map(Number).includes(Number(r.id)))))
    .map((p) => ({ startsOn: p.startsOn, endsOn: p.endsOn }));
}

/** The base version governing a date (after-completion rules have one at a time). */
const baseAt = (versions: RuleVersion[], date: CivilDate) => versions.filter((v) => v.layer === 'base' && v.effectiveFrom <= date && (!v.effectiveUntil || date < v.effectiveUntil)).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];

/**
 * Insert one occurrence (if its key isn't taken) with what the routine's
 * template says each one includes. Returns its id, or null if it already existed.
 */
export async function insertOccurrence(db: Db, userId: number, r: Routine, p: Planned, u: UserTime): Promise<number | null> {
  const s = p.slot.version.spec;
  // civil fields in your zone (so a fixed New York 10:00 shows as 15:00 in London); the key keeps the original slot
  const shown = p.window.at ? civilOf(p.window.at, u.zone) : null;
  const row = await db.one<{ id: number }>(
    `INSERT INTO tasks (user_id, kind, routine_id, rule_id, occurrence_key, title, description, status, priority, necessity, channel, area_id, project_id,
                        scheduled_date, scheduled_time, window_start, window_end, deadline_date, measure, target_amount, stretch_amount, unit, slot_label, source, rank)
     VALUES ($1, 'occurrence', $2, $3, $4, $5, $6, 'open', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, 'routine', $22)
     ON CONFLICT (routine_id, occurrence_key) DO NOTHING RETURNING id`,
    [userId, r.id, typeof p.slot.version.id === 'number' ? p.slot.version.id : null, p.slot.key, r.title, r.template.description ?? '', r.priority, r.necessity, r.channel,
      r.areaId, r.projectId, shown?.date ?? p.slot.date, shown?.time ?? null, p.window.start.toISOString(), p.window.end?.toISOString() ?? null,
      p.window.deadlineDate, s.measure, s.target, s.stretch, s.unit, p.slot.label, r.rank],
  );
  if (!row) return null;
  const id = row.id;
  const t = r.template;
  for (const [i, text] of (t.checklist ?? []).entries()) {
    await db.query(`INSERT INTO checklist_items (task_id, text, rank) VALUES ($1, $2, $3)`, [id, text, `m${String(i).padStart(3, '0')}`]);
  }
  if (t.tags?.length) await SPECS.task!.virtual!.tags!.write(db, id, t.tags, userId);
  if (t.people?.length) await SPECS.task!.virtual!.people!.write(db, id, t.people.filter((x) => typeof x.personId === 'number'), userId);
  await resolveInstants(db, id, userId);
  return id;
}

interface OpenRow { id: number; window_end: string | null; missed_count: number; occurrence_key: string; rule_id: number | null; scheduled_date: string }

/**
 * Bring one routine up to date: insert what's due by now + the lead time, and
 * apply the missed policy to what closed. Runs in the caller's transaction,
 * with the routine row locked, so ops and the job never interleave on it.
 */
export async function materializeRoutine(db: Db, userId: number, routineId: number, now: Date, u: UserTime): Promise<{ inserted: number; missed: number }> {
  const locked = await db.one<{ through: string | null; created: string; deleted: string | null; status: string }>(
    `SELECT materialized_through AS through, created_at AS created, deleted_at AS deleted, status FROM routines WHERE id = $1 AND user_id = $2 FOR UPDATE`, [routineId, userId]);
  if (!locked || locked.deleted || locked.status !== 'active') return { inserted: 0, missed: 0 };
  const [r] = await loadRoutines(db, userId, 'id = $2', [routineId]);
  if (!r) return { inserted: 0, missed: 0 };
  const versions = versionsOf(r);
  if (!versions.length) return { inserted: 0, missed: 0 };
  const pauses = pausesFor(r, await loadPauses(db, userId, 'deleted_at IS NULL'));
  const ctx = ctxOf(u);
  const today = logicalDate(now, u.zone, u.rollover);
  const horizon = now.getTime() + LEAD_MS;
  let inserted = 0, missed = 0;

  const open = await db.query<OpenRow>(
    `SELECT id, window_end, missed_count, occurrence_key, rule_id, scheduled_date FROM tasks
      WHERE routine_id = $1 AND user_id = $2 AND completed_at IS NULL AND deleted_at IS NULL ORDER BY window_start`, [r.id, userId]);
  const graceOf = (row: OpenRow) => {
    const v = versions.find((x) => Number(x.id) === Number(row.rule_id)) ?? baseAt(versions, row.scheduled_date) ?? versions[versions.length - 1]!;
    return v.spec.graceMin * 60_000;
  };
  const overdue = (row: OpenRow) => !!row.window_end && Date.parse(row.window_end) + graceOf(row) <= now.getTime();

  const current = baseAt(versions, today) ?? versions[versions.length - 1]!;
  if (current.spec.mode === 'after_completion') {
    // one at a time: the next is planned from the last one, once nothing is open
    if (!open.length) {
      const last = await db.one<{ k: string; d: string; c: string | null; s: string }>(
        `SELECT occurrence_key AS k, scheduled_date AS d, completed_at AS c, status AS s FROM tasks
          WHERE routine_id = $1 AND occurrence_key LIKE 'n:%' ORDER BY (substr(occurrence_key, 3))::int DESC LIMIT 1`, [r.id]);
      const lastOcc = last ? { seq: Number(last.k.slice(2)), dueDate: last.d, doneOn: last.c && last.s !== 'missed' ? logicalDate(new Date(last.c), u.zone, u.rollover) : null } : null;
      const next = planNext(current, lastOcc, today, ctx);
      if (next.window.start.getTime() <= horizon && !pauses.some((p) => p.startsOn <= next.slot.date && next.slot.date <= p.endsOn)) {
        if (await insertOccurrence(db, userId, r, next, u)) inserted++;
      }
    }
  } else {
    const watermark = Math.max(Date.parse(locked.through ?? locked.created), now.getTime() - CATCH_UP_DAYS * 86_400_000);
    const firstRun = !locked.through;
    const created = Date.parse(locked.created);
    const from = addDays(logicalDate(new Date(watermark), u.zone, u.rollover), -LOOKBACK_DAYS);
    const to = addDays(logicalDate(new Date(horizon), u.zone, u.rollover), 2);
    // shift the schedule: while one is overdue, nothing new opens
    const blocked = r.missedPolicy === 'shift' && open.some(overdue);
    for (const p of plan(versions, pauses, from, to, ctx)) {
      const start = p.window.start.getTime();
      if (start > horizon) continue;
      const fresh = start > watermark
        // a new routine: today's untimed one counts, a timed slot that has already passed doesn't
        || (firstRun && !p.slot.time && (p.window.end?.getTime() ?? Infinity) > created && start <= created);
      if (!fresh || blocked) continue;
      const id = await insertOccurrence(db, userId, r, p, u);
      if (id === null) continue;
      inserted++;
      let carried = 0;
      if (r.missedPolicy === 'carry_one') {
        // keep the latest: older open ones are missed now, and this one carries the count
        const older = open.filter((o) => o.window_end && Date.parse(o.window_end) <= start);
        if (older.length) {
          carried = older.reduce((n, o) => n + o.missed_count + 1, 0);
          await db.query(`UPDATE tasks SET status = 'missed', completed_at = least(window_end, $3::timestamptz), carried_into_id = $2 WHERE id = ANY($1::bigint[])`, [older.map((o) => o.id), id, now.toISOString()]);
          await db.query(`UPDATE tasks SET missed_count = $2 WHERE id = $1`, [id, carried]);
          missed += older.length;
          for (const o of older) open.splice(open.indexOf(o), 1);
        }
      }
      // what was just made is open too (a catch-up inserts several in a row)
      open.push({ id, window_end: p.window.end?.toISOString() ?? null, missed_count: carried, occurrence_key: p.slot.key, rule_id: typeof p.slot.version.id === 'number' ? p.slot.version.id : null, scheduled_date: p.slot.date });
    }
    await db.query(`UPDATE routines SET materialized_through = $2 WHERE id = $1`, [r.id, new Date(Math.max(horizon, watermark)).toISOString()]);
  }

  // expire: closed undone is missed (kept for history, never piles up). This
  // includes what a catch-up just inserted, so a second run changes nothing.
  if (r.missedPolicy === 'expire') {
    const gone = open.filter(overdue);
    if (gone.length) {
      for (const o of gone) {
        await db.query(`UPDATE tasks SET status = 'missed', completed_at = least(window_end + make_interval(mins => $2), $3::timestamptz) WHERE id = $1 AND completed_at IS NULL`,
          [o.id, graceOf(o) / 60_000, now.toISOString()]);
      }
      missed += gone.length;
    }
  }
  return { inserted, missed };
}

/**
 * Every active routine of a user that has something to do, one transaction
 * each: one whose planning horizon is behind now + the lead time, or with an
 * open occurrence whose window has closed. Most minutes, that's none.
 */
export async function materializeUser(db: Db, userId: number, now: Date): Promise<{ inserted: number; missed: number; routines: number }> {
  const u = await userTime(db, userId);
  const ids = await db.query<{ id: number }>(
    `SELECT r.id FROM routines r
      WHERE r.user_id = $1 AND r.deleted_at IS NULL AND r.status = 'active'
        AND (r.materialized_through IS NULL OR r.materialized_through < $2
             OR (r.missed_policy = 'expire' AND EXISTS (SELECT 1 FROM tasks t WHERE t.routine_id = r.id AND t.completed_at IS NULL AND t.deleted_at IS NULL AND t.window_end <= $3)))
      ORDER BY r.id`,
    // the horizon is topped up every 15 minutes (still at least 5¾ h ahead); closed windows are checked every minute
    [userId, new Date(now.getTime() + LEAD_MS - REFRESH_MS).toISOString(), now.toISOString()]);
  let inserted = 0, missed = 0;
  for (const { id } of ids) {
    const r = await db.tx((t) => materializeRoutine(t, userId, id, now, u));
    inserted += r.inserted; missed += r.missed;
  }
  return { inserted, missed, routines: ids.length };
}

/**
 * Your zone changed: future, untouched occurrences of floating routines move
 * to the same wall-clock time where you are; fixed ones keep their instant
 * (their shown time changes). History never moves.
 */
export async function reresolveFloating(db: Db, userId: number, now: Date): Promise<number> {
  const u = await userTime(db, userId);
  const ctx = ctxOf(u);
  const rows = await db.query<{ id: number; routine_id: number; occurrence_key: string }>(
    `SELECT id, routine_id, occurrence_key FROM tasks
      WHERE user_id = $1 AND kind = 'occurrence' AND completed_at IS NULL AND deleted_at IS NULL AND NOT detached AND window_start > $2`,
    [userId, now.toISOString()]);
  if (!rows.length) return 0;
  const routines = new Map((await loadRoutines(db, userId, 'id = ANY($2::bigint[])', [[...new Set(rows.map((r) => r.routine_id))]])).map((r) => [Number(r.id), r]));
  const pauses = await loadPauses(db, userId, 'deleted_at IS NULL');
  let n = 0;
  for (const row of rows) {
    const r = routines.get(Number(row.routine_id));
    if (!r) continue;
    const d = row.occurrence_key.startsWith('g:') ? row.occurrence_key.slice(2) : row.occurrence_key.slice(0, 10);
    if (row.occurrence_key.startsWith('n:')) continue;
    const p = plan(versionsOf(r), pausesFor(r, pauses), addDays(d, -1), addDays(d, 2), ctx).find((x) => x.slot.key === row.occurrence_key);
    if (!p) continue;
    const shown = p.window.at ? civilOf(p.window.at, u.zone) : null;
    await db.query(`UPDATE tasks SET window_start = $2, window_end = $3, scheduled_date = $4, scheduled_time = $5 WHERE id = $1`,
      [row.id, p.window.start.toISOString(), p.window.end?.toISOString() ?? null, shown?.date ?? p.slot.date, shown?.time ?? null]);
    await resolveInstants(db, row.id, userId);
    n++;
  }
  return n;
}
