// A dated notes log: on a person, a project or a task. Writing one is a line
// and Enter (a call, a message, something they said), no task needed. Each
// note can be edited, re-dated or deleted (with Undo), and the log can be
// searched once it's long. A follow-up logged with Nudge shows here too.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquareText, Pencil, Phone, Search, Send, Trash2, Users, Reply, NotebookPen } from 'lucide-react';
import { FOLLOWED_UP, NOTE_KIND_LABEL, type Note, type NoteKind, type Ref } from '../../../shared/tasks/model';
import { civilOf, resolve } from '../../../shared/time/zone';
import { scorer } from '../../../shared/search/fuzzy';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { clock, dayInline, dayLabel, dayOfInstant } from '../format';
import { Button } from './ui';
import { useOpenTask } from './TaskRow';

const ICON: Record<NoteKind, typeof NotebookPen> = { note: NotebookPen, follow_up: Send, call: Phone, message: MessageSquareText, meeting: Users, replied: Reply };
const ADDABLE: NoteKind[] = ['note', 'call', 'message', 'meeting'];

export function NotesLog({ on, notes, placeholder, showLinks = true }: {
  on: { personId?: Ref; taskId?: Ref; projectId?: Ref }; notes: Note[]; placeholder: string; showLinks?: boolean;
}) {
  const act = useActions();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<NoteKind>('note');
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return notes;
    const score = scorer(qq);
    return notes.filter((n) => n.body.toLowerCase().includes(qq) || score(n.body) > 0.35);
  }, [notes, q]);
  const add = () => { if (!text.trim()) return; act.note.add(on, text.trim(), kind); setText(''); };
  return (
    <div className="notes-log">
      <div className="note-add">
        <div className="seg note-kind" role="radiogroup" aria-label="What kind of note">
          {ADDABLE.map((k) => <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{NOTE_KIND_LABEL[k]}</button>)}
        </div>
        <div className="inline-form">
          <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label="New note"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } }} />
          <Button variant="primary" onClick={add} disabled={!text.trim()}>Add</Button>
        </div>
      </div>
      {notes.length > 5 && (
        <label className="note-search"><Search aria-hidden /><input className="input sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search these notes" aria-label="Search notes" /></label>
      )}
      {list.length === 0 ? (notes.length ? <p className="muted small">No notes match “{q}”.</p> : null) : (
        <ol className="note-list">{list.map((n) => <NoteItem key={String(n.key ?? n.id)} n={n} showLinks={showLinks} on={on} />)}</ol>
      )}
    </div>
  );
}

function NoteItem({ n, showLinks, on }: { n: Note; showLinks: boolean; on: { personId?: Ref; taskId?: Ref; projectId?: Ref } }) {
  const act = useActions();
  const data = useData();
  const day = useDay();
  const openTask = useOpenTask();
  const [edit, setEdit] = useState<{ body: string; date: string } | null>(null);
  const Icon = ICON[n.kind];
  const local = civilOf(new Date(n.notedAt), day.tz);
  // links to what else the note is about (not to the page it's on)
  const task = showLinks && n.taskId != null && !(on.taskId != null && sameRef(data, n.taskId, on.taskId)) ? find(data, data.tasks, n.taskId) : undefined;
  const person = showLinks && n.personId != null && !(on.personId != null && sameRef(data, n.personId, on.personId)) ? find(data, data.people, n.personId) : undefined;
  const save = () => {
    if (!edit) return;
    const changes: { body?: string; notedAt?: string } = {};
    if (edit.body.trim() && edit.body.trim() !== n.body) changes.body = edit.body.trim();
    if (edit.date && edit.date !== local.date) changes.notedAt = resolve(edit.date, local.time, day.tz).toISOString();
    if (Object.keys(changes).length) act.note.update(n, changes);
    setEdit(null);
  };
  return (
    <li className={`note kind-${n.kind}`}>
      <span className="note-ic" aria-hidden><Icon /></span>
      <div className="note-main">
        <div className="note-head">
          <span className="note-kind-label">{NOTE_KIND_LABEL[n.kind]}</span>
          <time className="dim small" dateTime={n.notedAt}>{dayLabel(dayOfInstant(n.notedAt, day), day.today)} · {clock(n.notedAt, day.tz)}</time>
          {person && <Link className="mchip pink" to={`/people/${String(person.id)}`}>{person.name}</Link>}
          {task && <button className="mchip plain btnish" onClick={() => openTask(task.id)}>{task.title}</button>}
        </div>
        {edit ? (
          <div className="stack s2">
            <textarea className="notes-edit" autoFocus rows={3} value={edit.body} aria-label="Note" onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
            <div className="inline-form">
              <label className="small dim" htmlFor={`nd-${String(n.id)}`}>Date</label>
              <input id={`nd-${String(n.id)}`} className="input sm" type="date" value={edit.date} max={day.today} onChange={(e) => setEdit({ ...edit, date: e.target.value })} />
              <Button variant="primary sm" onClick={save}>Save</Button>
              <Button variant="ghost sm" onClick={() => setEdit(null)}>Cancel</Button>
            </div>
          </div>
        ) : (
          n.kind === 'follow_up' && n.body === FOLLOWED_UP ? null : <p className="note-body">{n.body}</p>
        )}
      </div>
      {!edit && (
        <span className="note-tools">
          <button className="icon-btn sm" aria-label={`Edit the note from ${dayInline(local.date, day.today)}`} onClick={() => setEdit({ body: n.body, date: local.date })}><Pencil aria-hidden /></button>
          <button className="icon-btn sm" aria-label={`Delete the note from ${dayInline(local.date, day.today)}`} onClick={() => act.note.remove(n)}><Trash2 aria-hidden /></button>
        </span>
      )}
    </li>
  );
}
