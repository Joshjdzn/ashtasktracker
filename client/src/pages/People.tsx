// People, and what's between you: what you promised them, what they asked of
// you, what you're waiting on them for, and what you're doing together. A
// person page is where "did I ever send Mom that recipe?" gets answered.

import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Users, UserPlus } from 'lucide-react';
import { CHANNELS, CHANNEL_LABEL, TERMINAL, type Person, type Ref, type Role, type Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks, peopleList } from '../store/select';
import { Lane, Rows } from '../components/Lists';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead } from '../components/ui';
import { initials } from '../format';
import { NameEdit } from './Projects';

const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));

function between(tasks: Task[], data: ReturnType<typeof useData>, personId: Ref) {
  const roles = (t: Task) => t.people.filter((p) => sameRef(data, p.personId, personId)).map((p) => p.role);
  const open = tasks.filter((t) => !TERMINAL.has(t.status) && roles(t).length);
  return {
    promised: open.filter((t) => roles(t).includes('promised_to')),
    asked: open.filter((t) => roles(t).includes('requester') && !roles(t).includes('promised_to')),
    waiting: open.filter((t) => roles(t).some((r) => r === 'waiting_on' || r === 'responsible')),
    together: open.filter((t) => roles(t).every((r) => r === 'involved')),
    done: tasks.filter((t) => t.status === 'done' && roles(t).length),
  };
}

export function PeoplePage() {
  const data = useData();
  const act = useActions();
  const [name, setName] = useState<string | null>(null);
  useCaptureScope(null);
  const people = peopleList(data).filter((p) => !p.isSelf);
  const live = liveTasks(data);
  return (
    <>
      <PageHead title="People" sub="What you owe, and what you’re owed." tools={<Button variant="primary" icon={<UserPlus aria-hidden />} onClick={() => setName('')}>Add a person</Button>} />
      <div className="stack s4">
        {name !== null && (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name"
                onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { act.person.create(name.trim()); setName(''); } if (e.key === 'Escape') setName(null); }} />
              <Button variant="primary" disabled={!name.trim()} onClick={() => { act.person.create(name.trim()); setName(''); }}>Add</Button>
              <Button variant="ghost" onClick={() => setName(null)}>Done</Button>
            </div>
          </div>
        )}
        {!people.length && name === null && (
          <div className="panel"><Empty icon={<Users aria-hidden />} title="No one here yet" action={<Button variant="primary" onClick={() => setName('')}>Add a person</Button>}>
            Type <b>@Name</b> when adding a task (“send the recipe for @Mom”, “waiting on @Landlord for the deposit”), and they appear here with everything between you.
          </Empty></div>
        )}
        <div className="people-grid">
          {people.map((p) => {
            const b = between(live, data, p.id);
            const owe = b.promised.length + b.asked.length;
            return (
              <Link key={String(p.id)} to={`/people/${String(p.id)}`} className="person-card">
                <span className="avatar" aria-hidden>{initials(p.name)}</span>
                <span className="pc-body">
                  <b>{p.name}</b>
                  <span className="pc-meta">
                    {owe > 0 && <span className="mchip pink tnum">You owe {owe}</span>}
                    {b.waiting.length > 0 && <span className="mchip lavender tnum">Waiting on {b.waiting.length}</span>}
                    {!owe && !b.waiting.length && <span className="dim">{b.together.length ? `${b.together.length} together` : 'Nothing open'}</span>}
                  </span>
                </span>
              </Link>
            );
          })}
        </div>
      </div>
    </>
  );
}

const ROLE_CHOICES: { role: Role; label: string }[] = [
  { role: 'promised_to', label: 'I promised them' },
  { role: 'requester', label: 'They asked me' },
  { role: 'waiting_on', label: 'I’m waiting on them' },
  { role: 'involved', label: 'Together' },
];

export function PersonPage() {
  const { id } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const p = find(data, data.people, id ? toRef(id) : null);
  const [role, setRole] = useState<Role>('promised_to');
  const scope = p ? { defaults: { people: [{ personId: p.id, role }], ...(role === 'waiting_on' ? { status: 'waiting' as const } : {}) }, label: `${p.name} · ${ROLE_CHOICES.find((r) => r.role === role)!.label}` } : null;
  useCaptureScope(scope);
  const b = useMemo(() => (p ? between(liveTasks(data), data, p.id) : null), [p, data]);
  if (!p || !b || p.deletedAt) return <Empty icon={<Users aria-hidden />} title="That person isn’t here" action={<Link className="btn" to="/people">Everyone</Link>} />;
  return (
    <>
      <PageHead crumbs={<Link to="/people">People</Link>} title={<NameEdit value={p.name} onSave={(name) => act.person.update(p, { name })} label="Name" />} tools={<PersonTools p={p} />} />
      <div className="stack s4">
        <div className="panel capture-panel">
          <div className="seg role-seg" role="radiogroup" aria-label="What kind of task">
            {ROLE_CHOICES.map((r) => <button key={r.role} role="radio" aria-checked={role === r.role} className={role === r.role ? 'on' : ''} onClick={() => setRole(r.role)}>{r.label}</button>)}
          </div>
          <CaptureBox scope={scope} compact placeholder={role === 'waiting_on' ? `What are you waiting on ${p.name} for?` : role === 'requester' ? `What did ${p.name} ask you?` : role === 'promised_to' ? `What did you promise ${p.name}?` : `What are you doing with ${p.name}?`} />
        </div>
        {b.promised.length > 0 && <Lane title="You promised" tone="pink" count={b.promised.length}><Rows tasks={b.promised} day={day} /></Lane>}
        {b.asked.length > 0 && <Lane title="They asked you" tone="pink" count={b.asked.length}><Rows tasks={b.asked} day={day} /></Lane>}
        {b.waiting.length > 0 && <Lane title={`Waiting on ${p.name}`} tone="lavender" count={b.waiting.length}><Rows tasks={b.waiting} day={day} /></Lane>}
        {b.together.length > 0 && <Lane title="Together" count={b.together.length}><Rows tasks={b.together} day={day} /></Lane>}
        {!b.promised.length && !b.asked.length && !b.waiting.length && !b.together.length && (
          <div className="panel"><Empty title={`Nothing open with ${p.name}`}>Add something above, or type <b>@{p.name.split(' ')[0]}</b> when adding a task anywhere.</Empty></div>
        )}
        {b.done.length > 0 && <Lane title="Done recently" tone="mint" count={b.done.length} collapsible defaultOpen={false}><Rows tasks={b.done} day={day} /></Lane>}
      </div>
    </>
  );
}

function PersonTools({ p }: { p: Person }) {
  const act = useActions();
  const [rel, setRel] = useState(p.relationship);
  return (
    <>
      <input className="input compact" value={rel} placeholder="Relationship (friend, landlord…)" aria-label="Relationship" onChange={(e) => setRel(e.target.value)}
        onBlur={() => { if (rel !== p.relationship) act.person.update(p, { relationship: rel.trim() }); }} />
      <label className="sr-only" htmlFor="pref-channel">Usually reached by</label>
      <select id="pref-channel" className="select compact" value={p.preferredChannel ?? ''} onChange={(e) => act.person.update(p, { preferredChannel: (e.target.value || null) as Person['preferredChannel'] })}>
        <option value="">Reach them by…</option>
        {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
      </select>
    </>
  );
}
