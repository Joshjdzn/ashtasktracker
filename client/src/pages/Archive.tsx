// The archive: everything you've finished (newest first), and the trash
// (kept for 30 days, then removed for good; backups still have it).
// These come from the server a page at a time, so they need a connection.

import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArchiveRestore, CheckCircle2, CloudOff, Trash2 } from 'lucide-react';
import type { Task } from '../../../shared/tasks/model';
import { api, ApiError } from '../api';
import { useActions } from '../store/actions';
import { useData, useDay, useStore } from '../store/react';
import { Rows } from '../components/Lists';
import { useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, ErrorState, Loading, PageHead } from '../components/ui';
import { ago } from '../format';

export function ArchivePage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'trash' ? 'trash' : 'done';
  const day = useDay();
  const act = useActions();
  const store = useStore();
  const data = useData();
  useCaptureScope(null);
  const q = useInfiniteQuery({
    queryKey: ['archive', view],
    queryFn: ({ pageParam }) => api<{ tasks: Task[]; next: string | null }>(`/api/archive?view=${view}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const fetched = q.data?.pages.flatMap((p) => p.tasks) ?? [];
  // what you open from here can be shown and changed like any other task
  useEffect(() => { if (q.data) store.adopt(q.data.pages.flatMap((p) => p.tasks)); }, [q.data, store]);
  // the device's copy is newer once you've changed something here
  const tasks = fetched.map((t) => data.tasks.get(String(t.id)) ?? t).filter((t) => (view === 'trash' ? !!t.deletedAt : !t.deletedAt && t.status === 'done'));
  const switchTo = (v: string) => { const p = new URLSearchParams(params); p.set('view', v); p.delete('task'); setParams(p, { replace: true }); };

  return (
    <>
      <PageHead title="Archive" tools={(
        <div className="seg" role="tablist" aria-label="Show">
          <button role="tab" aria-selected={view === 'done'} className={view === 'done' ? 'on' : ''} onClick={() => switchTo('done')}><CheckCircle2 aria-hidden />Done</button>
          <button role="tab" aria-selected={view === 'trash'} className={view === 'trash' ? 'on' : ''} onClick={() => switchTo('trash')}><Trash2 aria-hidden />Trash</button>
        </div>
      )} sub={view === 'trash' ? 'Kept for 30 days, then removed for good.' : 'Everything you’ve finished, newest first.'} />
      <div className="panel">
        {q.isPending ? <Loading />
          : q.error ? (q.error instanceof ApiError && q.error.code === 'offline'
            ? <Empty icon={<CloudOff aria-hidden />} title="The archive needs a connection">Your current tasks are on this device; finished and deleted ones stay on the server.</Empty>
            : <ErrorState error={q.error} retry={() => void q.refetch()} />)
            : !tasks.length ? <Empty icon={view === 'trash' ? <Trash2 aria-hidden /> : <CheckCircle2 aria-hidden />} title={view === 'trash' ? 'The trash is empty' : 'Nothing finished yet'} />
              : view === 'done'
                ? <Rows tasks={tasks} day={day} />
                : (
                  <ul className="trash-list">
                    {tasks.map((t) => (
                      <li key={String(t.id)}>
                        <span className="tt">{t.title}</span>
                        <span className="dim small">Deleted {ago(t.deletedAt!)}</span>
                        <Button variant="sm" icon={<ArchiveRestore aria-hidden />} onClick={() => act.restore([t.id], `Restored “${t.title}”`)}>Restore</Button>
                      </li>
                    ))}
                  </ul>
                )}
        {q.hasNextPage && <div className="load-more"><Button onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>Show older</Button></div>}
      </div>
    </>
  );
}
