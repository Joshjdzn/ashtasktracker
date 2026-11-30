// Which snapshots to keep (Ash Health's ladder): everything from the last 2 days,
// then the newest of each day for 30 days, the newest of each week for 6
// months, and up to 30 pinned. The newest snapshot is always kept.

import { addDays, weekdayOf } from '../../shared/time/civil';
import { civilOf } from '../../shared/time/zone';

export interface SnapshotMeta {
  id: number;
  createdAt: string;
  pinned: boolean;
}

const DAY = 86_400_000;

export function snapshotsToKeep(list: SnapshotMeta[], now: Date, zone: string): Set<number> {
  const keep = new Set<number>();
  const newestFirst = [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (newestFirst[0]) keep.add(newestFirst[0].id);
  newestFirst.filter((s) => s.pinned).slice(0, 30).forEach((s) => keep.add(s.id));

  const seenDays = new Set<string>(), seenWeeks = new Set<string>();
  for (const s of newestFirst) {
    const age = now.getTime() - Date.parse(s.createdAt);
    const day = civilOf(new Date(s.createdAt), zone).date;
    const week = addDays(day, -((weekdayOf(day) + 6) % 7)); // the Monday of its week
    if (age <= 2 * DAY) keep.add(s.id);
    else if (age <= 30 * DAY) {
      if (!seenDays.has(day)) keep.add(s.id);
    } else if (age <= 183 * DAY) {
      if (!seenWeeks.has(week)) keep.add(s.id);
    }
    seenDays.add(day);
    seenWeeks.add(week);
  }
  return keep;
}
