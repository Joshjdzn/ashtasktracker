// Settings → Fields: your custom fields (Amount, Room, Paid, Supplier), their
// type and choices. Fields stay out of the way: a task shows one only when it
// has a value, or when its project shows it.
// Settings → Projects: when a project needs attention, by default (a project
// can have its own, in its settings).

import { useState } from 'react';
import { Plus, Trash2, Undo2 } from 'lucide-react';
import { type CustomField, FIELD_TYPES, FIELD_TYPE_LABEL, type FieldType, choiceId } from '../../../shared/fields';
import { DEFAULT_HEALTH } from '../../../shared/tasks/projects';
import { useActions } from '../store/actions';
import { useData } from '../store/react';
import { fieldList } from '../store/select';
import { Button, Empty, Field } from '../components/ui';

export function FieldSettings() {
  const data = useData();
  const act = useActions();
  const fields = fieldList(data);
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const create = () => {
    if (!name.trim()) return;
    act.field.create(name.trim(), type, type === 'select' || type === 'multi_select' ? { choices: [] } : type === 'currency' ? { currency: 'USD' } : {});
    setName('');
  };
  return (
    <div className="stack s4">
      <p className="muted">Fields are your own details on tasks: an amount, a room, whether it’s paid. A task shows one only when it has a value, or when its project shows it. Use them to filter (<code>field:Amount&gt;100</code>), sort, and as Board columns.</p>
      <div className="panel inline-form wrap">
        <Field label="New field" htmlFor="nf-name"><input id="nf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Amount" onKeyDown={(e) => { if (e.key === 'Enter') create(); }} /></Field>
        <Field label="Kind" htmlFor="nf-type">
          <select id="nf-type" className="select" value={type} onChange={(e) => setType(e.target.value as FieldType)}>{FIELD_TYPES.map((t) => <option key={t} value={t}>{FIELD_TYPE_LABEL[t]}</option>)}</select>
        </Field>
        <Button variant="primary" icon={<Plus aria-hidden />} disabled={!name.trim()} onClick={create}>Add the field</Button>
      </div>
      {!fields.length ? <div className="panel"><Empty title="No fields yet">Add one above when a detail matters on several tasks.</Empty></div>
        : fields.map((f) => <FieldCard key={String(f.key ?? f.id)} f={f} />)}
    </div>
  );
}

function FieldCard({ f }: { f: CustomField }) {
  const act = useActions();
  const [label, setLabel] = useState('');
  const choices = f.options.choices ?? [];
  const setChoices = (next: typeof choices, what: string) => act.field.update(f, { options: { ...f.options, choices: next } }, what);
  return (
    <section className="panel stack s3" aria-label={f.name}>
      <div className="inline-form">
        <input className="input" defaultValue={f.name} aria-label="Field name" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== f.name) act.field.update(f, { name: v }, `Renamed to ${v}`); }} />
        <span className="mchip plain">{FIELD_TYPE_LABEL[f.type]}</span>
        <button className="icon-btn" aria-label={`Remove the field ${f.name}`} onClick={() => act.field.remove(f)}><Trash2 aria-hidden /></button>
      </div>
      {f.type === 'currency' && (
        <label className="small dim">Currency <input className="input sm" defaultValue={f.options.currency ?? 'USD'} maxLength={3} aria-label="Currency code"
          onBlur={(e) => { const v = e.target.value.trim().toUpperCase(); if (/^[A-Z]{3}$/.test(v) && v !== f.options.currency) act.field.update(f, { options: { ...f.options, currency: v } }); }} /></label>
      )}
      {(f.type === 'select' || f.type === 'multi_select') && (
        <div className="stack s2">
          <span className="legend">Choices</span>
          {choices.map((c) => (
            <div key={c.id} className="inline-form">
              <input className="input sm" defaultValue={c.label} aria-label="Choice" disabled={c.archived}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.label) setChoices(choices.map((x) => (x.id === c.id ? { ...x, label: v } : x)), `Renamed the choice to ${v}`); }} />
              {c.archived
                ? <Button variant="ghost sm" icon={<Undo2 aria-hidden />} onClick={() => setChoices(choices.map((x) => (x.id === c.id ? { ...x, archived: false } : x)), `Brought back ${c.label}`)}>Bring back</Button>
                : <Button variant="ghost sm" onClick={() => setChoices(choices.map((x) => (x.id === c.id ? { ...x, archived: true } : x)), `${c.label} is no longer offered (tasks keep it)`)}>Stop offering</Button>}
              <button className="icon-btn sm" aria-label={`Remove the choice ${c.label}`} onClick={() => setChoices(choices.filter((x) => x.id !== c.id), `Removed ${c.label} (tasks that had it are cleared; Undo brings them back)`)}><Trash2 aria-hidden /></button>
            </div>
          ))}
          <div className="inline-form">
            <input className="input sm" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="A new choice" aria-label="New choice"
              onKeyDown={(e) => { if (e.key === 'Enter' && label.trim()) { setChoices([...choices, { id: choiceId(choices.map((x) => x.id)), label: label.trim(), color: null }], `Added ${label.trim()}`); setLabel(''); } }} />
            <Button variant="sm" disabled={!label.trim()} onClick={() => { setChoices([...choices, { id: choiceId(choices.map((x) => x.id)), label: label.trim(), color: null }], `Added ${label.trim()}`); setLabel(''); }}>Add</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export function ProjectHealthSettings() {
  const data = useData();
  const act = useActions();
  const cur = { ...DEFAULT_HEALTH, ...(data.settings.projectHealth ?? {}) };
  const [stall, setStall] = useState(cur.stallDays);
  const [risk, setRisk] = useState(cur.riskDays);
  const [share, setShare] = useState(cur.riskShare);
  const changed = stall !== cur.stallDays || risk !== cur.riskDays || share !== cur.riskShare;
  return (
    <div className="stack s4">
      <p className="muted">When a project shows under “Needs attention”. A project can have its own in its settings, or switch a rule off.</p>
      <div className="panel health-own">
        <label>Stalled after <input className="input sm num" type="number" min={1} max={365} value={stall} onChange={(e) => setStall(Math.max(1, Number(e.target.value) || 1))} aria-label="Stalled after (days)" /> days with nothing done on it</label>
        <label>Deadline at risk <input className="input sm num" type="number" min={1} max={90} value={risk} onChange={(e) => setRisk(Math.max(1, Number(e.target.value) || 1))} aria-label="Days before the deadline" /> days before it,
          with more than <select className="select compact" value={share} onChange={(e) => setShare(Number(e.target.value))} aria-label="Share still open">{[0.25, 0.5, 0.75].map((x) => <option key={x} value={x}>{Math.round(x * 100)}%</option>)}</select> still open</label>
        <div className="inline-form">
          <Button variant="primary" disabled={!changed} onClick={() => act.setHealth({ stallDays: stall, riskDays: risk, riskShare: share })}>Save</Button>
          {data.settings.projectHealth && <Button variant="ghost" onClick={() => { act.setHealth(null); setStall(DEFAULT_HEALTH.stallDays); setRisk(DEFAULT_HEALTH.riskDays); setShare(DEFAULT_HEALTH.riskShare); }}>Back to the usual (14 days; a week, half open)</Button>}
        </div>
      </div>
    </div>
  );
}
