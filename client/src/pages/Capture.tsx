// Capture text (docs/product.md §7.4): paste a message, a chat, an email or
// notes, and see what it asks of you, what you promised, what others said
// they'd do, appointments and possible routines. Each proposal quotes its
// words and marks what was stated and what was inferred; anything unclear is
// flagged with choices. Edit, deselect, combine or reject them; nothing is made
// until you press Add, and then as one change (one Undo). Read on this device
// by rules: offline, and nothing is sent anywhere.

import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Check, ClipboardPaste, Combine, Info, ListChecks, Quote, X } from 'lucide-react';
import { combine, extract, PROPOSAL_KIND_LABEL, type Extraction, type Proposal, type ProposalKind } from '../../../shared/capture/extract';
import { captureOps, choose, withOfferedProject } from '../../../shared/capture/apply';
import { dayWord, clockWord } from '../../../shared/intel/words';
import { useActions } from '../store/actions';
import { useData, useDay } from '../store/react';
import { liveTasks } from '../store/select';
import { Button, Empty, Field, PageHead, Panel } from '../components/ui';
import { AiCapture, useAi } from '../components/Ai';
import { KeepSample, SamplesPanel } from '../components/CaptureSamples';
import '../styles/intel.css';

const TASK_KINDS: ProposalKind[] = ['task', 'promise', 'request', 'waiting', 'delegated'];
const ROLE_FOR: Partial<Record<ProposalKind, 'promised_to' | 'requester' | 'waiting_on' | 'responsible'>> = { promise: 'promised_to', request: 'requester', waiting: 'waiting_on', delegated: 'responsible' };

