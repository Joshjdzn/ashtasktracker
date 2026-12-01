// Nudge: you followed up on something someone else has. It records that you
// did (a note on them and on the task, with what you said if you like) and
// when to follow up next. It sends nothing to anyone and makes no new task.
// If you keep their phone or email, it can draft a message for you to copy or
// open in your own app (Messages, WhatsApp, email); you send it yourself.

import { useState } from 'react';
import { Copy, ExternalLink, Phone, Send } from 'lucide-react';
import { appLinks, draftMessage } from '../../../shared/people/contact';
import type { Ref, Task } from '../../../shared/tasks/model';
import { addDays } from '../../../shared/time/civil';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { dayInline, dayLabel } from '../format';
import { Button, Dialog, useToast } from './ui';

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
  const toast = useToast();
  const person = who != null ? find(data, data.people, who) : undefined;
  const [draft, setDraft] = useState(() => draftMessage(t, name, t.expectedBy ? dayInline(t.expectedBy, day.today) : undefined));
  const [drafting, setDrafting] = useState(false);
  const links = person ? appLinks(person, draft, t.title) : [];
  // what you sent becomes the note (yours to change), so the log says what was said
  const used = () => { if (!note.trim()) setNote(draft); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(draft); toast({ kind: 'ok', message: 'Copied. Paste it wherever you reach them.' }); used(); }
    catch { toast({ kind: 'error', message: 'Couldn’t copy here. Select the text and copy it yourself.' }); }
  };
  const save = () => { act.nudge(t, { personId: who, note, next }); onClose(); };
  const choices: [string, string | null][] = [[`In ${cadence} days`, addDays(day.today, cadence)], ['In a week', addDays(day.today, 7)], ['In two weeks', addDays(day.today, 14)], ['No more follow-ups', null]];
  return (
    <Dialog open onClose={onClose} title={name ? `You followed up with ${name}` : 'You followed up'} sub={`On “${t.title}”. This only records it: nothing is sent.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
      <div className="stack s3">
        {person && (drafting ? (
          <div className="field draft">
            <span className="lbl">A message to {name} <span className="opt">(sent by you, from your app)</span></span>
            <textarea className="input" rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Draft message" />
            <div className="inline-form wrap">
              <Button variant="sm" icon={<Copy aria-hidden />} onClick={() => { void copy(); }}>Copy</Button>
              {links.map((l) => (
                <a key={l.kind} className="btn sm" href={l.href} target={l.kind === 'whatsapp' ? '_blank' : undefined} rel="noopener noreferrer" onClick={used}>
                  {l.kind === 'call' ? <Phone aria-hidden /> : <ExternalLink aria-hidden />}{l.label}
                </a>
              ))}
            </div>
            {!links.length && <p className="dim small">Add {name}’s phone or email on their page to open it in Messages, WhatsApp or email.</p>}
          </div>
        ) : <div><button className="link small" onClick={() => setDrafting(true)}>Draft a message to {name}</button></div>)}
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
