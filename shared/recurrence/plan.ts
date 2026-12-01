// Planned occurrences: slots with their windows, as both the server (when it
// materialises) and the device (to show what's coming, offline) see them.
// A civil date that doesn't exist in the zone (Samoa skipped 12/30/2011) has
// no occurrence, rather than a duplicate of the next day's.

import type { CivilDate } from '../time/civil';
import { civilOf, resolve } from '../time/zone';
import { expand, type PauseRange, type Slot } from './expand';
import { nextDue, type LastOccurrence } from './next';
import type { RuleVersion } from './rule';
import { afterWindow, type Window, type WindowCtx, windowOf, zoneOf } from './window';

export interface Planned { slot: Slot; window: Window }

/** Does this civil date exist in the zone? (noon resolves back to the same date) */
export function dateExists(date: CivilDate, zone: string): boolean {
  return civilOf(resolve(date, '12:00', zone), zone).date === date;
}

export function plan(versions: RuleVersion[], pauses: PauseRange[], from: CivilDate, to: CivilDate, ctx: WindowCtx): Planned[] {
  return expand(versions, pauses, from, to, ctx.weekStart)
    .filter((slot) => dateExists(slot.date, zoneOf(slot.version.spec, ctx)))
    .map((slot) => ({ slot, window: windowOf(slot, ctx) }));
}

/** The next occurrence of an after-completion rule (there's only ever one open). */
export function planNext(version: RuleVersion, last: LastOccurrence | null, today: CivilDate, ctx: WindowCtx): Planned {
  const n = nextDue(version.spec, last, today);
  const slot: Slot = { date: n.date, time: version.spec.afterAt, label: null, key: n.key, version };
  return { slot, window: afterWindow(version.spec, n.date, ctx) };
}

