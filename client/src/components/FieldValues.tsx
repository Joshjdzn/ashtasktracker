// A task's custom field values and its span of work, in its panel. A field
// shows when it has a value, or when the task's project shows it; any other
// field is one tap away. Each value is checked against its field's type here
// and again on the server.

import { useState } from 'react';
import { CalendarRange, SlidersHorizontal, X } from 'lucide-react';
import { type CustomField, type FieldValue, checkValue, formatValue } from '../../../shared/fields';
import type { Task } from '../../../shared/tasks/model';
import { valueOf } from '../../../shared/tasks/filter';
import { useActions } from '../store/actions';
import { find } from '../store/local';
import { useData, useDay } from '../store/react';
import { fieldList } from '../store/select';
import { dayInline } from '../format';
import { useToast } from './ui';

/** The fields a task shows: those with a value, and those its project shows. */
export function fieldsFor(task: Task, fields: CustomField[], projectFields: string[]): CustomField[] {
  return fields.filter((f) => valueOf(task, f) !== undefined || projectFields.includes(String(f.id)));
}

export function FieldValues({ task, extra }: { task: Task; extra: boolean }) {
  const data = useData();
  const all = fieldList(data);
  const project = task.projectId != null ? find(data, data.projects, task.projectId) : undefined;
  const shown = fieldsFor(task, all, (project?.fieldIds ?? []).map(String));
  const [added, setAdded] = useState<string[]>([]);
  const rest = all.filter((f) => !shown.includes(f) && !added.includes(String(f.id)));
  const list = [...shown, ...all.filter((f) => added.includes(String(f.id)) && !shown.includes(f))];
  if (!all.length || (!list.length && !extra)) return null;
  return (
    <section className="dblock">
      <h3 className="block-title"><SlidersHorizontal aria-hidden />Fields</h3>
      <div className="fields">
        {list.map((f) => <ValueRow key={String(f.id)} task={task} f={f} />)}
      </div>
      {rest.length > 0 && (
        <select className="fselect" value="" aria-label="Add a field" onChange={(e) => { if (e.target.value) setAdded([...added, e.target.value]); }}>
          <option value="">Add a field…</option>
          {rest.map((f) => <option key={String(f.id)} value={String(f.id)}>{f.name}</option>)}
        </select>
      )}
      {!all.length && <p className="muted small">Make fields in Settings → Fields.</p>}
    </section>
  );
}

function ValueRow({ task, f }: { task: Task; f: CustomField }) {
  const act = useActions();
  const toast = useToast();
  const v = valueOf(task, f);
  const [draft, setDraft] = useState<string | null>(null);
  const set = (next: FieldValue | null) => {
    if (next !== null) {
      const ok = checkValue(f, next);
      if (!ok.ok) { toast({ kind: 'error', message: ok.message }); return; }
    }
    act.field.set(task, f, next);
  };
  const text = (parse: (s: string) => FieldValue | null, type = 'text', inputMode?: 'decimal') => (
    <input className="input sm fvalue-input" type={type} inputMode={inputMode} aria-label={f.name}
      value={draft ?? (v === undefined ? '' : String(v))} onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null) { set(draft.trim() === '' ? null : parse(draft)); setDraft(null); } }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }} />
  );
  let control;
  switch (f.type) {
    case 'number': case 'currency': control = text((s) => Number(s.replace(/[$,£€\s]/g, '')), 'text', 'decimal'); break;
    case 'date': control = <input className="input sm" type="date" aria-label={f.name} value={(v as string | undefined) ?? ''} onChange={(e) => set(e.target.value || null)} />; break;
    case 'checkbox': control = <label className="check"><input type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} />{v === true ? 'Yes' : 'No'}</label>; break;
    case 'select': control = (
      <select className="fselect" aria-label={f.name} value={(v as string | undefined) ?? ''} onChange={(e) => set(e.target.value || null)}>
        <option value="">None</option>
        {(f.options.choices ?? []).filter((c) => !c.archived || c.id === v).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
    ); break;
    case 'multi_select': {
      const cur = (v as string[] | undefined) ?? [];
      control = (
        <div className="choice-chips" role="group" aria-label={f.name}>
          {(f.options.choices ?? []).filter((c) => !c.archived || cur.includes(c.id)).map((c) => (
            <button key={c.id} className={`mchip btnish ${cur.includes(c.id) ? 'lavender' : 'plain'}`} aria-pressed={cur.includes(c.id)}
              onClick={() => { const next = cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]; set(next.length ? next : null); }}>{c.label}</button>
          ))}
        </div>
      );
      break;
    }
    case 'url': control = v !== undefined && draft === null
      ? <span className="url-value"><a href={String(v)} target="_blank" rel="noopener noreferrer">{formatValue(f, v)}</a><button className="link small" onClick={() => setDraft(String(v))}>Change</button></span>
      : text((s) => s.trim(), 'url');
      break;
    default: control = text((s) => s);
  }
  return (
    <div className="frow">
      <span className="flabel"><span>{f.name}</span></span>
      <div className="fvalue">{control}</div>
      {v !== undefined && <button className="icon-btn sm" onClick={() => set(null)} aria-label={`Clear ${f.name}`}><X aria-hidden /></button>}
    </div>
  );
}

/** A span of work: when it starts and ends (the Timeline's bar). */
export function SpanRow({ task }: { task: Task }) {
  const act = useActions();
  const day = useDay();
  const toast = useToast();
  const set = (k: 'startDate' | 'endDate', value: string | null) => {
    const next = { startDate: task.startDate, endDate: task.endDate, [k]: value };
    if (next.startDate && next.endDate && next.endDate < next.startDate) { toast({ kind: 'error', message: 'The end can’t come before the start.' }); return; }
    act.update(task, { [k]: value });
  };
  const sameDay = (a: string | null, b: string | null) => a !== null && b !== null && a === b;
  return (
    <div className="frow">
      <span className="flabel"><CalendarRange aria-hidden /><span>Start and end</span></span>
      <div className="fvalue span-inputs">
        <input className="input sm" type="date" aria-label="Starts" value={task.startDate ?? ''} onChange={(e) => set('startDate', e.target.value || null)} />
        <span className="dim small">to</span>
        <input className="input sm" type="date" aria-label="Ends" value={task.endDate ?? ''} min={task.startDate ?? undefined} onChange={(e) => set('endDate', e.target.value || null)} />
        {task.startDate && task.endDate && !sameDay(task.startDate, task.endDate) && <span className="dim small">{dayInline(task.startDate, day.today)} to {dayInline(task.endDate, day.today)}</span>}
      </div>
      {(task.startDate || task.endDate) && <button className="icon-btn sm" onClick={() => act.update(task, { startDate: null, endDate: null }, 'Removed the start and end')} aria-label="Remove the start and end"><X aria-hidden /></button>}
    </div>
  );
}

