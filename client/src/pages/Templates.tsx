// Templates: projects you make again and again. The list (and an optional
// library of starter templates, copied into yours only when you choose); a template's page,
// where its steps are edited (dates relative to the start or the deadline);
// and the preview before making a project from it, where any step can be
// changed or left out for this project only. The template never changes when
// you use it, and a project never changes when its template does.

import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronDown, Copy, Diamond, LayoutTemplate, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { PRIORITIES, type Ref, ROLES, ROLE_LABEL } from '../../../shared/tasks/model';
import { type InstanceInput, type ItemOverride, type RelDate, type TemplateItem, TemplateItemSchema, type TemplatePayload, TemplatePayloadSchema } from '../../../shared/templates/model';
import { describeRel, planProject } from '../../../shared/templates/plan';
import { STARTERS, type Starter } from '../../../shared/templates/starters';
import { checkValue } from '../../../shared/fields';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { areaList, fieldList, peopleList, templateList } from '../store/select';
import { uuid } from '../store/store';
import { dayInline, dayOfInstant, minutesLabel } from '../format';
import { Button, Empty, Field, PageHead } from '../components/ui';

const toRef = (s: string): Ref => (/^\d+$/.test(s) ? Number(s) : (s as Ref));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const EMPTY: TemplatePayload = TemplatePayloadSchema.parse({ name: 'New project', items: [] });
const ESTIMATES = [5, 15, 30, 60, 90, 120, 180, 240, 480];
const REMINDERS = {
  default: { label: 'Your usual reminders', value: null },
  off: { label: 'No reminders', value: { mode: 'off' as const, reminders: [], escalate: false } },
  daybefore: { label: 'The day before its deadline', value: { mode: 'custom' as const, reminders: [{ anchor: 'deadline' as const, offsetMin: -1440 }], escalate: false } },
  scheduled: { label: 'When it’s scheduled', value: { mode: 'custom' as const, reminders: [{ anchor: 'scheduled' as const, offsetMin: 0 }], escalate: false } },
};
const reminderKey = (n: TemplateItem['notify']) => (n === null ? 'default' : n.mode === 'off' ? 'off' : n.reminders[0]?.anchor === 'deadline' ? 'daybefore' : n.reminders[0]?.anchor === 'scheduled' ? 'scheduled' : 'default');

