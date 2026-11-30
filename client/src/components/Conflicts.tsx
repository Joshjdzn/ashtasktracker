// When a change from this device meets a newer change from another one, the
// newer one is kept and you decide: keep yours, or keep theirs. Nothing is
// overwritten without asking.

import { GitMerge } from 'lucide-react';
import { useActions } from '../store/actions';
import { useDay, useSyncState } from '../store/react';
import { dayLabel, timeLabel } from '../format';
import { Button } from './ui';

const FIELD: Record<string, string> = {
  title: 'title', description: 'notes', status: 'status', priority: 'priority', scheduledDate: 'date', scheduledTime: 'time', deadlineDate: 'deadline',
  deadlineTime: 'deadline time', availableDate: 'available-from date', projectId: 'project', sectionId: 'section', areaId: 'area', tags: 'tags', people: 'people',
  name: 'name', outcome: 'outcome', estimateMin: 'time needed', durationMin: 'length', waitingFor: 'what it waits for', channel: 'reply channel', necessity: 'must/optional',
};

function show(v: unknown, today: string): string {
  if (v == null || v === '') return 'nothing';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return dayLabel(v, today);
  if (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v)) return timeLabel(v);
  if (Array.isArray(v)) return v.length ? `${v.length} item${v.length === 1 ? '' : 's'}` : 'none';
  const s = String(v);
  return s.length > 40 ? `“${s.slice(0, 38)}…”` : `“${s}”`;
}

export function Conflicts() {
  const { conflicts } = useSyncState();
  const act = useActions();
  const day = useDay();
  if (!conflicts.length) return null;
  return (
    <div className="conflicts" role="region" aria-label="Changes to decide">
      {conflicts.slice(-3).map((c) => (
        <div key={c.id} className="conflict">
          <GitMerge aria-hidden />
          <div className="conflict-body">
            <b>Changed on another device</b>
            <p>The {FIELD[c.field] ?? c.field} of “{c.title}” was changed elsewhere before your change arrived.</p>
            <p className="dim">Yours: {show(c.mine, day.today)} · Now: {show(c.theirs, day.today)}</p>
            <div className="form-actions">
              <Button variant="sm salmon" onClick={() => act.resolveConflict(c, 'mine')}>Keep mine</Button>
              <Button variant="sm" onClick={() => act.resolveConflict(c, 'theirs')}>Keep theirs</Button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
