// The running timer, wherever you are: what's being timed, for how long, and a
// stop button. Minutes toward a duration target count when it stops; for any
// other task the time is kept with it.

import { useEffect, useState } from 'react';
import { Play, Square, Timer as TimerIcon } from 'lucide-react';
import type { Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData } from '../store/react';
import { minutesLabel } from '../format';

function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

export function TimerChip({ compact }: { compact?: boolean }) {
  const data = useData();
  const act = useActions();
  const now = useTick(!!data.timer);
  if (!data.timer) return null;
  const t = find(data, data.tasks, data.timer.taskId);
  const ms = now - Date.parse(data.timer.startedAt);
  const title = t?.title ?? 'A task';
  const stop = () => {
    const min = Math.round(ms / 60_000);
    act.timer.stop(t?.measure === 'duration' ? `${minutesLabel(Math.max(1, min))} added to “${title}”.` : `Timer stopped: ${minutesLabel(Math.max(1, min))} on “${title}”.`);
  };
  return (
    <div className={`timer-chip ${compact ? 'compact' : ''}`} role="timer" aria-label={`Timing ${title}: ${elapsed(ms)}`}>
      <TimerIcon aria-hidden />
      {!compact && <span className="tc-title">{title}</span>}
      <b className="tnum">{elapsed(ms)}</b>
      <button className="tc-stop" onClick={stop} aria-label={`Stop timing ${title}`}><Square aria-hidden /></button>
    </div>
  );
}

/** Start or stop timing a task (from its details). */
export function TimerToggle({ task }: { task: Task }) {
  const data = useData();
  const act = useActions();
  const running = !!data.timer && sameRef(data, data.timer.taskId, task.id);
  if (task.completedAt && !running) return null;
  return running
    ? <button className="icon-btn on-timer" onClick={() => act.timer.stop('Timer stopped.')} aria-label="Stop the timer" title="Stop the timer"><Square aria-hidden /></button>
    : <button className="icon-btn" onClick={() => act.timer.start(task)} aria-label="Time this task" title={data.timer ? 'Time this instead (stops the other timer)' : 'Time this task'}><Play aria-hidden /></button>;
}

/** Recorded minutes on a task, counting the timer while it runs on it (live). */
export function useRecorded(task: Task): { minutes: number; running: boolean } {
  const data = useData();
  const running = !!data.timer && sameRef(data, data.timer.taskId, task.id);
  const now = useTick(running);
  const extra = running && data.timer ? Math.max(0, Math.floor((now - Date.parse(data.timer.startedAt)) / 60_000)) : 0;
  return { minutes: task.trackedMin + extra, running };
}

/** "1 h 20 min recorded of about 2 h", with quick ways to add time you spent without the timer. */
export function RecordedTime({ task, compact }: { task: Task; compact?: boolean }) {
  const act = useActions();
  const { minutes, running } = useRecorded(task);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState('');
  const over = task.estimateMin ? minutes > task.estimateMin : false;
  return (
    <div className={`recorded ${compact ? 'compact' : ''}`}>
      <span className="rec-read">
        <b className="tnum">{minutes ? minutesLabel(minutes) : 'Nothing yet'}</b>
        {minutes > 0 && <span className="muted"> recorded</span>}
        {task.estimateMin ? <span className={over ? 'rec-over' : 'muted'}> of about {minutesLabel(task.estimateMin)}</span> : null}
        {running && <span className="mchip cyan rec-live">Timing</span>}
      </span>
      {!compact && (adding ? (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); const n = Math.round(Number(value)); if (n) act.timer.add(task, n); setAdding(false); setValue(''); }}>
          <input className="input sm" inputMode="numeric" aria-label="Minutes to add (negative to take off)" placeholder="Minutes" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <button className="btn sm" type="submit">Add</button>
          <button className="btn sm ghost" type="button" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      ) : (
        <span className="rec-actions">
          <button className="btn sm" onClick={() => act.timer.add(task, 15)}>+15 min</button>
          <button className="btn sm ghost" onClick={() => setAdding(true)}>Add time…</button>
        </span>
      ))}
    </div>
  );
}
