// A project's own settings, kept out of the way until you want them: its
// start, the custom fields its tasks show, and when it needs attention (your
// usual thresholds, its own, or a rule switched off). And saving it as a
// template, with its dates made relative to its start or its deadline.

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ATTENTION_RULES, type AttentionRuleName, type HealthOverrides, type Project, type Ref, type Task } from '../../../shared/tasks/model';
import { DEFAULT_HEALTH, healthOf } from '../../../shared/tasks/projects';
import { projectAnchor, templateFromProject } from '../../../shared/templates/plan';
import { useActions } from '../store/actions';
import { sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { fieldList } from '../store/select';
import { dayInline } from '../format';
import { Button, Dialog, Field } from './ui';

const RULE_OFF: Record<AttentionRuleName, string> = {
  overdue: 'Overdue', milestone: 'A milestone’s date passed', at_risk: 'Deadline at risk', stalled: 'Stalled', no_next: 'No next step',
};
const SHARES = [0.25, 0.5, 0.75];

export function ProjectSettings({ p, onClose }: { p: Project; onClose: () => void }) {
  const data = useData();
  const act = useActions();
  const fields = fieldList(data);
  const yours = { ...DEFAULT_HEALTH, ...(data.settings.projectHealth ?? {}) };
  const now = healthOf(p, data.settings.projectHealth);
  const [start, setStart] = useState(p.startDate ?? '');
  const [shown, setShown] = useState<Ref[]>(p.fieldIds);
  const [own, setOwn] = useState(!!(p.health && (p.health.stallDays || p.health.riskDays || p.health.riskShare)));
  const [stall, setStall] = useState(now.stallDays);
  const [risk, setRisk] = useState(now.riskDays);
  const [share, setShare] = useState(now.riskShare);
  const [off, setOff] = useState<AttentionRuleName[]>(now.off);
  const save = () => {
    const health: HealthOverrides | null = own || off.length ? { ...(own ? { stallDays: stall, riskDays: risk, riskShare: share } : {}), ...(off.length ? { off } : {}) } : null;
    act.project.update(p, { startDate: start || null, fieldIds: shown, health }, `Saved ${p.name}’s settings`);
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title={`${p.name}: settings`} footer={<><Button variant="primary" onClick={save}>Save</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></>}>
      <div className="stack s4">
        <Field label="Starts" help="The day work begins. A template made from it counts dates from here." optional htmlFor="ps-start">
          <input id="ps-start" className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        {fields.length > 0 && (
          <fieldset className="checks">
            <legend className="legend">Fields its tasks show</legend>
            {fields.map((f) => (
              <label key={String(f.id)} className="check"><input type="checkbox" checked={shown.some((r) => sameRef(data, r, f.id))}
                onChange={(e) => setShown(e.target.checked ? [...shown, f.id] : shown.filter((r) => !sameRef(data, r, f.id)))} />{f.name}</label>
            ))}
          </fieldset>
        )}
        <fieldset className="checks">
          <legend className="legend">When it needs attention</legend>
          <label className="check"><input type="radio" name="ps-h" checked={!own} onChange={() => setOwn(false)} />Your usual: stalled after {yours.stallDays} quiet days; at risk {yours.riskDays} days before its deadline with more than {Math.round(yours.riskShare * 100)}% open</label>
          <label className="check"><input type="radio" name="ps-h" checked={own} onChange={() => setOwn(true)} />Its own:</label>
          {own && (
            <div className="health-own">
              <label>Stalled after <input className="input sm num" type="number" min={1} max={365} value={stall} onChange={(e) => setStall(Math.max(1, Number(e.target.value) || 1))} aria-label="Stalled after (days)" /> quiet days</label>
              <label>At risk <input className="input sm num" type="number" min={1} max={90} value={risk} onChange={(e) => setRisk(Math.max(1, Number(e.target.value) || 1))} aria-label="At risk (days before the deadline)" /> days before its deadline,
                with more than <select className="select compact" value={share} onChange={(e) => setShare(Number(e.target.value))} aria-label="Share still open">{SHARES.map((x) => <option key={x} value={x}>{Math.round(x * 100)}%</option>)}</select> open</label>
            </div>
          )}
          <p className="muted small">Never flag it as:</p>
          {ATTENTION_RULES.map((r) => (
            <label key={r} className="check"><input type="checkbox" checked={off.includes(r)} onChange={(e) => setOff(e.target.checked ? [...off, r] : off.filter((x) => x !== r))} />{RULE_OFF[r]}</label>
          ))}
        </fieldset>
      </div>
    </Dialog>
  );
}

export function SaveAsTemplate({ p, tasks, onClose }: { p: Project; tasks: Task[]; onClose: () => void }) {
  const day = useDay();
  const act = useActions();
  const nav = useNavigate();
  const [name, setName] = useState(p.name);
  const [from, setFrom] = useState<'start' | 'deadline'>('start');
  const [anchor, setAnchor] = useState(() => projectAnchor(p, tasks, day.today));
  const payload = useMemo(() => templateFromProject(p, tasks, { anchor, from }), [p, tasks, anchor, from]);
  const items = payload.items ?? [];
  const save = () => {
    const ref = act.template.create(name.trim(), payload);
    onClose();
    nav(`/templates/${String(ref)}`);
  };
  return (
    <Dialog open onClose={onClose} title="Save as a template" sub="Make this project again whenever you need it. The project itself doesn’t change."
      footer={<><Button variant="primary" disabled={!name.trim()} onClick={save}>Save the template</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></>}>
      <div className="stack s4">
        <Field label="Name" htmlFor="tpl-name"><input id="tpl-name" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <fieldset className="checks">
          <legend className="legend">Its dates count from</legend>
          <label className="check"><input type="radio" name="tpl-from" checked={from === 'start'} onChange={() => setFrom('start')} />The start, which for this project is
            <input className="input sm" type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} aria-label="This project’s start" /></label>
          {p.deadlineDate && <label className="check"><input type="radio" name="tpl-from" checked={from === 'deadline'} onChange={() => setFrom('deadline')} />The deadline ({dayInline(p.deadlineDate, day.today)}), counting back</label>}
        </fieldset>
        <p className="muted small">
          {items.length} {items.length === 1 ? 'step' : 'steps'}{payload.sections?.length ? ` in ${payload.sections.length} sections` : ''}
          {items.filter((i) => i.kind === 'milestone').length ? `, ${items.filter((i) => i.kind === 'milestone').length} milestones` : ''}.
          Checklists, people, estimates, reminders, fields and what waits for what come too. Finished steps are kept as steps; cancelled ones are left out.
        </p>
      </div>
    </Dialog>
  );
}
