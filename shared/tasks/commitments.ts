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

const same = (a: Ref | null, b: Ref | null) => a !== null && b !== null && String(a) === String(b);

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
