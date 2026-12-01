// Focus: one task at a time, full screen, with nothing else on it. Work through
// one task or a queue (from a task's details, a selection, or Today's lanes).
// The timer is the ordinary one, kept by the server, so it carries on across
// reloads, devices and lost connections; pausing stops it (what's recorded is
// kept) and resuming starts a new stretch. "Interrupted" pauses and lets you
// jot down what came up without leaving. The queue lives on this device; on
// another device, Focus opens on whatever the timer is running for.

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, Flag, Pause, Play, SkipForward, X, Zap } from 'lucide-react';
import { TERMINAL, type Ref, type Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay, useStore } from '../store/react';
import { childIndex } from '../store/select';
import { elapsed, RecordedTime } from '../components/Timer';
import { Button, Dialog, Empty } from '../components/ui';
import { useOpenTask } from '../components/TaskRow';
import { whenInline, whenLabel } from '../format';

const KEY = (uid: number) => `at.focus:${uid}`;
interface Saved { queue: string[]; at: number }
const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as `k:${string}`));

function readQueue(uid: number): Saved | null {
  try { const v = localStorage.getItem(KEY(uid)); return v ? (JSON.parse(v) as Saved) : null; } catch { return null; }
}
function writeQueue(uid: number, s: Saved | null) {
  try { if (s) localStorage.setItem(KEY(uid), JSON.stringify(s)); else localStorage.removeItem(KEY(uid)); } catch { /* private mode: the queue lasts this visit */ }
}

/** Start focusing on these tasks (in this order). */
export function focusPath(tasks: Ref[]): string {
  return `/focus?tasks=${tasks.map(String).map(encodeURIComponent).join(',')}`;
}

