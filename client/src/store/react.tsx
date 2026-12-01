// The store in React: one per signed-in account, read with useSyncExternalStore
// so every screen shows the same data and re-renders when it changes.

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { DayContext } from '../../../shared/tasks/state';
import type { FilterContext } from '../../../shared/tasks/filter';
import { logicalDate } from '../../../shared/time/logicalday';
import { civilOf } from '../../../shared/time/zone';
import type { Ref, Task } from '../../../shared/tasks/model';
import { useBoot } from '../components/Shell';
import { useToast } from '../components/ui';
import type { Data } from './local';
import { Store, purgeOtherAccounts } from './store';

const StoreCtx = createContext<Store | null>(null);

export function StoreProvider({ userId, children }: { userId: number; children: ReactNode }) {
  const toast = useToast();
  const { me } = useBoot();
  const [store] = useState(() => new Store(userId));
  useEffect(() => { store.setTime({ zone: me.currentTz, rollover: me.dayRollover, weekStart: me.weekStart }); }, [store, me.currentTz, me.dayRollover, me.weekStart]);
  useEffect(() => { store.onNotice = (n) => toast({ kind: n.kind, message: n.message }); }, [store, toast]);
  useEffect(() => {
    void store.open();
    // anything left on this device by another account goes (its changes can't be sent as you)
    void purgeOtherAccounts(userId).then((n) => {
      if (n) toast({ kind: 'ok', message: `${n} unsaved change${n === 1 ? '' : 's'} left on this device by another account ${n === 1 ? 'was' : 'were'} removed.` });
    });
    return () => store.close();
  }, [store, userId, toast]);
  // a change that couldn't be written down anywhere lives only in this tab: ask before closing it
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => { if (store.state.unsaved > 0) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [store]);
  return <StoreCtx.Provider value={store}>{children}</StoreCtx.Provider>;
}

export function useStore(): Store {
  const s = useContext(StoreCtx);
  if (!s) throw new Error('useStore outside the store provider');
  return s;
}

export function useData(): Data {
  const s = useStore();
  return useSyncExternalStore(s.subscribe, () => s.view);
}

export function useSyncState() {
  const s = useStore();
  return useSyncExternalStore(s.subscribe, () => s.state);
}

/** The time now, refreshed every half minute (lanes and "overdue" move with it). */
export function useNow(every = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), every);
    return () => window.clearInterval(t);
  }, [every]);
  return now;
}

/** Your day: the logical date, zone, rollover, and which person is you. */
export function useDay(): DayContext & { time: string } {
  const { me } = useBoot();
  const data = useData();
  const now = useNow();
  const selfId = useMemo(() => [...data.people.values()].find((p) => p.isSelf)?.id ?? null, [data.people]);
  return useMemo(() => ({
    now, today: logicalDate(now, me.currentTz, me.dayRollover), tz: me.currentTz, rollover: me.dayRollover,
    selfId, weekStart: me.weekStart, time: civilOf(now, me.currentTz).time,
  }), [now, me.currentTz, me.dayRollover, me.weekStart, selfId]);
}

/** Everything the filter language needs to read your tasks. */
export function useFilterCtx(): FilterContext {
  const day = useDay();
  const data = useData();
  return useMemo(() => ({
    ...day,
    areas: data.areas as Map<Ref, { name: string }>,
    projects: data.projects as Map<Ref, { name: string; areaId: Ref | null; sections: { id: Ref; name: string }[] }>,
    people: data.people as Map<Ref, { name: string }>,
    tasksById: data.tasks as Map<Ref, Task>,
  }), [day, data]);
}
