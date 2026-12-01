// A list of commitments (shared/tasks/commitments.ts ledger): what it is, with
// whom, when it's due (and the date it moved from, if it moved), and where it
// stands. Yours can be kept from here; theirs can be nudged.

import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { type Commitment, STATE_LABEL } from '../../../shared/tasks/commitments';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { dayLabel, dayOfInstant } from '../format';
import { NudgeButton } from './Nudge';
import { useOpenTask } from './TaskRow';

const TONE: Record<Commitment['state'], string> = { outstanding: 'plain', overdue: 'red', renegotiated: 'yellow', fulfilled: 'mint', cancelled: 'plain' };
const KIND: Record<Commitment['bucket'], string> = { promised: 'You promised', requested: 'They asked', delegated: 'Handed off', owed: 'They owe you' };

export function CommitmentRows({ list, showPerson = true, empty }: { list: Commitment[]; showPerson?: boolean; empty: string }) {
  if (!list.length) return <p className="dim small">{empty}</p>;
  return <ul className="commit-list">{list.map((c) => <CommitmentRow key={`${String(c.task.id)}:${String(c.personId)}`} c={c} showPerson={showPerson} />)}</ul>;
}

function CommitmentRow({ c, showPerson }: { c: Commitment; showPerson: boolean }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const openTask = useOpenTask();
  const who = showPerson ? find(data, data.people, c.personId) : undefined;
  const open = c.state !== 'fulfilled' && c.state !== 'cancelled';
  return (
    <li className={`commit-row state-${c.state}`}>
      <button className="wr-main" onClick={() => openTask(c.task.id)}>
        <span className="wr-title">{c.task.title}</span>
        <span className="tmeta">
          {who && <Link className={`mchip ${c.side === 'mine' ? 'pink' : 'lavender'}`} to={`/people/${String(who.id)}`} onClick={(e) => e.stopPropagation()}>{who.name}</Link>}
          <span className="mchip plain">{KIND[c.bucket]}</span>
          <span className={`mchip ${TONE[c.state]}`}>{STATE_LABEL[c.state]}{c.state === 'fulfilled' && c.task.completedAt ? ` ${dayLabel(dayOfInstant(c.task.completedAt, day), day.today).toLowerCase()}` : ''}</span>
          {c.due && <span className={`mchip ${c.state === 'overdue' ? 'red' : ''}`}>{c.side === 'mine' ? 'Due' : 'Expected'} {dayLabel(c.due, day.today).toLowerCase()}</span>}
          {c.movedFrom && <span className="mchip yellow">Moved from {dayLabel(c.movedFrom, day.today).toLowerCase()}</span>}
          {open && c.task.followUpDate && <span className={`mchip ${c.task.followUpDate <= day.today ? 'salmon' : 'cyan'}`}>Follow up {dayLabel(c.task.followUpDate, day.today).toLowerCase()}</span>}
        </span>
      </button>
      {open && (
        <span className="wr-actions">
          {c.side === 'theirs' ? <NudgeButton t={c.task} /> : <button className="btn sm" onClick={() => act.complete(c.task)} aria-label={`Kept: ${c.task.title}`}><Check aria-hidden />Kept</button>}
        </span>
      )}
    </li>
  );
}
