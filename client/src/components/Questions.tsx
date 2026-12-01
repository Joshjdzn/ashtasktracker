// Routines that asked you something (shared/recurrence/ask.ts): an *ask*
// occurrence whose time ended undone, or more open than you allow. Nothing
// happens to them until you answer here (on the Inbox, and in the weekly
// review). Each answer is one Undo.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleHelp } from 'lucide-react';
import { questions, type Question } from '../../../shared/recurrence/ask';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { routineList } from '../store/select';
import { dayInline } from '../format';
import { DatePanel } from './DatePanel';
import { Popover, usePopover } from './Popover';
import { Button } from './ui';

export function useQuestions(): Question[] {
  const data = useData();
  const day = useDay();
  return useMemo(() => questions(routineList(data), [...data.tasks.values()], day.now, (t) => {
    if (t.spawnedProjectId == null) return false;
    const p = find(data, data.projects, t.spawnedProjectId);
    return !p || !!p.deletedAt || !!p.archivedAt || p.status === 'done';
  }), [data, day.now]);
}

export function QuestionsPanel() {
  const list = useQuestions();
  if (!list.length) return null;
  return (
    <section className="panel questions" aria-label="Routines asking you">
      <div className="group-head"><CircleHelp aria-hidden /><h2>Routines asking you</h2><span className="lane-count tnum">{list.length}</span></div>
      <p className="muted small">Their time ended before they were done. Nothing happens to them until you choose.</p>
      <ul className="question-list">{list.map((q) => <QuestionRow key={String(q.task.id)} q={q} />)}</ul>
    </section>
  );
}

function QuestionRow({ q }: { q: Question }) {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const move = usePopover();
  const [busy, setBusy] = useState(false);
  const t = q.task;
  const project = t.spawnedProjectId != null ? find(data, data.projects, t.spawnedProjectId) : undefined;
  const open = project ? [...data.tasks.values()].filter((x) => sameRef(data, x.projectId, project.id) && !x.deletedAt && !x.completedAt).length : 0;
  const when = t.scheduledDate ? dayInline(t.scheduledDate, day.today) : '';
  const once = (fn: () => void) => () => { if (busy) return; setBusy(true); fn(); };
  return (
    <li className="question">
      <div className="q-main">
        {project ? <Link to={`/projects/${String(project.id)}`}><b>{project.name}</b></Link> : <b>{t.title}</b>}
        <span className="muted small">
          {q.why === 'cap' ? `${q.open} of ${q.routine.title} are open, more than the ${q.routine.carryCap} you allow. This is the oldest.`
            : project ? `Its time ended with ${open} ${open === 1 ? 'step' : 'steps'} open.` : `From ${when}; its time ended before it was done.`}
        </span>
      </div>
      <div className="q-actions">
        {project ? <>
          <Button variant="sm" onClick={once(() => act.occurrence.keep(t))}>Keep going</Button>
          <Button variant="sm" onClick={once(() => act.project.update(project, { status: 'done' }, `Finished ${project.name}`))}>Mark it done</Button>
          <Button variant="sm ghost" onClick={once(() => { act.project.archive(project, true); act.occurrence.skip(t); })}>Archive it</Button>
        </> : <>
          <Button variant="sm" onClick={once(() => act.occurrence.keep(t, day.today))}>Do it today</Button>
          <Button variant="sm" ref={move.anchor} onClick={move.toggle}>Move to…</Button>
          <Button variant="sm ghost" onClick={once(() => act.occurrence.skip(t))}>Skip it</Button>
          <Popover anchor={move.anchor} open={move.open} onClose={move.hide} label="Move to" width={330}>
            <DatePanel kind="scheduled" withTime={false} value={null} onPick={(v) => { move.hide(); act.occurrence.keep(t, v.date); }} />
          </Popover>
        </>}
      </div>
    </li>
  );
}
