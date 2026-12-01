// Commitments: every promise and request between you and other people, from
// your tasks and the people on them (nothing to keep up to date by hand). What
// you owe others, and what they owe you, each outstanding, overdue,
// renegotiated (with the date it moved from), kept or cancelled. Kept and
// cancelled reads the whole history from the server, a page at a time, by
// words, person, side and state (the device keeps only two weeks of it).

import { useEffect, useMemo, useRef, useState } from 'react';
import { Handshake } from 'lucide-react';
import type { Task } from '../../../shared/tasks/model';
import { api } from '../api';
import { type Commitment, type CommitmentState, ledger } from '../../../shared/tasks/commitments';
import { useData, useDay, useStore } from '../store/react';
import { peopleList, storedTasks } from '../store/select';
import { canon } from '../store/local';
import { CommitmentRows } from '../components/Commitments';
import { Button, Empty, PageHead, Panel, useOnline } from '../components/ui';

type Filter = 'open' | 'overdue' | 'renegotiated' | 'closed';
const FILTERS: [Filter, string][] = [['open', 'Open'], ['overdue', 'Overdue'], ['renegotiated', 'Moved'], ['closed', 'Kept and cancelled']];
const OPEN: ReadonlySet<CommitmentState> = new Set(['outstanding', 'overdue', 'renegotiated']);
const keep = (f: Filter) => (c: Commitment) => (f === 'open' ? OPEN.has(c.state) : f === 'closed' ? !OPEN.has(c.state) : f === 'renegotiated' ? !!c.movedFrom && OPEN.has(c.state) : c.state === f);

export function CommitmentsPage() {
  const data = useData();
  const day = useDay();
  const [filter, setFilter] = useState<Filter>('open');
  const L = useMemo(() => {
    const tasks = storedTasks(data).map((t) => ({ ...t, people: t.people.map((p) => ({ ...p, personId: canon(data, p.personId) })) }));
    return ledger(tasks, day.selfId, day.today);
  }, [data, day.selfId, day.today]);
  const mine = L.mine.filter(keep(filter)), theirs = L.theirs.filter(keep(filter));
  const count = (list: Commitment[], f: Filter) => list.filter(keep(f)).length;
  const overdue = count(L.mine, 'overdue') + count(L.theirs, 'overdue');
  return (
    <>
      <PageHead title="Commitments" sub={`What you owe (${count(L.mine, 'open')}) and what you’re owed (${count(L.theirs, 'open')}).${overdue ? ` ${overdue} overdue.` : ''}`} />
      <div className="stack s4">
        <div className="seg wrap" role="radiogroup" aria-label="Show">
          {FILTERS.map(([f, label]) => <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{label}<span className="tnum dim"> {count(L.mine, f) + count(L.theirs, f)}</span></button>)}
        </div>
        {filter === 'closed' ? <History recent={L} /> : !L.mine.length && !L.theirs.length ? (
          <div className="panel"><Empty icon={<Handshake aria-hidden />} title="No promises or requests yet">
            Type them as you’d say them: “promised @Mom the photos by fri”, “fix the shelf for @Sam” (asked by Sam), “@Ken owes me the slides”, “ask @Sam to book the van”.
          </Empty></div>
        ) : (
          <div className="ledger-grid">
            <Panel title="You owe" sub="What you promised, and what others asked of you.">
              <CommitmentRows list={mine} empty={filter === 'open' ? 'Nothing you owe anyone.' : 'None here.'} />
            </Panel>
            <Panel title="Owed to you" sub="What you handed off, and what others owe you.">
              <CommitmentRows list={theirs} empty={filter === 'open' ? 'Nobody owes you anything.' : 'None here.'} />
            </Panel>
          </div>
        )}
      </div>
    </>
  );
}

type Side = '' | 'mine' | 'theirs';
type Kept = '' | 'fulfilled' | 'cancelled';

/** Everything kept or cancelled, from the server: newest first, by words, person, side and state. */
function History({ recent }: { recent: { mine: Commitment[]; theirs: Commitment[] } }) {
  const data = useData();
  const day = useDay();
  const store = useStore();
  const online = useOnline();
  const [q, setQ] = useState('');
  const [person, setPerson] = useState('');
  const [side, setSide] = useState<Side>('');
  const [state, setState] = useState<Kept>('');
  const [pages, setPages] = useState<{ tasks: Task[]; next: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const params = (before?: string) => new URLSearchParams(Object.entries({ q: q.trim(), person, side, state, ...(before ? { before } : {}) }).filter(([, v]) => v)).toString();
  const load = (before?: string) => {
    setBusy(true); setError(null);
    api<{ tasks: Task[]; next: string | null }>(`/api/commitments/history?${params(before)}`).then((r) => {
      store.adopt(r.tasks);
      setPages((p) => (before && p ? { tasks: [...p.tasks, ...r.tasks], next: r.next } : r));
    }, (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  // the filters, after a short pause in typing (the latest load is read when it fires)
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (!online) return;
    const t = window.setTimeout(() => latest.current(), q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [q, person, side, state, online]);
  const L = useMemo(() => ledger((pages?.tasks ?? []).map((t) => ({ ...t, people: t.people.map((p) => ({ ...p, personId: canon(data, p.personId) })) })), day.selfId, day.today), [pages, data, day]);
  const kept = (list: Commitment[]) => list.filter((c) => c.state === 'fulfilled' || c.state === 'cancelled');
  return (
    <div className="stack s4">
      <div className="inline-form wrap history-filters">
        <input className="input sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search kept and cancelled" aria-label="Search kept and cancelled" />
        <select className="select compact" value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Person">
          <option value="">Everyone</option>{peopleList(data).filter((p) => !p.isSelf && typeof p.id === 'number').map((p) => <option key={String(p.id)} value={String(p.id)}>{p.name}</option>)}
        </select>
        <select className="select compact" value={side} onChange={(e) => setSide(e.target.value as Side)} aria-label="Side">
          <option value="">Both ways</option><option value="mine">You owed</option><option value="theirs">Owed to you</option>
        </select>
        <select className="select compact" value={state} onChange={(e) => setState(e.target.value as Kept)} aria-label="Kept or cancelled">
          <option value="">Kept and cancelled</option><option value="fulfilled">Kept</option><option value="cancelled">Cancelled</option>
        </select>
      </div>
      {!online && <p className="muted small">You’re offline, so this shows the last two weeks this device keeps. The whole history comes back with a connection.</p>}
      {error && <p className="muted small">{error}</p>}
      {(pages || !online) && (
        <div className="ledger-grid">
          {side !== 'theirs' && <Panel title="You owed" sub="Promises you kept or let go, and what others asked of you."><CommitmentRows list={kept(online ? L.mine : recent.mine)} empty="None here." /></Panel>}
          {side !== 'mine' && <Panel title="Owed to you" sub="What others did for you, or didn’t."><CommitmentRows list={kept(online ? L.theirs : recent.theirs)} empty="None here." /></Panel>}
        </div>
      )}
      {pages?.next && <div><Button busy={busy} onClick={() => load(pages.next!)}>Show older</Button></div>}
      {busy && !pages && <p className="muted small">Loading…</p>}
    </div>
  );
}
