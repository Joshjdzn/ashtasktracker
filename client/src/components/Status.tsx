// Settings → Status: what needs you, read from the server (server/status.ts).
// The sidebar's Settings link shows a mark while anything here needs you.

import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { StatusItem, SystemStatus } from '../../../shared/api';
import { api } from '../api';
import { ago } from '../format';
import { Button, ErrorState, Loading, Panel } from './ui';

export function useStatus() {
  return useQuery({ queryKey: ['status'], queryFn: () => api<SystemStatus>('/api/status'), staleTime: 5 * 60_000, refetchInterval: 15 * 60_000 });
}

const GROUPS: StatusItem['group'][] = ['Backups', 'Background jobs', 'Connections', 'Notifications', 'AI'];
const STATE_TEXT: Record<StatusItem['state'], string> = { ok: 'Working', attention: 'Needs you', off: 'Not set up' };

function Row({ item }: { item: StatusItem }) {
  const when = item.at ? (item.state === 'attention' && !item.detail.startsWith('Hasn’t') ? `Last tried ${ago(item.at)}` : `Last worked ${ago(item.at)}`) : null;
  return (
    <li className={`status-row ${item.state}`}>
      <i className={`status-dot ${item.state}`} aria-hidden />
      <div className="status-text">
        <p><b>{item.title}</b> <span className="status-state">{STATE_TEXT[item.state]}</span></p>
        <p className="small">{item.detail}</p>
        {(when || item.link) && <p className="dim small">{when}{when && item.link ? ' · ' : ''}{item.link && <Link to={item.link}>Open its settings</Link>}</p>}
      </div>
    </li>
  );
}

export function StatusSettings() {
  const q = useStatus();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const s = q.data;
  return (
    <>
      <Panel title={s.attention ? `${s.attention} ${s.attention === 1 ? 'thing needs' : 'things need'} you` : 'Everything is working'}>
        <p className="small">
          {s.attention ? 'Each one says what happened and what to do. Anything else here recovers by itself.' : 'Backups, background jobs and your connections are running as they should.'}
        </p>
        <p className="dim small">Checked {ago(s.checkedAt)}. Ash Tasks {s.version}, data version {s.schemaVersion}.</p>
        <div><Button variant="sm" busy={q.isFetching} onClick={() => void q.refetch()}>Check again</Button></div>
      </Panel>
      {GROUPS.map((g) => {
        const items = s.items.filter((i) => i.group === g);
        return items.length ? (
          <Panel key={g} title={g}>
            <ul className="status-list">{items.map((i) => <Row key={i.id} item={i} />)}</ul>
          </Panel>
        ) : null;
      })}
    </>
  );
}