export function CapturePage() {
  const [params] = useSearchParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const ai = useAi();
  const [text, setText] = useState(params.get('text') ?? '');
  const [ex, setEx] = useState<Extraction | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [projectOn, setProjectOn] = useState(false);
  const [samplesVersion, setSamplesVersion] = useState(0);
  const ctx = useMemo(() => {
    const self = [...data.people.values()].find((p) => p.isSelf);
    return {
      today: day.today, now: day.time, weekStart: day.weekStart, self: { id: self?.id ?? null, name: self?.name ?? null },
      people: [...data.people.values()].filter((p) => !p.deletedAt && !p.archivedAt && !p.isSelf).map((p) => ({ id: p.id, name: p.name })),
      projects: [...data.projects.values()].filter((p) => !p.deletedAt && !p.archivedAt).map((p) => ({ id: p.id, name: p.name })),
      openTasks: liveTasks(data).filter((t) => !t.completedAt).map((t) => ({ id: t.id, title: t.title })),
    };
  }, [data, day.today, day.time, day.weekStart]);

  const read = () => { setEx(extract(text, ctx)); setDone(null); setProjectOn(false); };
  const selected = ex?.proposals.filter((p) => p.selected) ?? [];
  const update = (id: string, f: (p: Proposal) => Proposal) => setEx((e) => (e ? { ...e, proposals: e.proposals.map((p) => (p.id === id ? f(p) : p)) } : e));
  const add = () => {
    if (!ex) return;
    const { ops, summary } = captureOps(ex, { tz: day.tz, newKey: () => crypto.randomUUID() });
    if (!ops.length) return;
    act.intel.apply('capture', summary, ops);
    setDone(summary);
    setEx(null);
    setText('');
  };

  return (
    <>
      <PageHead title="Capture text" sub="Paste a message, a chat, an email or notes. You’ll see what it asks of you, what was promised and what’s coming up, and choose what to keep." />
      <div className="stack s4">
        {done && (
          <div className="panel"><Empty icon={<Check aria-hidden />} title={done} action={<Link className="btn" to="/inbox">See your Inbox</Link>}>Undo is in the message at the bottom, or in each task’s history.</Empty></div>
        )}
        <Panel>
          <div className="stack s3">
            <Field label="Text" htmlFor="cap-text" help={`Read on this device by rules: it works offline and nothing is sent anywhere.${ai.on ? ' Reading with AI sends it to your AI provider: you’ll see exactly what before it goes.' : ''}`}>
              <textarea id="cap-text" className="input cap-text" rows={8} maxLength={20000} value={text} placeholder={'Hi Alex, can you send me the inventory by Friday? I’ll book the skip for next week…'}
                onChange={(e) => setText(e.target.value)} />
            </Field>
            <div className="row-flex">
              <Button variant="primary" icon={<ClipboardPaste aria-hidden />} disabled={!text.trim()} onClick={read}>Read it</Button>
              {ai.on && <AiCapture text={text} ctx={ctx} onResult={(e: Extraction) => { setEx(e); setDone(null); setProjectOn(false); }} />}
              {text && <Button variant="ghost" onClick={() => { setText(''); setEx(null); }}>Clear</Button>}
            </div>
          </div>
        </Panel>

        {ex && (
          <Panel title={ex.proposals.length ? `Found ${ex.proposals.length}` : 'Nothing to add'} sub={ex.author ? `From ${ex.author}.` : undefined}
            tools={ex.proposals.length > 1 ? <button className="link small" onClick={() => setEx({ ...ex, proposals: ex.proposals.map((p) => ({ ...p, selected: selected.length < ex.proposals.length })) })}>{selected.length < ex.proposals.length ? 'Select all' : 'Select none'}</button> : undefined}>
            {!ex.proposals.length ? (
              <p className="dim">No requests, promises, dates or tasks in it. Nothing will be added.</p>
            ) : (
              <div className="stack s3">
                <p className="dim small"><Info aria-hidden className="inline-icon" /> <b>Said</b> means it’s in the text; <b>worked out</b> means it was inferred (a matched person, “next week” as a date, a reworded title). Check those.</p>
                {ex.offeredProject && (
                  <label className="check"><input type="checkbox" checked={projectOn} onChange={(e) => { setProjectOn(e.target.checked); setEx(withOfferedProject(ex, e.target.checked)); }} />
                    Put them in {ex.offeredProject.id == null ? 'a new project' : 'the project'} “{ex.offeredProject.name}”</label>
                )}
                <ol className="cap-list">
                  {ex.proposals.map((p) => <ProposalCard key={p.id} p={p} ex={ex} today={day.today} onChange={(f) => update(p.id, f)} onChoose={(i, v) => setEx(choose(ex, p.id, i, v))} />)}
                </ol>
                {ex.skipped.length > 0 && (
                  <details className="cap-skipped"><summary>Left out ({ex.skipped.length})</summary><ul>{ex.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul></details>
                )}
                <div className="row-flex cap-actions">
                  <Button variant="primary" icon={<Check aria-hidden />} disabled={!selected.length} onClick={add}>Add {selected.length || ''}</Button>
                  {selected.length >= 2 && (
                    <Button variant="ghost" icon={<Combine aria-hidden />} onClick={() => setEx(combine(ex, selected.map((p) => p.id)))}>Combine into one</Button>
                  )}
                  <Button variant="ghost" icon={<X aria-hidden />} onClick={() => setEx(null)}>Reject all</Button>
                  <KeepSample text={text} ex={ex} ctx={ctx} onSaved={() => setSamplesVersion((v) => v + 1)} />
                </div>
              </div>
            )}
          </Panel>
        )}
        <SamplesPanel ctx={ctx} version={samplesVersion} />
      </div>
    </>
  );
}

function Said({ stated }: { stated: boolean }) {
  return <span className={`said ${stated ? 'stated' : 'inferred'}`}>{stated ? 'Said' : 'Worked out'}</span>;
}

function ProposalCard({ p, ex, today, onChange, onChoose }: { p: Proposal; ex: Extraction; today: string; onChange: (f: (p: Proposal) => Proposal) => void; onChoose: (flag: number, value: string) => void }) {
  const person = p.person ? ex.people.find((x) => x.key === p.person!.key) : null;
  const project = p.project ? ex.projects.find((x) => x.key === p.project!.key) ?? (ex.offeredProject?.key === p.project.key ? ex.offeredProject : null) : null;
  const parent = p.parent ? ex.proposals.find((x) => x.id === p.parent) : null;
  const when = (d: { date: string; time: string | null }) => `${dayWord(d.date, today)}${d.time ? ` ${clockWord(d.time)}` : ''}`;
  return (
    <li className={`cap-item ${p.selected ? '' : 'off'}`}>
      <div className="cap-head">
        <input type="checkbox" className="cap-check" aria-label={`Keep “${p.title.value}”`} checked={p.selected} onChange={(e) => onChange((x) => ({ ...x, selected: e.target.checked }))} />
        <div className="cap-main">
          <div className="cap-kind">
            {TASK_KINDS.includes(p.kind) ? (
              <select className="select sm" aria-label="What it is" value={p.kind}
                onChange={(e) => { const kind = e.target.value as ProposalKind; onChange((x) => ({ ...x, kind, person: x.person && ROLE_FOR[kind] ? { ...x.person, role: ROLE_FOR[kind] } : x.person })); }}>
                {TASK_KINDS.map((k) => <option key={k} value={k}>{PROPOSAL_KIND_LABEL[k]}</option>)}
              </select>
            ) : <span className="chip lavender">{PROPOSAL_KIND_LABEL[p.kind]}</span>}
            <Said stated={p.title.stated} />
          </div>
          <input className="input cap-title" aria-label="Title" value={p.title.value} onChange={(e) => { const value = e.target.value; onChange((x) => ({ ...x, title: { value, stated: false } })); }} />
          <div className="cap-facts">
            {p.deadline && <span className="chip yellow">Due {when(p.deadline.value)} <Said stated={p.deadline.stated} /></span>}
            {p.scheduled && <span className="chip cyan">On {when(p.scheduled.value)} <Said stated={p.scheduled.stated} /></span>}
            {p.followUp && <span className="chip lavender">Follow up {dayWord(p.followUp.value, today)}</span>}
            {p.appointment && <span className="chip cyan">{when(p.appointment)}{p.appointment.time ? `, ${p.appointment.minutes} min` : ', all day'} <Said stated={p.appointment.stated} /></span>}
            {p.routine && <span className="chip mint">Repeats: {p.routine.phrase}</span>}
            {person && <span className="chip">{p.person!.role === 'promised_to' ? 'To' : p.person!.role === 'requester' ? 'Asked by' : p.person!.role === 'waiting_on' ? 'Waiting on' : p.person!.role === 'responsible' ? 'Delegated to' : 'With'} {person.name}{person.id == null ? ' (new)' : ''} <Said stated={p.person!.stated} /></span>}
            {project && <span className="chip">In {project.name}{project.id == null ? ' (new)' : ''}</span>}
            {parent && <span className="chip">Under “{parent.title.value}”</span>}
            {p.priority && <span className="chip red">{p.priority === 'urgent' ? 'Urgent' : 'High priority'}</span>}
            {p.checklist.length > 0 && <span className="chip"><ListChecks aria-hidden /> {p.checklist.length} items</span>}
            {(p.deadline || p.scheduled) && (
              <button className="link small" onClick={() => onChange((x) => ({ ...x, deadline: null, scheduled: null }))}>No date</button>
            )}
          </div>
          {p.flags.map((f, i) => (
            <div key={i} className="cap-flag" role="note">
              <AlertTriangle aria-hidden className="inline-icon" /><span>{f.text}</span>
              {f.options?.map((o) => <Button key={o.value} variant="sm ghost" onClick={() => onChoose(i, o.value)}>{o.label}</Button>)}
            </div>
          ))}
          {p.checklist.length > 0 && <ul className="cap-checklist">{p.checklist.map((c, i) => <li key={i}>{c}</li>)}</ul>}
          <p className="cap-quote"><Quote aria-hidden className="inline-icon" /> {p.quote}</p>
        </div>
      </div>
    </li>
  );
}
