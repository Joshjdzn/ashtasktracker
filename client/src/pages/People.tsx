// People, and everything between you. A person's page is the one place for
// them: a dated notes log, what you owe them and what they owe you (with dates,
// and what moved), follow-ups, other things you're doing with them, important
// dates (a birthday, with a reminder and a prep task), and what's been done.
// Adding someone takes a name; the rest is there when you need it.

import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, Cake, CalendarHeart, ChevronDown, MoreHorizontal, Trash2, Users, UserPlus } from 'lucide-react';
import { CATEGORY_LABEL, CHANNELS, CHANNEL_LABEL, CONTACT_KINDS, CONTACT_KIND_LABEL, type Contact, type ContactKind, ContactSchema, PERSON_CATEGORIES, TERMINAL, type Person, type PersonCategory, type Ref, type Role, type Routine, type Task } from '../../../shared/tasks/model';
import { BUCKETS, BUCKET_LABEL, OWE_SIDE, bucketOf, ledger, type Bucket } from '../../../shared/tasks/commitments';
import { DATE_KINDS, type DateKind, kindOf, yearsText } from '../../../shared/people/dates';
import { dayReminder } from '../../../shared/notify';
import { plan } from '../../../shared/recurrence/plan';
import { pausesFor, versionsOf } from '../../../shared/recurrence/agenda';
import { addDays, daysBetween } from '../../../shared/time/civil';
import { api } from '../api';
import { useActions } from '../store/actions';
import { canon, find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { liveTasks, noteList, pauseList, peopleList, routineList, storedTasks } from '../store/select';
import { ctxOfDay } from '../store/routines';
import { Lane, Rows } from '../components/Lists';
import { CommitmentRows } from '../components/Commitments';
import { NotesLog } from '../components/Notes';
import { Menu, Popover, usePopover } from '../components/Popover';
import { CaptureBox, useCaptureScope } from '../components/QuickAdd';
import { Button, Empty, PageHead, Panel, useToast } from '../components/ui';
import { dayInline, dayOfInstant, initials, shortDay } from '../format';
import { NameEdit } from './Projects';

const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AHEAD: [number, string][] = [[0, 'not before'], [1, 'the day before'], [3, '3 days before'], [7, 'a week before'], [14, 'two weeks before']];
const PREP: [number, string][] = [[3, 'from 3 days before'], [7, 'from a week before'], [14, 'from two weeks before'], [30, 'from a month before']];
const KEEP_IN_TOUCH: [number | null, string][] = [[null, 'No reminder'], [14, 'Every two weeks'], [30, 'Every month'], [91, 'Every three months'], [182, 'Every six months']];

/** Everything open between you and one person, each task in exactly one place (shared/tasks/commitments.ts). */
function between(tasks: Task[], data: ReturnType<typeof useData>, personId: Ref, selfId: Ref | null) {
  const id = canon(data, personId);
  const by = Object.fromEntries(BUCKETS.map((b) => [b, [] as Task[]])) as Record<Bucket, Task[]>;
  for (const t of tasks) {
    if (TERMINAL.has(t.status)) continue;
    const b = bucketOf({ ...t, people: t.people.map((p) => ({ ...p, personId: canon(data, p.personId) })) }, id, selfId);
    if (b) by[b].push(t);
  }
  return { by, mine: by.promised.length + by.requested.length + by.for.length, theirs: by.delegated.length + by.owed.length };
}

/** Their important dates (the date routines, not their preps), with the next time each comes round. */
function datesOf(data: ReturnType<typeof useData>, p: Person, day: ReturnType<typeof useDay>) {
  const routines = routineList(data).filter((r) => r.personId != null && sameRef(data, r.personId, p.id));
  const pauses = pauseList(data);
  const next = (r: Routine) => plan(versionsOf(r), pausesFor(r, pauses), day.today, addDays(day.today, 400), ctxOfDay(day))[0]?.slot.date ?? null;
  return routines.filter((r) => r.prepFor == null).map((r) => ({
    r, next: next(r), prep: routines.find((x) => x.prepFor != null && sameRef(data, x.prepFor, r.id)) ?? null,
  })).sort((a, b) => (a.next ?? '9').localeCompare(b.next ?? '9'));
}

/** When you were last in touch: the latest note with them, or something done with them. */
function lastContact(data: ReturnType<typeof useData>, p: Person, day: { tz: string; rollover: string }): string | null {
  let last: string | null = null;
  for (const n of noteList(data)) if (n.personId != null && sameRef(data, n.personId, p.id)) { last = n.notedAt; break; }
  for (const t of storedTasks(data)) if (t.completedAt && t.people.some((x) => sameRef(data, x.personId, p.id)) && (!last || t.completedAt > last)) last = t.completedAt;
  return last ? dayOfInstant(last, day) : null;
}

export function PeoplePage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const [name, setName] = useState<string | null>(null);
  const [cat, setCat] = useState<PersonCategory | 'none' | null>(null);
  const [q, setQ] = useState('');
  useCaptureScope(null);
  const people = peopleList(data).filter((p) => !p.isSelf);
  const live = liveTasks(data);
  const used = PERSON_CATEGORIES.filter((c) => people.some((p) => p.category === c));
  const shown = people.filter((p) => (cat === null || (cat === 'none' ? !p.category : p.category === cat)) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));
  const catchUp = people.filter((p) => { if (!p.keepInTouchDays) return false; const l = lastContact(data, p, day); return !l || daysBetween(l, day.today) >= p.keepInTouchDays; });
  const soon = people.flatMap((p) => datesOf(data, p, day).filter((d) => d.next && daysBetween(day.today, d.next) <= 30).map((d) => ({ p, ...d })));
  return (
    <>
      <PageHead title="People" sub="What you owe, and what you’re owed." tools={<Button variant="primary" icon={<UserPlus aria-hidden />} onClick={() => setName('')}>Add a person</Button>} />
      <div className="stack s4">
        {name !== null && (
          <div className="panel">
            <div className="inline-form">
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name"
                onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { act.person.create(name.trim(), cat && cat !== 'none' ? { category: cat } : {}); setName(''); } if (e.key === 'Escape') setName(null); }} />
              <Button variant="primary" disabled={!name.trim()} onClick={() => { act.person.create(name.trim(), cat && cat !== 'none' ? { category: cat } : {}); setName(''); }}>Add</Button>
              <Button variant="ghost" onClick={() => setName(null)}>Done</Button>
            </div>
          </div>
        )}
        {!people.length && name === null && (
          <div className="panel"><Empty icon={<Users aria-hidden />} title="No one here yet" action={<Button variant="primary" onClick={() => setName('')}>Add a person</Button>}>
            Type <b>@Name</b> when adding a task (“send the recipe for @Mom”, “waiting on @Landlord for the deposit”), and they appear here with everything between you.
          </Empty></div>
        )}
        {(soon.length > 0 || catchUp.length > 0) && (
          <div className="people-heads">
            {soon.map(({ p, r, next }) => (
              <Link key={String(r.id)} to={`/people/${String(p.id)}`} className="mchip lavender btnish"><Cake aria-hidden />{r.title}: {next === day.today ? 'today' : dayInline(next!, day.today)}</Link>
            ))}
            {catchUp.map((p) => <Link key={String(p.id)} to={`/people/${String(p.id)}`} className="mchip cyan btnish">Catch up with {p.name}</Link>)}
          </div>
        )}
        {people.length > 0 && (
          <div className="people-filters">
            {used.length > 0 && (
              <div className="seg wrap" role="radiogroup" aria-label="Category">
                <button role="radio" aria-checked={cat === null} className={cat === null ? 'on' : ''} onClick={() => setCat(null)}>Everyone</button>
                {used.map((c) => <button key={c} role="radio" aria-checked={cat === c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{CATEGORY_LABEL[c]}</button>)}
                {people.some((p) => !p.category) && <button role="radio" aria-checked={cat === 'none'} className={cat === 'none' ? 'on' : ''} onClick={() => setCat('none')}>Not sorted</button>}
              </div>
            )}
            {people.length > 8 && <input className="input sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find someone" aria-label="Find someone" />}
          </div>
        )}
        <div className="people-grid">
          {shown.map((p) => {
            const b = between(live, data, p.id, day.selfId);
            return (
              <Link key={String(p.id)} to={`/people/${String(p.id)}`} className="person-card">
                <span className="avatar" aria-hidden>{initials(p.name)}</span>
                <span className="pc-body">
                  <b>{p.name}</b>
                  <span className="pc-meta">
                    {p.category && <span className="mchip plain">{CATEGORY_LABEL[p.category]}</span>}
                    {b.mine > 0 && <span className="mchip pink tnum">You owe {b.mine}</span>}
                    {b.theirs > 0 && <span className="mchip lavender tnum">They owe {b.theirs}</span>}
                    {b.by.followup.length > 0 && <span className="mchip cyan tnum">Follow up {b.by.followup.length}</span>}
                    {!b.mine && !b.theirs && !b.by.followup.length && !p.category && <span className="dim">{b.by.together.length ? `${b.by.together.length} together` : 'Nothing open'}</span>}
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
  { role: 'for', label: 'For them' },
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
  const b = useMemo(() => (p ? between(liveTasks(data), data, p.id, day.selfId) : null), [p, data, day.selfId]);
  const L = useMemo(() => {
    if (!p) return null;
    const tasks = storedTasks(data).map((t) => ({ ...t, people: t.people.map((x) => ({ ...x, personId: canon(data, x.personId) })) }));
    return ledger(tasks, day.selfId, day.today, canon(data, p.id));
  }, [p, data, day.selfId, day.today]);
  const notes = useMemo(() => (p ? noteList(data).filter((n) => n.personId != null && sameRef(data, n.personId, p.id)) : []), [p, data]);
  if (!p || !b || !L || p.deletedAt) return <Empty icon={<Users aria-hidden />} title="That person isn’t here" action={<Link className="btn" to="/people">Everyone</Link>} />;
  const open = (c: { state: string }) => c.state !== 'fulfilled' && c.state !== 'cancelled';
  const mineOpen = L.mine.filter(open), theirsOpen = L.theirs.filter(open);
  const others = (['for', 'followup', 'together'] as const).filter((k) => b.by[k].length);
  const dates = datesOf(data, p, day);
  const last = lastContact(data, p, day);
  const catchUp = p.keepInTouchDays && (!last || daysBetween(last, day.today) >= p.keepInTouchDays);
  return (
    <>
      <PageHead crumbs={<Link to="/people">People</Link>} title={<NameEdit value={p.name} onSave={(name) => act.person.update(p, { name })} label="Name" />} tools={<PersonTools p={p} />} />
      <div className="stack s4">
        {p.archivedAt && (
          <div className="device-alert" role="status"><Archive aria-hidden /><div><b>Archived.</b><p>{p.name} is out of your lists and suggestions; everything between you is kept.</p></div>
            <Button icon={<ArchiveRestore aria-hidden />} onClick={() => act.person.archive(p, false)}>Bring back</Button></div>
        )}
        <div className="person-summary">
          {p.category && <span className="mchip plain">{CATEGORY_LABEL[p.category]}</span>}
          {p.relationship && <span className="mchip plain">{p.relationship}</span>}
          <span className="mchip pink tnum">You owe {mineOpen.length}</span>
          <span className="mchip lavender tnum">They owe {theirsOpen.length}</span>
          {dates[0]?.next && <span className="mchip lavender"><CalendarHeart aria-hidden />{dates[0].r.title} {dates[0].next === day.today ? 'today' : dayInline(dates[0].next, day.today)}</span>}
          {catchUp && <span className="mchip cyan">Time to catch up{last ? ` (last ${dayInline(last, day.today)})` : ''}</span>}
        </div>

        <Panel title="Notes" sub={`A dated log: what was said, a call, a decision. Nothing needs to become a task.`}>
          <NotesLog on={{ personId: p.id }} notes={notes} placeholder={`A note about ${p.name} (Enter to add)`} />
        </Panel>

        <div className="ledger-grid">
          <Panel title={`You owe ${p.name}`} sub="What you promised, and what they asked of you.">
            <CommitmentRows list={mineOpen} showPerson={false} empty="Nothing right now." />
          </Panel>
          <Panel title={`${p.name} owes you`} sub="What you handed off, and what they owe you.">
            <CommitmentRows list={theirsOpen} showPerson={false} empty="Nothing right now." />
          </Panel>
        </div>

        <div className="panel capture-panel">
          <div className="seg role-seg wrap" role="radiogroup" aria-label="What kind of task">
            {ROLE_CHOICES.map((r) => <button key={r.role} role="radio" aria-checked={role === r.role} className={role === r.role ? 'on' : ''} onClick={() => setRole(r.role)}>{r.label}</button>)}
          </div>
          <CaptureBox scope={scope} compact placeholder={role === 'waiting_on' ? `What does ${p.name} owe you? (add “by fri”)` : role === 'requester' ? `What did ${p.name} ask you?` : role === 'promised_to' ? `What did you promise ${p.name}? (add “by fri”)` : role === 'responsible' ? `What is ${p.name} doing for you?` : role === 'for' ? `What are you doing for ${p.name}?` : `What are you doing with ${p.name}?`} />
        </div>

        {others.map((k) => (
          <Lane key={k} title={BUCKET_LABEL[k]} tone={OWE_SIDE[k] === 'mine' ? 'pink' : k === 'followup' ? 'cyan' : undefined} count={b.by[k].length}>
            <Rows tasks={b.by[k]} day={day} />
          </Lane>
        ))}

        <ImportantDates p={p} dates={dates} />
        <AboutPanel p={p} last={last} />
        <DonePanel p={p} kept={[...L.mine, ...L.theirs].filter((c) => !open(c))} />
      </div>
    </>
  );
}

function ImportantDates({ p, dates }: { p: Person; dates: ReturnType<typeof datesOf> }) {
  const act = useActions();
  const day = useDay();
  const [adding, setAdding] = useState(false);
  return (
    <Panel title="Important dates" sub="Birthdays, anniversaries, any date that matters. They come round every year, with reminders and an optional prep task."
      tools={!adding ? <Button variant="sm" icon={<CalendarHeart aria-hidden />} onClick={() => setAdding(true)}>Add a date</Button> : undefined}>
      {adding && <DateForm p={p} onDone={() => setAdding(false)} />}
      {!dates.length && !adding && <p className="dim small">None yet.</p>}
      <ul className="date-list">
        {dates.map(({ r, next, prep }) => {
          const reminders = (r.notify?.reminders ?? []).filter((x) => x.anchor === 'day').map((x) => dayReminder(x.offsetMin).daysBefore).filter((d) => d > 0);
          const years = next ? yearsText(kindOf(r.title), r.originDate, next) : null;
          return (
            <li key={String(r.id)}>
              <span className="date-main">
                <Link to={`/routines/${String(r.id)}`}><b>{r.title}</b></Link>
                <span className="muted small">
                  {next ? `${next === day.today ? 'Today' : `${shortDay(next)}, in ${daysBetween(day.today, next)} ${daysBetween(day.today, next) === 1 ? 'day' : 'days'}`}${years ? `: ${years}` : ''}` : 'No upcoming date'}
                  {' · '}reminder on the day{reminders.length ? ` and ${reminders.map((d) => (d === 7 ? 'a week' : d === 1 ? 'a day' : `${d} days`)).join(', ')} before` : ''}
                  {prep ? ` · prep: ${prep.title}` : ''}
                </span>
              </span>
              <button className="icon-btn sm" aria-label={`Remove ${r.title}`} onClick={() => act.routine.remove(r)}><Trash2 aria-hidden /></button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function DateForm({ p, onDone }: { p: Person; onDone: () => void }) {
  const act = useActions();
  const [kind, setKind] = useState<DateKind>('birthday');
  const [label, setLabel] = useState('');
  const [month, setMonth] = useState(1);
  const [dayN, setDayN] = useState(1);
  const [year, setYear] = useState('');
  const [ahead, setAhead] = useState(7);
  const [prep, setPrep] = useState(true);
  const [prepDays, setPrepDays] = useState(7);
  const [prepTitle, setPrepTitle] = useState(`Buy a gift for ${p.name}`);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const y = year.trim() ? Number(year) : null;
    if (y !== null && (!Number.isInteger(y) || y < 1900 || y > 2200)) { setError('Use a year like 1958, or leave it empty.'); return; }
    if (kind !== 'birthday' && !label.trim()) { setError('Say what the date is, e.g. “Wedding anniversary”.'); return; }
    const ref = act.importantDate.create(p, { kind, label, month, day: dayN, year: y, remindDaysBefore: ahead ? [ahead] : [], prep: prep && prepTitle.trim() ? { title: prepTitle.trim(), daysBefore: prepDays } : null });
    if (!ref) { setError('That date doesn’t exist.'); return; }
    onDone();
  };
  return (
    <div className="date-form stack s3">
      <div className="seg wrap" role="radiogroup" aria-label="What date">
        {DATE_KINDS.map((k) => <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k === 'birthday' ? 'Birthday' : k === 'anniversary' ? 'Anniversary' : 'Something else'}</button>)}
      </div>
      {kind !== 'birthday' && <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'anniversary' ? 'e.g. Mom and Dad’s anniversary' : 'e.g. Sam’s work anniversary'} aria-label="What it is" />}
      <div className="inline-form">
        <select className="select compact" value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
        <input className="input sm" type="number" min={1} max={31} value={dayN} onChange={(e) => setDayN(Number(e.target.value))} aria-label="Day" />
        <input className="input sm" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} placeholder="Year (if you know it)" aria-label="Year" />
      </div>
      <div className="inline-form">
        <label className="small dim" htmlFor="date-ahead">Remind me on the day, and</label>
        <select id="date-ahead" className="select compact" value={ahead} onChange={(e) => setAhead(Number(e.target.value))}>{AHEAD.map(([d, l]) => <option key={d} value={d}>{l}</option>)}</select>
      </div>
      <label className="check"><input type="checkbox" checked={prep} onChange={(e) => setPrep(e.target.checked)} /> A prep task</label>
      {prep && (
        <div className="inline-form">
          <input className="input" value={prepTitle} onChange={(e) => setPrepTitle(e.target.value)} aria-label="Prep task" />
          <select className="select compact" value={prepDays} onChange={(e) => setPrepDays(Number(e.target.value))} aria-label="From how long before">{PREP.map(([d, l]) => <option key={d} value={d}>{l}</option>)}</select>
        </div>
      )}
      {error && <p className="note bad" role="alert">{error}</p>}
      <div className="inline-form"><Button variant="primary" onClick={save}>Add the date</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}

function AboutPanel({ p, last }: { p: Person; last: string | null }) {
  const act = useActions();
  const day = useDay();
  const [about, setAbout] = useState(p.about);
  return (
    <Panel title={`About ${p.name}`}>
      <div className="stack s3">
        <textarea className="notes-edit" rows={3} value={about} onChange={(e) => setAbout(e.target.value)} onBlur={() => { if (about !== p.about) act.person.update(p, { about }, 'Saved'); }}
          placeholder="Anything worth remembering that isn’t dated: their partner’s name, what they like, how they prefer to be reached." aria-label={`About ${p.name}`} />
        <div className="inline-form">
          <label className="small dim" htmlFor="kit">Keep in touch</label>
          <select id="kit" className="select compact" value={p.keepInTouchDays ?? ''} onChange={(e) => act.person.update(p, { keepInTouchDays: e.target.value ? Number(e.target.value) : null }, 'Saved')}>
            {KEEP_IN_TOUCH.map(([d, l]) => <option key={l} value={d ?? ''}>{l}</option>)}
          </select>
          <span className="dim small">{last ? `Last in touch ${dayInline(last, day.today)}` : 'No notes or finished tasks with them yet'}</span>
        </div>
        <Contacts p={p} />
      </div>
    </Panel>
  );
}

/** Phones, emails, links and handles: kept here, used only by you (Nudge's drafts open them in your apps). */
function Contacts({ p }: { p: Person }) {
  const act = useActions();
  const toast = useToast();
  const [kind, setKind] = useState<ContactKind>('phone');
  const [value, setValue] = useState('');
  const [label, setLabel] = useState('');
  const add = () => {
    const c = ContactSchema.safeParse({ kind, value, label });
    if (!c.success) { toast({ kind: 'error', message: c.error.issues[0]?.message ?? 'That doesn’t look right.' }); return; }
    act.person.update(p, { contacts: [...p.contacts, c.data] }, `Added ${CONTACT_KIND_LABEL[kind].toLowerCase()} for ${p.name}`);
    setValue(''); setLabel('');
  };
  const href = (c: Contact) => (c.kind === 'phone' ? `tel:${c.value.replace(/[^\d+]/g, '')}` : c.kind === 'email' ? `mailto:${c.value}` : c.kind === 'link' ? c.value : undefined);
  return (
    <div className="stack s2">
      <span className="legend">How to reach them</span>
      {p.contacts.length > 0 && (
        <ul className="contact-list">
          {p.contacts.map((c, i) => (
            <li key={`${c.kind}${i}`}>
              <span className="mchip plain">{c.label || CONTACT_KIND_LABEL[c.kind]}</span>
              {href(c) ? <a href={href(c)} target={c.kind === 'link' ? '_blank' : undefined} rel="noopener noreferrer">{c.value}</a> : <span>{c.value}</span>}
              <button className="icon-btn sm" aria-label={`Remove ${c.value}`} onClick={() => act.person.update(p, { contacts: p.contacts.filter((_, j) => j !== i) }, `Removed ${c.value}`)}><Trash2 aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="inline-form wrap">
        <select className="select compact" value={kind} onChange={(e) => setKind(e.target.value as ContactKind)} aria-label="Kind of contact">
          {CONTACT_KINDS.map((k) => <option key={k} value={k}>{CONTACT_KIND_LABEL[k]}</option>)}
        </select>
        <input className="input sm" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Number, address or link" placeholder={kind === 'phone' ? '+1 555 010 0100' : kind === 'email' ? 'name@example.com' : kind === 'link' ? 'https://…' : '@handle'}
          onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <input className="input sm" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Label" placeholder="Label (Mobile, Work…)" onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <Button variant="sm" disabled={!value.trim()} onClick={add}>Add</Button>
      </div>
    </div>
  );
}

/** Kept and cancelled commitments, and (from the server, on request) everything finished with them. */
function DonePanel({ p, kept }: { p: Person; kept: ReturnType<typeof ledger>['mine'] }) {
  const day = useDay();
  const [open, setOpen] = useState(false);
  const [earlier, setEarlier] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen((o) => !o);
    if (earlier || typeof p.id !== 'number') return;
    api<{ tasks: Task[] }>(`/api/people/${String(p.id)}/done`).then((r) => setEarlier(r.tasks), (e: Error) => setError(e.message));
  };
  return (
    <section className="panel" aria-label="History">
      <button className="lane-toggle" onClick={toggle} aria-expanded={open}><h2>History</h2>{earlier && <span className="lane-count tnum">{earlier.length}</span>}<ChevronDown className={`chev ${open ? 'up' : ''}`} aria-hidden /></button>
      {open && (
        <div className="stack s3">
          {kept.length > 0 && <CommitmentRows list={kept} showPerson={false} empty="" />}
          {error ? <p className="muted small">{error} (showing what this device has)</p> : !earlier ? <p className="muted small">Loading everything finished with them…</p>
            : earlier.length ? <Rows tasks={earlier} day={day} /> : <p className="dim small">Nothing finished with them yet.</p>}
        </div>
      )}
    </section>
  );
}

function PersonTools({ p }: { p: Person }) {
  const act = useActions();
  const m = usePopover();
  const [rel, setRel] = useState(p.relationship);
  return (
    <>
      <label className="sr-only" htmlFor="person-category">Category</label>
      <select id="person-category" className="select compact" value={p.category ?? ''} onChange={(e) => act.person.update(p, { category: (e.target.value || null) as PersonCategory | null })}>
        <option value="">No category</option>
        {PERSON_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
      </select>
      <input className="input compact" value={rel} placeholder="Relationship (landlord, sister…)" aria-label="Relationship" onChange={(e) => setRel(e.target.value)}
        onBlur={() => { if (rel !== p.relationship) act.person.update(p, { relationship: rel.trim() }); }} />
      <label className="sr-only" htmlFor="pref-channel">Usually reached by</label>
      <select id="pref-channel" className="select compact" value={p.preferredChannel ?? ''} onChange={(e) => act.person.update(p, { preferredChannel: (e.target.value || null) as Person['preferredChannel'] })}>
        <option value="">Reach them by…</option>
        {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
      </select>
      <button ref={m.anchor} className="icon-btn" aria-label="More for this person" onClick={m.toggle}><MoreHorizontal aria-hidden /></button>
      <Popover anchor={m.anchor} open={m.open} onClose={m.hide} label="More for this person" width={260}>
        <Menu close={m.hide} items={[
          p.archivedAt ? { label: 'Bring them back', icon: <ArchiveRestore aria-hidden />, run: () => act.person.archive(p, false) }
            : { label: 'Archive (keep everything)', icon: <Archive aria-hidden />, run: () => act.person.archive(p, true) },
        ]} />
      </Popover>
    </>
  );
}