export function TemplatesPage() {
  const data = useData();
  const day = useDay();
  const act = useActions();
  const list = templateList(data);
  return (
    <>
      <PageHead title="Templates" sub="Projects you make again and again: moving, a trip, monthly finances."
        tools={<Link className="btn primary" to="/templates/new"><Plus aria-hidden />New template</Link>} />
      {!list.length ? (
        <div className="panel"><Empty icon={<LayoutTemplate aria-hidden />} title="No templates yet" action={<Link className="btn primary" to="/templates/new">Start one from scratch</Link>}>
          Or open a project you’ll want again and choose <b>Save it as a template</b> from its menu.
        </Empty></div>
      ) : (
        <div className="template-grid" aria-label="Your templates">
          {list.map((t) => (
            <div key={String(t.id)} className="template-card">
              <Link to={`/templates/${String(t.id)}`} className="tc-main">
                <b>{t.name}</b>
                <span className="muted small">{plural(t.payload.items.length, 'step')}{t.payload.sections.length ? ` in ${plural(t.payload.sections.length, 'section')}` : ''}{t.payload.deadline ? `, deadline ${describeRel(t.payload.deadline)}` : ''}</span>
                {t.description && <span className="small">{t.description}</span>}
                <span className="dim small">{t.lastUsedAt ? `Last used ${dayInline(dayOfInstant(t.lastUsedAt, day), day.today)}` : 'Not used yet'} · version {t.version}</span>
              </Link>
              <div className="tc-tools">
                <Link className="btn sm primary" to={`/templates/${String(t.id)}/use`}>Make a project</Link>
                <button className="icon-btn sm" aria-label={`Copy ${t.name}`} onClick={() => act.template.create(`${t.name} (copy)`, t.payload, t.description)}><Copy aria-hidden /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      <StarterLibrary />
    </>
  );
}

// ── starter templates (R32): a library to begin from; nothing is yours until you add it ──

function StarterLibrary() {
  const data = useData();
  const mine = new Set(templateList(data).map((t) => t.name.toLowerCase()));
  return (
    <section className="stack s3 starter-library" aria-labelledby="starters-title">
      <div>
        <h2 id="starters-title" className="block-title">Starter templates</h2>
        <p className="muted small">Ready-made shapes to begin from. Adding one makes a template of your own to change; nothing is made until you use it.</p>
      </div>
      <div className="template-grid">
        {STARTERS.map((st) => (
          <div key={st.id} className="template-card starter">
            <Link to={`/templates/starters/${st.id}`} className="tc-main">
              <b>{st.name}</b>
              <span className="muted small">{plural(st.payload.items?.length ?? 0, 'step')}{st.payload.sections?.length ? ` in ${plural(st.payload.sections.length, 'section')}` : ''}</span>
              <span className="small">{st.description}</span>
            </Link>
            <div className="tc-tools">
              <Link className="btn sm" to={`/templates/starters/${st.id}`}>Look at it</Link>
              {mine.has(st.name.toLowerCase()) && <span className="dim small">In your templates</span>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** A starter template, read only: its steps and their dates, and the one thing to do with it (add it to yours). */
export function StarterPage() {
  const { id } = useParams();
  const act = useActions();
  const nav = useNavigate();
  const st: Starter | undefined = STARTERS.find((x) => x.id === id);
  const payload = useMemo(() => (st ? TemplatePayloadSchema.parse(st.payload) : null), [st]);
  if (!st || !payload) return <Empty icon={<LayoutTemplate aria-hidden />} title="That starter template isn’t here" action={<Link className="btn" to="/templates">Templates</Link>}>It may have been renamed.</Empty>;
  const groups: { name: string | null; items: TemplateItem[] }[] = [
    { name: null, items: payload.items.filter((i) => !i.sectionKey) },
    ...payload.sections.map((sec) => ({ name: sec.name, items: payload.items.filter((i) => i.sectionKey === sec.key) })),
  ].filter((g) => g.items.length);
  const when = (i: TemplateItem) => [i.deadline && `due ${describeRel(i.deadline)}`, i.scheduled && `planned ${describeRel(i.scheduled)}`,
    i.start && i.end && `${describeRel(i.start)} to ${describeRel(i.end)}`].filter(Boolean).join(' · ');
  const add = () => {
    const ref = act.template.create(st.name, st.payload, st.description);
    nav(`/templates/${String(ref)}`);
  };
  return (
    <>
      <PageHead crumbs={<Link to="/templates">Templates</Link>} title={st.name}
        sub={`${st.description}${payload.deadline ? ` The deadline is ${describeRel(payload.deadline)}.` : ''}`}
        tools={<Button variant="primary" icon={<Plus aria-hidden />} onClick={add}>Add to my templates</Button>} />
      <div className="stack s4">
        <p className="muted small">A starter template: nothing here is yours until you add it. Then it’s an ordinary template you can change, and a project is made only when you use it.</p>
        {groups.map((g) => (
          <section key={g.name ?? '~'} className="panel" aria-label={g.name ?? 'Steps'}>
            {g.name && <h2 className="block-title">{g.name}</h2>}
            <ul className="plan-list">
              {g.items.map((i) => (
                <li key={i.key} className={i.parentKey ? 'sub' : ''}>
                  <div className="pl-main">
                    <span className="pl-title">{i.kind === 'milestone' && <Diamond className="ms" aria-label="Milestone" />}{i.title}{i.optional && <span className="mchip plain">Optional</span>}</span>
                    <span className="dim small">{[when(i), i.estimateMin ? `~${minutesLabel(i.estimateMin)}` : '', i.dependsOn.length ? `after ${i.dependsOn.map((k) => payload.items.find((x) => x.key === k)?.title ?? k).join(', ')}` : '', i.checklist.length ? plural(i.checklist.length, 'checklist item') : ''].filter(Boolean).join(' · ') || 'No date'}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {payload.variables.length > 0 && <p className="small"><span className="dim">You fill in when you use it:</span> {payload.variables.map((v) => v.label).join(', ')}.</p>}
      </div>
    </>
  );
}

// ── a template's page: its steps, edited ──────────────────────────────────

export function TemplatePage() {
  const { id } = useParams();
  const data = useData();
  const act = useActions();
  const nav = useNavigate();
  const creating = id === 'new';
  const tpl = creating ? undefined : find(data, data.templates, id ? toRef(id) : null);
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [draft, setDraft] = useState<TemplatePayload | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (!creating && (!tpl || tpl.deletedAt)) return <Empty icon={<LayoutTemplate aria-hidden />} title="That template isn’t here" action={<Link className="btn" to="/templates">All templates</Link>}>It may have been deleted.</Empty>;
  const payload = draft ?? tpl?.payload ?? EMPTY;
  const tname = name ?? tpl?.name ?? '';
  const desc = description ?? tpl?.description ?? '';
  const dirty = creating ? !!tname.trim() : draft !== null || name !== null || description !== null;
  const check = TemplatePayloadSchema.safeParse(payload);
  const problem = !tname.trim() ? 'Name the template.' : check.success ? null : check.error.issues[0]?.message ?? 'Something in it doesn’t fit.';
  const edit = (p: TemplatePayload) => setDraft(p);
  const editItem = (key: string, ch: Partial<TemplateItem>) => edit({ ...payload, items: payload.items.map((i) => (i.key === key ? { ...i, ...ch } : i)) });
  const newKey = (prefix: string, taken: string[]) => { for (let n = taken.length + 1; ; n++) if (!taken.includes(`${prefix}${n}`)) return `${prefix}${n}`; };
  const addItem = (sectionKey: string | null, kind: 'task' | 'milestone' = 'task') => {
    const key = newKey('i', payload.items.map((i) => i.key));
    edit({ ...payload, items: [...payload.items, TemplateItemSchema.parse({ key, sectionKey, kind, title: kind === 'milestone' ? 'A milestone' : 'A step' })] });
    setOpen(key);
  };
  const removeItem = (key: string) => {
    const gone = new Set([key]);
    let grew = true;
    while (grew) { grew = false; for (const i of payload.items) if (i.parentKey && gone.has(i.parentKey) && !gone.has(i.key)) { gone.add(i.key); grew = true; } }
    edit({ ...payload, items: payload.items.filter((i) => !gone.has(i.key)).map((i) => ({ ...i, dependsOn: i.dependsOn.filter((d) => !gone.has(d)) })) });
  };
  const moveItem = (key: string, dir: -1 | 1) => {
    const items = [...payload.items];
    const i = items.findIndex((x) => x.key === key);
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j]!, items[i]!];
    edit({ ...payload, items });
  };
  const save = () => {
    if (problem) return;
    if (creating) {
      const ref = act.template.create(tname.trim(), payload, desc);
      nav(`/templates/${String(ref)}`, { replace: true });
    } else if (tpl) {
      act.template.update(tpl, { ...(name !== null ? { name: tname.trim() } : {}), ...(description !== null ? { description: desc } : {}), ...(draft ? { payload: draft } : {}) }, `Saved ${tname.trim()}${draft ? ` (version ${tpl.version + 1})` : ''}`);
    }
    setDraft(null); setName(null); setDescription(null);
  };
  const bySection = (k: string | null) => payload.items.filter((i) => !i.parentKey && i.sectionKey === k);
  const kids = (k: string) => payload.items.filter((i) => i.parentKey === k);
  const renderItem = (i: TemplateItem, depth: number): React.ReactNode => (
    <div key={i.key}>
      <StepEditor item={i} payload={payload} depth={depth} open={open === i.key} onToggle={() => setOpen(open === i.key ? null : i.key)}
        onChange={(ch) => editItem(i.key, ch)} onRemove={() => removeItem(i.key)} onMove={(d) => moveItem(i.key, d)} />
      {kids(i.key).map((k) => renderItem(k, depth + 1))}
    </div>
  );

  return (
    <>
      <PageHead crumbs={<Link to="/templates">Templates</Link>} title={creating ? 'New template' : tname || 'Template'}
        sub={tpl ? `Version ${tpl.version}${tpl.lastUsedAt ? '' : ', not used yet'}. Projects made from earlier versions keep what they had.` : 'A project to make again and again.'}
        tools={<>
          {tpl && <Link className="btn primary" to={`/templates/${String(tpl.id)}/use`}>Make a project</Link>}
          {tpl && <Link className="btn" to={`/routines/new?preset=admin&template=${String(tpl.id)}`}>Make it repeat</Link>}
          {tpl && <Button variant="ghost" icon={<Trash2 aria-hidden />} onClick={() => { act.template.remove(tpl); nav('/templates'); }}>Delete</Button>}
        </>} />
      <div className="stack s4">
        <div className="panel stack s3">
          <Field label="Template name" htmlFor="tp-name"><input id="tp-name" className="input" value={tname} onChange={(e) => setName(e.target.value)} placeholder="e.g. Monthly finances" /></Field>
          <Field label="What it’s for" optional htmlFor="tp-desc"><input id="tp-desc" className="input" value={desc} onChange={(e) => setDescription(e.target.value)} /></Field>
          <Field label="Each project’s name" help="Variables fill in when you make one: {{month}}, {{year}}, {{quarter}}, {{date}}, and your own below." htmlFor="tp-pname">
            <input id="tp-pname" className="input" value={payload.name} onChange={(e) => edit({ ...payload, name: e.target.value })} />
          </Field>
          <Field label="What done looks like" optional htmlFor="tp-out"><input id="tp-out" className="input" value={payload.outcome} onChange={(e) => edit({ ...payload, outcome: e.target.value })} /></Field>
          <div className="frow">
            <span className="flabel"><span>Deadline</span></span>
            <div className="fvalue"><RelInput value={payload.deadline} onChange={(r) => edit({ ...payload, deadline: r })} label="The project’s deadline" startOnly /></div>
          </div>
          <Variables payload={payload} onChange={edit} />
        </div>

        <section className="panel" aria-label="Steps">
          <div className="group-head"><h2>Steps</h2><span className="lane-count tnum">{payload.items.length}</span></div>
          <div className="stack s2">
            {bySection(null).map((i) => renderItem(i, 0))}
            <div className="inline-form"><Button variant="ghost sm" icon={<Plus aria-hidden />} onClick={() => addItem(null)}>Add a step</Button><Button variant="ghost sm" icon={<Diamond aria-hidden />} onClick={() => addItem(null, 'milestone')}>Add a milestone</Button></div>
          </div>
          {payload.sections.map((s) => (
            <div key={s.key} className="tpl-section">
              <div className="inline-form">
                <input className="input sm tpl-section-name" value={s.name} aria-label="Section name" onChange={(e) => edit({ ...payload, sections: payload.sections.map((x) => (x.key === s.key ? { ...x, name: e.target.value } : x)) })} />
                <button className="icon-btn sm" aria-label={`Remove the section ${s.name}`} onClick={() => edit({ ...payload, sections: payload.sections.filter((x) => x.key !== s.key), items: payload.items.map((i) => (i.sectionKey === s.key ? { ...i, sectionKey: null } : i)) })}><Trash2 aria-hidden /></button>
              </div>
              <div className="stack s2">
                {bySection(s.key).map((i) => renderItem(i, 0))}
                <div><Button variant="ghost sm" icon={<Plus aria-hidden />} onClick={() => addItem(s.key)}>Add a step to {s.name}</Button></div>
              </div>
            </div>
          ))}
          <div><Button variant="ghost" icon={<Plus aria-hidden />} onClick={() => edit({ ...payload, sections: [...payload.sections, { key: newKey('s', payload.sections.map((x) => x.key)), name: 'Section' }] })}>Add a section</Button></div>
        </section>

        <div className="save-bar">
          {problem && dirty && <span className="inline-error small"><TriangleAlert aria-hidden />{problem}</span>}
          <Button variant="primary" disabled={!dirty || !!problem} onClick={save}>{creating ? 'Save the template' : 'Save changes'}</Button>
          {!creating && dirty && <Button variant="ghost" onClick={() => { setDraft(null); setName(null); setDescription(null); }}>Discard</Button>}
        </div>
      </div>
    </>
  );
}

function Variables({ payload, onChange }: { payload: TemplatePayload; onChange: (p: TemplatePayload) => void }) {
  const set = (i: number, ch: Partial<TemplatePayload['variables'][number]>) => onChange({ ...payload, variables: payload.variables.map((v, j) => (j === i ? { ...v, ...ch } : v)) });
  return (
    <div className="stack s2">
      <span className="legend">Your own variables {payload.variables.length === 0 && <span className="dim">(asked for when you make a project, like {'{{destination}}'})</span>}</span>
      {payload.variables.map((v, i) => (
        <div key={i} className="inline-form">
          <input className="input sm" value={v.name} aria-label="Variable" placeholder="destination" onChange={(e) => set(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} />
          <input className="input sm" value={v.label} aria-label="Asked as" placeholder="Where to?" onChange={(e) => set(i, { label: e.target.value })} />
          <input className="input sm" value={v.default} aria-label="Usually" placeholder="Usually…" onChange={(e) => set(i, { default: e.target.value })} />
          <button className="icon-btn sm" aria-label="Remove the variable" onClick={() => onChange({ ...payload, variables: payload.variables.filter((_, j) => j !== i) })}><Trash2 aria-hidden /></button>
        </div>
      ))}
      <div><Button variant="ghost sm" icon={<Plus aria-hidden />} onClick={() => onChange({ ...payload, variables: [...payload.variables, { name: `var${payload.variables.length + 1}`, label: 'A detail', default: '' }] })}>Add a variable</Button></div>
    </div>
  );
}

/** A relative date: none, or from the start (or the deadline) plus or minus months, then days. */
function RelInput({ value, onChange, label, startOnly = false }: { value: RelDate | null; onChange: (r: RelDate | null) => void; label: string; startOnly?: boolean }) {
  const num = (s: string) => Math.max(-999, Math.min(999, Math.trunc(Number(s) || 0)));
  return (
    <span className="rel-input" role="group" aria-label={label}>
      <select className="fselect" aria-label={`${label}: counted from`} value={value?.from ?? 'none'}
        onChange={(e) => onChange(e.target.value === 'none' ? null : { from: e.target.value as RelDate['from'], months: value?.months ?? 0, days: value?.days ?? 0, time: value?.time ?? null })}>
        <option value="none">No date</option>
        <option value="start">From the start</option>
        {!startOnly && <option value="deadline">From the deadline</option>}
      </select>
      {value && <>
        <label className="small dim">months <input className="input sm num" type="number" min={-999} max={999} value={value.months} aria-label={`${label}: months (minus for before)`} onChange={(e) => onChange({ ...value, months: num(e.target.value) })} /></label>
        <label className="small dim">days <input className="input sm num" type="number" min={-999} max={999} value={value.days} aria-label={`${label}: days (minus for before)`} onChange={(e) => onChange({ ...value, days: num(e.target.value) })} /></label>
        {!startOnly && <input className="input sm" type="time" value={value.time ?? ''} aria-label={`${label}: time`} onChange={(e) => onChange({ ...value, time: e.target.value || null })} />}
        <span className="dim small">{describeRel(value)}</span>
      </>}
    </span>
  );
}

function StepEditor({ item, payload, depth, open, onToggle, onChange, onRemove, onMove }: {
  item: TemplateItem; payload: TemplatePayload; depth: number; open: boolean; onToggle: () => void;
  onChange: (ch: Partial<TemplateItem>) => void; onRemove: () => void; onMove: (d: -1 | 1) => void;
}) {
  const data = useData();
  const people = peopleList(data).filter((p) => !p.isSelf);
  const fields = fieldList(data).filter((f) => payload.fieldIds.some((r) => sameRef(data, r, f.id)) || item.fields[String(f.id)] !== undefined);
  const below = new Set([item.key]);
  for (let grew = true; grew;) { grew = false; for (const i of payload.items) if (i.parentKey && below.has(i.parentKey) && !below.has(i.key)) { below.add(i.key); grew = true; } }
  const dates = [item.scheduled && `planned ${describeRel(item.scheduled)}`, item.deadline && `due ${describeRel(item.deadline)}`, item.start && item.end && 'with a span'].filter(Boolean).join(', ');
  return (
    <div className={`tpl-step ${open ? 'open' : ''}`} style={{ marginLeft: depth * 20 }}>
      <div className="tpl-step-head">
        {item.kind === 'milestone' && <Diamond className="ms" aria-label="Milestone" />}
        <input className="input sm" value={item.title} aria-label="Step" onChange={(e) => onChange({ title: e.target.value })} />
        <button className="mchip btnish plain" onClick={onToggle} aria-expanded={open}>{dates || 'No date'}{item.optional ? ' · optional' : ''}<ChevronDown aria-hidden className={`chev ${open ? 'up' : ''}`} /></button>
        <button className="icon-btn sm" aria-label={`Move ${item.title} up`} onClick={() => onMove(-1)}><ArrowUp aria-hidden /></button>
        <button className="icon-btn sm" aria-label={`Move ${item.title} down`} onClick={() => onMove(1)}><ArrowDown aria-hidden /></button>
        <button className="icon-btn sm" aria-label={`Remove ${item.title}`} onClick={onRemove}><Trash2 aria-hidden /></button>
      </div>
      {open && (
        <div className="tpl-step-body">
          <div className="frow"><span className="flabel"><span>Planned</span></span><div className="fvalue"><RelInput value={item.scheduled} onChange={(r) => onChange({ scheduled: r })} label="Planned" /></div></div>
          <div className="frow"><span className="flabel"><span>Deadline</span></span><div className="fvalue"><RelInput value={item.deadline} onChange={(r) => onChange({ deadline: r })} label="Deadline" /></div></div>
          <div className="frow"><span className="flabel"><span>Starts</span></span><div className="fvalue"><RelInput value={item.start} onChange={(r) => onChange({ start: r })} label="Starts" /></div></div>
          <div className="frow"><span className="flabel"><span>Ends</span></span><div className="fvalue"><RelInput value={item.end} onChange={(r) => onChange({ end: r })} label="Ends" /></div></div>
          <div className="frow"><span className="flabel"><span>Kind</span></span><div className="fvalue">
            <select className="fselect" value={item.kind} aria-label="Kind" onChange={(e) => onChange({ kind: e.target.value as TemplateItem['kind'] })}><option value="task">A step</option><option value="milestone">A milestone</option></select>
            <label className="check"><input type="checkbox" checked={item.optional} onChange={(e) => onChange({ optional: e.target.checked })} />Optional (you choose each time)</label>
          </div></div>
          <div className="frow"><span className="flabel"><span>Where</span></span><div className="fvalue">
            <select className="fselect" aria-label="Section" value={item.sectionKey ?? ''} disabled={!!item.parentKey} onChange={(e) => onChange({ sectionKey: e.target.value || null })}>
              <option value="">No section</option>{payload.sections.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
            <select className="fselect" aria-label="Under" value={item.parentKey ?? ''} onChange={(e) => onChange({ parentKey: e.target.value || null })}>
              <option value="">Not under another step</option>{payload.items.filter((i) => !below.has(i.key)).map((i) => <option key={i.key} value={i.key}>Under “{i.title}”</option>)}
            </select>
          </div></div>
          <div className="frow"><span className="flabel"><span>Priority, time</span></span><div className="fvalue">
            <select className="fselect" aria-label="Priority" value={item.priority} onChange={(e) => onChange({ priority: e.target.value as TemplateItem['priority'] })}>{PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}</select>
            <select className="fselect" aria-label="Time needed" value={item.estimateMin ?? ''} onChange={(e) => onChange({ estimateMin: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Time: not sure</option>{ESTIMATES.map((m) => <option key={m} value={m}>about {minutesLabel(m)}</option>)}
            </select>
            <select className="fselect" aria-label="Reminders" value={reminderKey(item.notify)} onChange={(e) => onChange({ notify: REMINDERS[e.target.value as keyof typeof REMINDERS].value })}>
              {Object.entries(REMINDERS).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
            </select>
          </div></div>
          <div className="frow"><span className="flabel"><span>Waits for</span></span><div className="fvalue choice-chips">
            {payload.items.filter((i) => i.key !== item.key).map((i) => (
              <button key={i.key} className={`mchip btnish ${item.dependsOn.includes(i.key) ? 'lavender' : 'plain'}`} aria-pressed={item.dependsOn.includes(i.key)}
                onClick={() => onChange({ dependsOn: item.dependsOn.includes(i.key) ? item.dependsOn.filter((d) => d !== i.key) : [...item.dependsOn, i.key] })}>{i.title}</button>
            ))}
          </div></div>
          <div className="frow"><span className="flabel"><span>People</span></span><div className="fvalue stack s2">
            {item.people.map((p, n) => (
              <div key={n} className="inline-form">
                <span>{find(data, data.people, p.personId)?.name ?? 'Someone removed'}</span>
                <select className="fselect" aria-label="Role" value={p.role} onChange={(e) => onChange({ people: item.people.map((x, j) => (j === n ? { ...x, role: e.target.value as typeof p.role } : x)) })}>
                  {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
                <button className="icon-btn sm" aria-label="Remove" onClick={() => onChange({ people: item.people.filter((_, j) => j !== n) })}><Trash2 aria-hidden /></button>
              </div>
            ))}
            {people.length > 0 && (
              <select className="fselect" value="" aria-label="Add a person" onChange={(e) => { if (e.target.value) onChange({ people: [...item.people, { personId: toRef(e.target.value), role: 'involved' }] }); }}>
                <option value="">Add a person…</option>{people.map((p) => <option key={String(p.id)} value={String(p.id)}>{p.name}</option>)}
              </select>
            )}
          </div></div>
          {fields.map((f) => (
            <div key={String(f.id)} className="frow"><span className="flabel"><span>{f.name}</span></span><div className="fvalue">
              {f.type === 'select' ? (
                <select className="fselect" aria-label={f.name} value={String(item.fields[String(f.id)] ?? '')} onChange={(e) => onChange({ fields: setField(item.fields, String(f.id), e.target.value || null) })}>
                  <option value="">None</option>{(f.options.choices ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              ) : f.type === 'checkbox' ? (
                <input type="checkbox" checked={item.fields[String(f.id)] === true} aria-label={f.name} onChange={(e) => onChange({ fields: setField(item.fields, String(f.id), e.target.checked) })} />
              ) : (
                <input className="input sm" aria-label={f.name} defaultValue={item.fields[String(f.id)] === undefined ? '' : String(item.fields[String(f.id)])}
                  onBlur={(e) => { const raw = e.target.value.trim(); const v = !raw ? null : f.type === 'number' || f.type === 'currency' ? Number(raw.replace(/[$,£€\s]/g, '')) : raw; onChange({ fields: setField(item.fields, String(f.id), v !== null && checkValue(f, v).ok ? v : null) }); }} />
              )}
            </div></div>
          ))}
          <Field label="Checklist" optional htmlFor={`tpl-cl-${item.key}`} help="One item per line.">
            <textarea id={`tpl-cl-${item.key}`} className="notes-edit" rows={3} value={item.checklist.join('\n')} onChange={(e) => onChange({ checklist: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) })} />
          </Field>
        </div>
      )}
    </div>
  );
}

const setField = (cur: Record<string, unknown>, id: string, v: unknown) => {
  const next = { ...cur };
  if (v === null) delete next[id]; else next[id] = v;
  return next;
};

// ── making a project from a template: the preview ─────────────────────────

export function UseTemplatePage() {
  const { id } = useParams();
  const data = useData();
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const tpl = find(data, data.templates, id ? toRef(id) : null);
  const [start, setStart] = useState(day.today);
  const [deadline, setDeadline] = useState<string | null | undefined>(undefined);
  const [vars, setVars] = useState<Record<string, string>>({});
  const [name, setName] = useState<string | null>(null);
  const [areaId, setAreaId] = useState<string | undefined>(undefined);
  const [overrides, setOverrides] = useState<Record<string, ItemOverride>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [previewKey] = useState(uuid);
  const input: InstanceInput = useMemo(() => ({
    start, variables: vars, overrides, ...(deadline !== undefined ? { deadline } : {}), ...(name !== null ? { name } : {}), ...(areaId !== undefined ? { areaId: areaId ? toRef(areaId) : null } : {}),
  }), [start, vars, overrides, deadline, name, areaId]);
  const plan = useMemo(() => (tpl ? planProject(tpl.payload, input, previewKey) : null), [tpl, input, previewKey]);
  if (!tpl || tpl.deletedAt || !plan) return <Empty icon={<LayoutTemplate aria-hidden />} title="That template isn’t here" action={<Link className="btn" to="/templates">All templates</Link>} />;
  const over = (key: string, ch: ItemOverride) => setOverrides((o) => ({ ...o, [key]: { ...o[key], ...ch } }));
  const make = () => {
    const ref = act.template.use(tpl, input, plan.name);
    nav(`/projects/${String(ref)}`);
  };
  const steps = tpl.payload.items;
  const planned = new Map(plan.tasks.map((t) => [t.itemKey, t]));
  return (
    <>
      <PageHead crumbs={<><Link to="/templates">Templates</Link><span aria-hidden>›</span><Link to={`/templates/${String(tpl.id)}`}>{tpl.name}</Link></>} title="Make a project"
        sub="Check the dates and change anything for this project. The template stays as it is." />
      <div className="stack s4">
        <div className="panel stack s3">
          <Field label="Project name" htmlFor="ut-name"><input id="ut-name" className="input" value={plan.name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="inline-form wrap">
            <Field label="Starts" htmlFor="ut-start"><input id="ut-start" className="input" type="date" value={start} onChange={(e) => e.target.value && setStart(e.target.value)} /></Field>
            <Field label="Deadline" optional htmlFor="ut-dl"><input id="ut-dl" className="input" type="date" value={plan.deadlineDate ?? ''} onChange={(e) => setDeadline(e.target.value || null)} /></Field>
            <Field label="Area" optional htmlFor="ut-area">
              <select id="ut-area" className="select" value={areaId ?? (plan.areaId != null ? String(plan.areaId) : '')} onChange={(e) => setAreaId(e.target.value)}>
                <option value="">No area</option>{areaList(data).map((a) => <option key={String(a.id)} value={String(a.id)}>{a.name}</option>)}
              </select>
            </Field>
          </div>
          {tpl.payload.variables.map((v) => (
            <Field key={v.name} label={v.label} htmlFor={`ut-v-${v.name}`}><input id={`ut-v-${v.name}`} className="input" value={vars[v.name] ?? v.default} onChange={(e) => setVars({ ...vars, [v.name]: e.target.value })} /></Field>
          ))}
          {plan.warnings.length > 0 && <ul className="flag-list">{plan.warnings.map((w) => <li key={w}><TriangleAlert aria-hidden /><span>{w}</span></li>)}</ul>}
        </div>
        <section className="panel" aria-label="What it makes">
          <div className="group-head"><h2>What it makes</h2><span className="muted small">{plural(plan.tasks.length, 'step')}{plan.excluded.length ? `, ${plan.excluded.length} left out` : ''}</span></div>
          <ul className="plan-list">
            {steps.map((i) => {
              const p = planned.get(i.key);
              const left = !p;
              const f = p?.fields;
              const section = tpl.payload.sections.find((s) => s.key === i.sectionKey)?.name;
              return (
                <li key={i.key} className={left ? 'left-out' : ''} style={{ paddingLeft: (i.parentKey ? 28 : 0) + 4 }}>
                  <label className="check"><input type="checkbox" checked={!left} disabled={!!i.parentKey && !planned.has(i.parentKey)} onChange={(e) => over(i.key, { exclude: !e.target.checked })} aria-label={`Include ${i.title}`} /></label>
                  <div className="pl-main">
                    <span className="pl-title">{i.kind === 'milestone' && <Diamond className="ms" aria-hidden />}{f?.title ?? i.title}{i.optional && <span className="mchip plain">Optional</span>}</span>
                    {f && <span className="dim small">{[section, f.scheduledDate && `planned ${dayInline(f.scheduledDate, day.today)}${f.scheduledTime ? ` ${f.scheduledTime}` : ''}`, f.deadlineDate && `due ${dayInline(f.deadlineDate, day.today)}`, f.startDate && f.endDate && `${dayInline(f.startDate, day.today)} to ${dayInline(f.endDate, day.today)}`, p.dependsOn.length && `waits for ${plural(p.dependsOn.length, 'step')}`].filter(Boolean).join(' · ') || 'No date'}</span>}
                    {editing === i.key && f && (
                      <div className="inline-form wrap">
                        <input className="input sm" value={f.title ?? ''} aria-label="Title for this project" onChange={(e) => over(i.key, { title: e.target.value })} />
                        <label className="small dim">Planned <input className="input sm" type="date" value={f.scheduledDate ?? ''} onChange={(e) => over(i.key, { scheduledDate: e.target.value || null })} /></label>
                        <label className="small dim">Due <input className="input sm" type="date" value={f.deadlineDate ?? ''} onChange={(e) => over(i.key, { deadlineDate: e.target.value || null })} /></label>
                      </div>
                    )}
                  </div>
                  {f && <button className="link small" onClick={() => setEditing(editing === i.key ? null : i.key)}>{editing === i.key ? 'Done' : 'Change'}</button>}
                </li>
              );
            })}
          </ul>
        </section>
        <div className="save-bar">
          <Button variant="primary" onClick={make} disabled={!plan.name.trim()}>Make the project</Button>
          <Link className="btn ghost" to={`/templates/${String(tpl.id)}`}>Back</Link>
        </div>
      </div>
    </>
  );
}

