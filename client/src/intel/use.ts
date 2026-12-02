// The rules in shared/intel/, run on this device's own copy of your records:
// what deserves attention, suggestions, the briefing. Offline as well as
// online, with no AI and no request to the server; the same answers the server
// gives in the morning agenda.

import { useMemo } from 'react';
import { world, type World } from '../../../shared/intel/world';
import { recommend, type Recommendation } from '../../../shared/intel/focus';
import { detect, shown, type Suggestion } from '../../../shared/intel/detect';
import { briefing, type Briefing } from '../../../shared/intel/briefing';
import { type Data, canon } from '../store/local';
import { useData, useDay } from '../store/react';
import { availabilityOf, liveCalendars } from '../calendar/use';

const uuid = () => globalThis.crypto.randomUUID();

export function worldOf(data: Data, day: ReturnType<typeof useDay>): World {
  return world({
    day, tasks: [...data.tasks.values()].filter((t) => !t.deletedAt), projects: [...data.projects.values()], areas: [...data.areas.values()],
    people: [...data.people.values()], calendars: liveCalendars(data), events: [...data.events.values()], links: [...data.links.values()],
    blocks: [...data.blocks.values()], routines: [...data.routines.values()], availability: availabilityOf(data), health: data.settings.projectHealth ?? null,
    key: (r) => String(canon(data, r)), newKey: uuid,
  });
}

/** The world, rebuilt when your data changes or the clock moves on (every half minute). */
export function useWorld(): World {
  const data = useData();
  const day = useDay();
  return useMemo(() => worldOf(data, day), [data, day]);
}

export function useRecommendations(max = Infinity): Recommendation[] {
  const w = useWorld();
  return useMemo(() => recommend(w, max), [w, max]);
}

/** Suggestions you haven't set aside; `all` includes the ones you have. */
export function useSuggestions(): { shown: Suggestion[]; all: Suggestion[] } {
  const w = useWorld();
  const data = useData();
  return useMemo(() => {
    const all = detect(w);
    return { all, shown: shown(all, data.suggestions, w.day.today) };
  }, [w, data.suggestions]);
}

export function useBriefing(): Briefing {
  const w = useWorld();
  const { shown: list } = useSuggestions();
  const data = useData();
  return useMemo(() => briefing(w, data.suggestions, list), [w, data.suggestions, list]);
}
