// What's between you and other people, from the roles on each task. One task
// is one record: it can involve several people in different ways, but for any
// one person it sits in exactly one place, so nothing needs entering twice and
// nothing shows twice.
//
//   for        something you're doing for them          "buy a gift for @Mom"
//   requested  they asked you                          "fix the printer from @Sam", "asked by @Dana"
//   promised   you promised them (by its deadline)      "promised @Mom the photos by fri"
//   delegated  you handed it to them; you follow up     "ask @Sam to book the van", handed off in the review
//   owed       they owe you (expected by a date)        "@Sam owes me $20", "waiting on @Landlord for the deposit"
//   followup   a conversation to come back to           "@Dana re: the contract, follow up mon"
//   together   anything else they're part of

import type { Ref, Role, Task } from './model';
import { TERMINAL } from './model';
import { daysBetween } from '../time/civil';
import { logicalDate } from '../time/logicalday';

export const BUCKETS = ['promised', 'requested', 'for', 'delegated', 'owed', 'followup', 'together'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const BUCKET_LABEL: Record<Bucket, string> = {
  promised: 'You promised', requested: 'They asked you', for: 'Doing for them', delegated: 'You handed it off', owed: 'They owe you',
  followup: 'To follow up', together: 'Together',
};

/** Which side it's on: you owe them, or they owe you. */
export const OWE_SIDE: Record<Bucket, 'mine' | 'theirs' | 'both'> = {
  promised: 'mine', requested: 'mine', for: 'mine', delegated: 'theirs', owed: 'theirs', followup: 'both', together: 'both',
};

const same = (a: Ref | string | null, b: Ref | string | null) => a !== null && b !== null && String(a) === String(b);

/** The single place a task belongs for one person (or for anyone but you, when personId is null). Null: they're not on it. */
export function bucketOf(t: Task, personId: Ref | null, selfId: Ref | null): Bucket | null {
  const roles: Role[] = t.people.filter((p) => (personId === null ? !same(p.personId, selfId) : same(p.personId, personId))).map((p) => p.role);
  if (!roles.length) return null;
  if (roles.includes('promised_to')) return 'promised';
  if (roles.includes('requester')) return 'requested';
  if (roles.includes('for')) return 'for';
  if (roles.includes('responsible')) return 'delegated';
  if (roles.includes('waiting_on')) return 'owed';
  if (t.followUpDate) return 'followup';
  return 'together';
}

/** Waiting On: everything someone else has to do or give back, plus conversations to follow up. Oldest first. */
export interface WaitingModel {
  /** follow-ups due today or earlier, whatever kind */
  due: Task[];
  delegated: Task[];
  owed: Task[];
  followup: Task[];
  /** marked waiting, with no one named ("the refund", "the parcel") */
  things: Task[];
}

export function waitingModel(tasks: Task[], selfId: Ref | null, today: string): WaitingModel {
  const open = tasks.filter((t) => !t.deletedAt && !TERMINAL.has(t.status) && t.kind !== 'occurrence');
  const since = (t: Task) => t.waitingSince ?? t.createdAt;
  const byAge = (a: Task, b: Task) => since(a).localeCompare(since(b));
  const m: WaitingModel = { due: [], delegated: [], owed: [], followup: [], things: [] };
  for (const t of open) {
    const b = bucketOf(t, null, selfId);
    const listed = b === 'delegated' || b === 'owed' || b === 'followup' || (t.status === 'waiting' && b === null);
    if (!listed) continue;
    if (t.followUpDate && t.followUpDate <= today) { m.due.push(t); continue; }
    if (b === 'delegated') m.delegated.push(t);
    else if (b === 'owed') m.owed.push(t);
    else if (b === 'followup') m.followup.push(t);
    else m.things.push(t);
  }
  m.due.sort((a, b) => a.followUpDate!.localeCompare(b.followUpDate!));
  m.delegated.sort(byAge); m.owed.sort(byAge); m.things.sort(byAge);
  m.followup.sort((a, b) => a.followUpDate!.localeCompare(b.followUpDate!));
  return m;
}

// ── the commitments ledger ──────────────────────────────────────────────────
//
// Every promise and request between you and someone, from the same tasks (no
// separate records to keep in step). Yours to keep: what you promised and what
// they asked of you. Theirs: what you handed to them and what they owe you.
// Each is outstanding, overdue, renegotiated (its date moved from the first
// one), fulfilled or cancelled; a task with two people is a line for each.

export type CommitmentState = 'outstanding' | 'overdue' | 'renegotiated' | 'fulfilled' | 'cancelled';
export const STATE_LABEL: Record<CommitmentState, string> = {
  outstanding: 'Outstanding', overdue: 'Overdue', renegotiated: 'Renegotiated', fulfilled: 'Kept', cancelled: 'Cancelled',
};

export interface Commitment {
  task: Task;
  personId: Ref;
  bucket: 'promised' | 'requested' | 'delegated' | 'owed';
  side: 'mine' | 'theirs';
  /** when it's due now (its deadline, or the date it's expected) */
  due: string | null;
  /** the first date it was due, when that's changed */
  movedFrom: string | null;
  state: CommitmentState;
  /** since when it's stood (for oldest first) */
  since: string;
}

/** When a commitment is due: its deadline, or the date it's expected. */
export const dueOf = (t: Pick<Task, 'deadlineDate' | 'expectedBy'>): string | null => t.deadlineDate ?? t.expectedBy;

export function commitmentState(t: Task, today: string): { state: CommitmentState; movedFrom: string | null } {
  const due = dueOf(t);
  const movedFrom = t.firstDueDate && t.firstDueDate !== due ? t.firstDueDate : null;
  if (t.status === 'done') return { state: 'fulfilled', movedFrom };
  if (TERMINAL.has(t.status)) return { state: 'cancelled', movedFrom };
  if (due && due < today) return { state: 'overdue', movedFrom };
  return { state: movedFrom ? 'renegotiated' : 'outstanding', movedFrom };
}

export interface Ledger { mine: Commitment[]; theirs: Commitment[] }

/** The ledger, for everyone or one person. Open ones oldest first, then closed ones newest first. */
export function ledger(tasks: Task[], selfId: Ref | null, today: string, personId: Ref | null = null): Ledger {
  const out: Ledger = { mine: [], theirs: [] };
  for (const t of tasks) {
    if (t.deletedAt || t.kind === 'occurrence') continue;
    const people = [...new Set(t.people.map((p) => String(p.personId)))]
      .filter((p) => !same(p, selfId) && (personId === null || same(p, personId)));
    for (const p of people) {
      const pid = t.people.find((x) => String(x.personId) === p)!.personId;
      const b = bucketOf(t, pid, selfId);
      if (b !== 'promised' && b !== 'requested' && b !== 'delegated' && b !== 'owed') continue;
      const { state, movedFrom } = commitmentState(t, today);
      const c: Commitment = { task: t, personId: pid, bucket: b, side: OWE_SIDE[b] === 'mine' ? 'mine' : 'theirs', due: dueOf(t), movedFrom, state, since: t.waitingSince ?? t.createdAt };
      (c.side === 'mine' ? out.mine : out.theirs).push(c);
    }
  }
  const order = (a: Commitment, b: Commitment) => {
    const openA = a.state !== 'fulfilled' && a.state !== 'cancelled', openB = b.state !== 'fulfilled' && b.state !== 'cancelled';
    if (openA !== openB) return openA ? -1 : 1;
    return openA ? a.since.localeCompare(b.since) : (b.task.completedAt ?? '').localeCompare(a.task.completedAt ?? '');
  };
  out.mine.sort(order); out.theirs.sort(order);
  return out;
}

// ── what needs a look, when someone else has it ─────────────────────────────

/** Waiting this many days is longer than usual, whatever it is. */
export const LONG_WAIT_DAYS = 14;

export interface WaitSignals {
  /** past the date it was expected (or due) */
  overdue: boolean;
  /** a follow-up is due today or earlier */
  followUp: boolean;
  /** waiting for LONG_WAIT_DAYS or more */
  long: boolean;
  /** whole days it's been waiting */
  days: number;
}

export function waitSignals(t: Task, today: string, zone: string, rollover: string): WaitSignals {
  // the day it started waiting, by your day (handed off at 1 AM: the day you were finishing)
  const sinceDay = logicalDate(new Date(t.waitingSince ?? t.createdAt), zone, rollover);
  const days = Math.max(0, daysBetween(sinceDay, today));
  const due = dueOf(t);
  return { overdue: !!due && due < today, followUp: !!t.followUpDate && t.followUpDate <= today, long: days >= LONG_WAIT_DAYS, days };
}
