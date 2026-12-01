// Nudge: you followed up on something someone else has. It records that you
// did (a note on them and on the task, with what you said if you like) and
// when to follow up next. It sends nothing to anyone and makes no new task.

import { useState } from 'react';
import { Send } from 'lucide-react';
import type { Ref, Task } from '../../../shared/tasks/model';
import { addDays } from '../../../shared/time/civil';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { dayLabel } from '../format';
import { Button, Dialog } from './ui';

/** Who a follow-up on this task is with: the person it waits on, else the first one named. */
export function nudgeWith(t: Task): Ref | null {
  return t.people.find((p) => p.role === 'responsible' || p.role === 'waiting_on')?.personId ?? t.people.find((p) => p.role !== 'involved')?.personId ?? null;
}

export function NudgeButton({ t, label = 'Followed up', variant = 'sm' }: { t: Task; label?: string; variant?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`btn ${variant}`} onClick={() => setOpen(true)}><Send aria-hidden />{label}</button>
      {open && <NudgeDialog t={t} onClose={() => setOpen(false)} />}
    </>
  );
}

export function NudgeDialog({ t, onClose }: { t: Task; onClose: () => void }) {
  const act = useActions();
  const data = useData();
  const day = useDay();
  const who = nudgeWith(t);
  const name = who != null ? find(data, data.people, who)?.name : undefined;
  const cadence = t.followUpEveryDays ?? 3;
  const [note, setNote] = useState('');
  const [next, setNext] = useState<string | null>(addDays(day.today, cadence));
  const save = () => { act.nudge(t, { personId: who, note, next }); onClose(); };
  const choices: [string, string | null][] = [[`In ${cadence} days`, addDays(day.today, cadence)], ['In a week', addDays(day.today, 7)], ['In two weeks', addDays(day.today, 14)], ['No more follow-ups', null]];
  return (
    <Dialog open onClose={onClose} title={name ? `You followed up with ${name}` : 'You followed up'} sub={`On “${t.title}”. This only records it: nothing is sent.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
      <div className="stack s3">
        <label className="field">
          <span className="lbl">What you said, or what they said <span className="opt">(optional)</span></span>
          <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Texted him; he’ll book it by Friday." aria-label="Note" autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
        </label>
        <div className="field">
          <span className="lbl" id="nudge-next">Follow up again</span>
          <div className="seg wrap" role="radiogroup" aria-labelledby="nudge-next">
            {choices.map(([label, d]) => <button key={label} role="radio" aria-checked={next === d} className={next === d ? 'on' : ''} onClick={() => setNext(d)}>{label}</button>)}
          </div>
          <div className="inline-form">
            <label className="small dim" htmlFor="nudge-date">On</label>
            <input id="nudge-date" className="input sm" type="date" min={day.today} value={next ?? ''} onChange={(e) => setNext(e.target.value || null)} />
            {next && <span className="dim small">{dayLabel(next, day.today)}</span>}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
