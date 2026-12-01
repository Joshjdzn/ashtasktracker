// People, and what's between you: what you promised them, what they asked of
// you, what you're waiting on them for, and what you're doing together. A
// person page is where "did I ever send Mom that recipe?" gets answered.

import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Users, UserPlus } from 'lucide-react';
import { CHANNELS, CHANNEL_LABEL, TERMINAL, type Person, type Ref, type Role, type Task } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { BUCKETS, BUCKET_LABEL, OWE_SIDE, bucketOf, type Bucket } from '../../../shared/tasks/commitments';
import { addDays } from '../../../shared/time/civil';
import { useData, useDay } from '../store/react';
import { liveTasks, peopleList } from '../store/select';
import { Lane, Rows } from '../components/Lists';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead } from '../components/ui';
import { initials } from '../format';
import { NameEdit } from './Projects';

const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));

/** Everything between you and one person, each task in exactly one place (shared/tasks/commitments.ts). */
function between(tasks: Task[], data: ReturnType<typeof useData>, personId: Ref) {
  const id = canon(data, personId);
  const selfId = [...data.people.values()].find((p) => p.isSelf)?.id ?? null;
  const by = Object.fromEntries(BUCKETS.map((b) => [b, [] as Task[]])) as Record<Bucket, Task[]>;
  for (const t of tasks) {
    if (TERMINAL.has(t.status)) continue;
    const b = bucketOf({ ...t, people: t.people.map((p) => ({ ...p, personId: canon(data, p.personId) })) }, id, selfId);
    if (b) by[b].push(t);
  }
  const done = tasks.filter((t) => t.status === 'done' && t.people.some((p) => sameRef(data, p.personId, personId)));
  return { by, done, mine: by.promised.length + by.requested.length + by.for.length, theirs: by.delegated.length + by.owed.length };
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
            const owe = b.mine;
            return (
              <Link key={String(p.id)} to={`/people/${String(p.id)}`} className="person-card">
                <span className="avatar" aria-hidden>{initials(p.name)}</span>
                <span className="pc-body">
                  <b>{p.name}</b>
                  <span className="pc-meta">
                    {owe > 0 && <span className="mchip pink tnum">You owe {owe}</span>}
                    {b.theirs > 0 && <span className="mchip lavender tnum">They owe {b.theirs}</span>}
                    {b.by.followup.length > 0 && <span className="mchip cyan tnum">Follow up {b.by.followup.length}</span>}
                    {!owe && !b.theirs && !b.by.followup.length && <span className="dim">{b.by.together.length ? `${b.by.together.length} together` : 'Nothing open'}</span>}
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
  { role: 'for', label: 'For them' },
  { role: 'promised_to', label: 'I promised them' },
  { role: 'requester', label: 'They asked me' },
  { role: 'responsible', label: 'They’re doing it' },
  { role: 'waiting_on', label: 'They owe me' },
  { role: 'involved', label: 'Together' },
];

export function PersonPage() {
  const { id } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const p = find(data, data.people, id ? toRef(id) : null);
  const [role, setRole] = useState<Role>('promised_to');
  const scope = p ? { defaults: { people: [{ personId: p.id, role }], ...(role === 'waiting_on' || role === 'responsible' ? { followUpDate: addDays(day.today, 2) } : {}) }, label: `${p.name} · ${ROLE_CHOICES.find((r) => r.role === role)!.label}` } : null;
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
          <CaptureBox scope={scope} compact placeholder={role === 'waiting_on' ? `What does ${p.name} owe you?` : role === 'requester' ? `What did ${p.name} ask you?` : role === 'promised_to' ? `What did you promise ${p.name}? (add “by fri”)` : role === 'responsible' ? `What is ${p.name} doing for you?` : role === 'for' ? `What are you doing for ${p.name}?` : `What are you doing with ${p.name}?`} />
        </div>
        {BUCKETS.filter((k) => b.by[k].length).map((k) => (
          <Lane key={k} title={k === 'delegated' ? `${p.name} is doing` : k === 'owed' ? `${p.name} owes you` : BUCKET_LABEL[k]} tone={OWE_SIDE[k] === 'mine' ? 'pink' : OWE_SIDE[k] === 'theirs' ? 'lavender' : k === 'followup' ? 'cyan' : undefined} count={b.by[k].length}>
            <Rows tasks={b.by[k]} day={day} />
          </Lane>
        ))}
        {BUCKETS.every((k) => !b.by[k].length) && (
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