export function FocusPage() {
  const store = useStore();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [saved, setSaved] = useState<Saved | null>(() => {
    const fromUrl = params.get('tasks');
    if (fromUrl) return { queue: fromUrl.split(',').filter(Boolean).map(decodeURIComponent), at: 0 };
    return readQueue(store.userId);
  });
  const [interrupted, setInterrupted] = useState(false);
  const [note, setNote] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const openTask = useOpenTask();

  // the queue is remembered on this device (a reload or coming back picks up where you were)
  useEffect(() => { writeQueue(store.userId, saved); if (params.get('tasks')) setParams({}, { replace: true }); }, [saved, store.userId, params, setParams]);
  // distraction-free: the app's frame steps back while you focus
  useEffect(() => { document.body.classList.add('focusing'); return () => document.body.classList.remove('focusing'); }, []);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);

  // no queue here: follow the timer if it's running (started on another device, say)
  const queue = useMemo(() => {
    const q = saved?.queue ?? [];
    if (!q.length && data.timer) return [String(data.timer.taskId)];
    return q;
  }, [saved, data.timer]);
  const tasks = queue.map((r) => find(data, data.tasks, toRef(r))).filter((t): t is Task => !!t && !t.deletedAt);
  const index = Math.min(saved?.at ?? 0, Math.max(0, tasks.length - 1));
  const task = tasks[index];
  const go = (i: number) => setSaved({ queue: tasks.map((t) => String(t.id)), at: Math.max(0, Math.min(i, tasks.length - 1)) });
  const exit = () => { setSaved(null); navigate(-1); };

  if (!task) {
    return (
      <div className="focus-wrap">
        <div className="focus-top"><h1 className="focus-count">Focus</h1><Link className="icon-btn" to="/" aria-label="Leave focus"><X aria-hidden /></Link></div>
        <Empty icon={<Zap aria-hidden />} title="Nothing to focus on" action={<Link className="btn" to="/">Back to Today</Link>}>
          Start from a task’s details (Focus), select a few and choose Focus, or use Focus on Today’s lanes.
        </Empty>
      </div>
    );
  }

  const running = !!data.timer && sameRef(data, data.timer.taskId, task.id);
  const otherRunning = !!data.timer && !running ? find(data, data.tasks, data.timer.taskId) : undefined;
  const done = TERMINAL.has(task.status);
  const subtasks = (childIndex(data).get(String(task.id)) ?? []).filter((t) => !t.deletedAt);
  const left = tasks.filter((t) => !TERMINAL.has(t.status)).length;
  const next = () => { if (index < tasks.length - 1) go(index + 1); };
  const finish = () => {
    if (running) act.timer.stop();
    if (!done) act.complete(task);
    if (index < tasks.length - 1) go(index + 1);
  };

  return (
    <div className="focus-wrap" aria-label="Focus">
      <div className="focus-top">
        <span className="focus-count">{tasks.length > 1 ? `Focus · ${index + 1} of ${tasks.length}${left ? ` · ${left} left` : ''}` : 'Focus'}</span>
        <button className="icon-btn" onClick={exit} aria-label="Leave focus"><X aria-hidden /></button>
      </div>

      <main className="focus-main">
        <h1 className={`focus-title ${done ? 'done' : ''}`}>{task.title}</h1>
        <div className="tmeta focus-meta">
          {task.deadlineDate && <span className="mchip yellow"><Flag aria-hidden />Due {whenInline(task.deadlineDate, task.deadlineTime, day.today)}</span>}
          {task.scheduledDate && <span className="mchip">{whenLabel(task.scheduledDate, task.scheduledTime, day.today)}</span>}
          {done && <span className="mchip mint"><Check aria-hidden />Done</span>}
        </div>

        <section className="focus-clock" aria-label="Timer">
          <div className="focus-elapsed tnum" role="timer">{running && data.timer ? elapsed(now - Date.parse(data.timer.startedAt)) : '0:00'}</div>
          <RecordedTime task={task} compact />
          <div className="focus-controls">
            {running
              ? <Button variant="salmon" icon={<Pause aria-hidden />} onClick={() => act.timer.stop()}>Pause</Button>
              : <Button variant="primary" icon={<Play aria-hidden />} disabled={done} onClick={() => act.timer.start(task)}>{task.trackedMin ? 'Resume' : 'Start'}</Button>}
            <Button icon={<Zap aria-hidden />} onClick={() => { if (running) act.timer.stop(); setInterrupted(true); }}>Interrupted</Button>
          </div>
          {otherRunning && <p className="dim small">The timer is running for “{otherRunning.title}”. Starting here stops that one (its time is kept).</p>}
        </section>

        {task.checklist.length > 0 && (
          <section className="focus-block" aria-label="Checklist">
            <h2>Checklist <span className="dim tnum">{task.checklist.filter((c) => c.done).length}/{task.checklist.length}</span></h2>
            <ul className="focus-list">
              {task.checklist.map((c) => (
                <li key={String(c.id)}><label className="check"><input type="checkbox" checked={c.done} onChange={() => act.checklist.toggle(task, c)} /><span className={c.done ? 'struck' : ''}>{c.text}</span></label></li>
              ))}
            </ul>
          </section>
        )}
        {subtasks.length > 0 && (
          <section className="focus-block" aria-label="Subtasks">
            <h2>Subtasks <span className="dim tnum">{subtasks.filter((s) => s.completedAt).length}/{subtasks.length}</span></h2>
            <ul className="focus-list">
              {subtasks.map((s) => (
                <li key={String(s.id)}><label className="check"><input type="checkbox" checked={s.status === 'done'} onChange={() => act.toggle(s)} /><span className={s.status === 'done' ? 'struck' : ''}>{s.title}</span></label></li>
              ))}
            </ul>
          </section>
        )}
        {task.description.trim() && (
          <section className="focus-block" aria-label="Notes">
            <h2>Notes</h2>
            <p className="focus-notes">{task.description}</p>
          </section>
        )}
        <button className="link small" onClick={() => openTask(task.id)}>Edit details</button>
      </main>

      <div className="focus-bar">
        <button className="icon-btn" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous task"><ChevronLeft aria-hidden /></button>
        <Button variant="primary" icon={<Check aria-hidden />} onClick={finish} disabled={done && index === tasks.length - 1}>{done ? 'Next' : 'Done'}</Button>
        {tasks.length > 1 && <Button icon={<SkipForward aria-hidden />} onClick={next} disabled={index === tasks.length - 1}>Later</Button>}
        <button className="icon-btn" onClick={next} disabled={index === tasks.length - 1} aria-label="Next task"><ChevronRight aria-hidden /></button>
      </div>

      <Dialog open={interrupted} onClose={() => setInterrupted(false)} title="Interrupted" sub="The timer’s paused and what you’ve done is kept. Jot down what came up, then get back to it."
        footer={<>
          <Button onClick={() => setInterrupted(false)}>Not now</Button>
          <Button variant="primary" icon={<Play aria-hidden />} onClick={() => {
            if (note.trim()) act.create({ title: note.trim() }, `Added “${note.trim()}” to your Inbox`);
            setNote(''); setInterrupted(false);
            if (!done) act.timer.start(task);
          }}>Back to it</Button>
        </>}>
        <input className="input" aria-label="What came up" placeholder="What came up? (goes to your Inbox)" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      </Dialog>
    </div>
  );
}
