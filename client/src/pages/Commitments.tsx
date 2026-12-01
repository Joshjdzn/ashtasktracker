// Commitments: every promise and request between you and other people, from
// your tasks and the people on them (nothing to keep up to date by hand). What
// you owe others, and what they owe you, each outstanding, overdue,
// renegotiated (with the date it moved from), kept or cancelled.

import { useMemo, useState } from 'react';
import { Handshake } from 'lucide-react';
import { type Commitment, type CommitmentState, ledger } from '../../../shared/tasks/commitments';
import { useData, useDay } from '../store/react';
import { storedTasks } from '../store/select';
import { canon } from '../store/local';
import { CommitmentRows } from '../components/Commitments';
import { Empty, PageHead, Panel } from '../components/ui';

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
        {!L.mine.length && !L.theirs.length ? (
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
