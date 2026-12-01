// Making or changing a routine. Simple first: pick what kind of thing it is,
// name it, say when ("every day at 10am and 10pm"), and see the next
// occurrences before saving. Everything else (what happens if one's missed,
// windows and grace, counting toward a target, its group, what each one
// includes) is under More options, with sensible defaults for the kind.
//
// For messages you can pick several platforms at once: each becomes its own
// routine in one group, sharing the schedule, so each is ticked on its own.
// Changing the schedule of an existing routine applies from today (or a date
// you choose); what happened before stays exactly as it was.

import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { agenda, currentVersion, pausesFor, versionsOf } from '../../../shared/recurrence/agenda';
import { plan } from '../../../shared/recurrence/plan';
import { describe } from '../../../shared/recurrence/describe';
import { parseRecurrence } from '../../../shared/recurrence/parse';
import { POLICIES, POLICY_HELP, POLICY_LABEL, PROJECT_POLICIES, PROJECT_POLICY_HELP, type Policy, RuleSpecSchema, type RuleSpec, type SlotTime, WEEKDAY_CODES, normalizeSpec } from '../../../shared/recurrence/rule';
import { addDays } from '../../../shared/time/civil';
import { CHANNELS, CHANNEL_LABEL, type Channel, type Preset, type Ref, type Routine } from '../../../shared/tasks/model';
import { useActions } from '../store/actions';
import { find, sameRef } from '../store/local';
import { useData, useDay } from '../store/react';
import { ctxOfDay } from '../store/routines';
import { groupList, pauseList, rowsByRoutine, templateList } from '../store/select';
import { ChannelIcon } from '../components/Occurrences';
import { DEFAULT_ITEM_NOTIFY, type ItemNotify } from '../../../shared/notify';
import { Button, Empty, Field, FormError, PageHead, Panel } from '../components/ui';
import { shortDay, timeLabel } from '../format';

type Mode = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'after' | 'goal';
const MODE_LABEL: Record<Mode, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly', after: 'After done', goal: 'A goal' };
const DAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MESSAGING: Channel[] = ['text', 'whatsapp', 'imessage', 'email', 'call', 'discord'];
const PLATFORM_NAME: Partial<Record<Channel, string>> = { text: 'Texts', whatsapp: 'WhatsApp', imessage: 'iMessage', email: 'Email', call: 'Calls', discord: 'Discord' };

interface PresetDef { label: string; when: string; policy: Policy; necessity: 'must' | 'optional'; hint: string; tweak?: (s: RuleSpec) => RuleSpec }
const PRESETS: Record<Exclude<Preset, 'custom'>, PresetDef> & { custom: PresetDef } = {
  communication: { label: 'Messages', when: 'every day at 10am and 10pm', policy: 'expire', necessity: 'must', hint: 'Checking and replying. A missed session expires: it never piles up.', tweak: labelTimes },
  chore: { label: 'Chore', when: 'every saturday', policy: 'carry_one', necessity: 'must', hint: 'Stays until done; only the latest one is kept.' },
  bill: { label: 'Bill', when: 'monthly on the 1st', policy: 'carry_each', necessity: 'must', hint: 'Each one stays until it’s paid.', tweak: (s) => ({ ...s, deadlineDays: 4 }) },
  habit: { label: 'Habit or goal', when: '3 times a week', policy: 'expire', necessity: 'optional', hint: 'Any days you like; the week counts, not the day.' },
  maintenance: { label: 'Maintenance', when: '3 months after done', policy: 'carry_one', necessity: 'optional', hint: 'The next one is counted from when you last did it.' },
  work: { label: 'Work', when: 'every friday', policy: 'carry_one', necessity: 'must', hint: 'A recurring responsibility.' },
  admin: { label: 'Admin', when: 'monthly on the last weekday', policy: 'carry_each', necessity: 'must', hint: 'Paperwork and life admin.' },
  // made from a person's page (Important dates), so it isn't offered here
  anniversary: { label: 'Important date', when: 'every year on jan 1', policy: 'expire', necessity: 'must', hint: 'A birthday or anniversary: add it from the person’s page, with its reminders and prep.' },
  custom: { label: 'Something else', when: 'every day', policy: 'expire', necessity: 'must', hint: '' },
};

/** "Morning" / "Evening" for a session's times, and a 3-hour window for the morning one (your messages). */
function labelTimes(s: RuleSpec): RuleSpec {
  if (s.times.length < 2) return s;
  return { ...s, times: s.times.map((t, i) => ({ ...t, label: t.label ?? (t.at < '12:00' ? 'Morning' : t.at < '17:00' ? 'Afternoon' : 'Evening'), ...(i < s.times.length - 1 && t.after === undefined ? { after: 180 } : {}) })) };
}

function modeOf(s: RuleSpec): Mode {
  if (s.mode === 'after_completion') return 'after';
  if (s.mode === 'goal') return 'goal';
  return s.freq ?? 'daily';
}

export function NewRoutinePage() { return <RoutineEditor />; }

export function EditRoutinePage() {
  const { id = '' } = useParams();
  const data = useData();
  const ref: Ref = /^\d+$/.test(id) ? Number(id) : (id as `k:${string}`);
  const r = find(data, data.routines, ref);
  if (!r || r.deletedAt) return <Empty title="That routine isn’t here" action={<Link className="btn" to="/routines">All routines</Link>} />;
  return <RoutineEditor key={String(r.id)} routine={r} />;
}

function RoutineEditor({ routine }: { routine?: Routine }) {
  const day = useDay();
  const data = useData();
  const act = useActions();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editing = !!routine;
  const pctx = { today: day.today, now: day.time, weekStart: day.weekStart };
  const initialPreset = (routine?.preset ?? (params.get('preset') as Preset | null) ?? 'custom') as Preset;
  const startSpec = (p: Preset): RuleSpec => {
    const def = PRESETS[p] ?? PRESETS.custom;
    const parsed = parseRecurrence(def.when, pctx).spec;
    return def.tweak ? def.tweak(parsed) : parsed;
  };

  const [preset, setPreset] = useState<Preset>(initialPreset);
  // from a template's page ("Make it repeat"): named after it, monthly on the 1st to begin with
  const startTemplate = !routine && params.get('template') ? find(data, data.templates, /^\d+$/.test(params.get('template')!) ? Number(params.get('template')) : (params.get('template') as Ref)) : undefined;
  const FIRST = 'monthly on the 1st';
  const [title, setTitle] = useState(routine?.title ?? startTemplate?.name ?? '');
  const [spec, setSpec] = useState<RuleSpec>(() => (routine ? currentVersion(routine, day.today)?.spec ?? startSpec('custom') : startTemplate ? parseRecurrence(FIRST, pctx).spec : startSpec(initialPreset)));
  const [text, setText] = useState(routine ? '' : startTemplate ? FIRST : PRESETS[initialPreset]?.when ?? '');
  const [understood, setUnderstood] = useState<string | null>(null);
  // a recurring project: each occurrence makes a project from a template (?template=… from a template's page)
  const fromTemplate = params.get('template');
  const [creates, setCreates] = useState<'task' | 'project'>(routine?.creates ?? (fromTemplate ? 'project' : 'task'));
  const [templateId, setTemplateId] = useState<Ref | null>(routine?.templateId ?? (fromTemplate ? (/^\d+$/.test(fromTemplate) ? Number(fromTemplate) : (fromTemplate as Ref)) : null));
  const [carryCap, setCarryCap] = useState<number | null>(routine?.carryCap ?? null);
  const [policy, setPolicy] = useState<Policy>(routine?.missedPolicy ?? (fromTemplate ? 'ask' : PRESETS[initialPreset]?.policy ?? 'expire'));
  const policies: readonly Policy[] = creates === 'project' ? PROJECT_POLICIES : POLICIES;
  const helpFor = (p: Policy) => (creates === 'project' ? PROJECT_POLICY_HELP[p as (typeof PROJECT_POLICIES)[number]] : POLICY_HELP[p]);
  const chooseCreates = (c: 'task' | 'project') => {
    setCreates(c);
    if (c === 'project' && !(PROJECT_POLICIES as readonly string[]).includes(policy)) setPolicy('ask');
  };
  const recurring = { creates, templateId: creates === 'project' ? templateId : null, carryCap: policy === 'carry_each' ? carryCap : null };
  const [necessity, setNecessity] = useState<'must' | 'optional'>(routine?.necessity ?? PRESETS[initialPreset]?.necessity ?? 'must');
  const [channel, setChannel] = useState<Channel | null>(routine?.channel ?? null);
  const [platforms, setPlatforms] = useState<Set<Channel>>(() => new Set(initialPreset === 'communication' && !routine ? ['text', 'whatsapp', 'imessage'] as Channel[] : []));
  const messagesGroup = groupList(data).find((g) => g.name.toLowerCase() === 'messages');
  const [groupId, setGroupId] = useState<Ref | null>(routine?.groupId ?? (initialPreset === 'communication' ? messagesGroup?.id ?? null : null));
  const [newGroup, setNewGroup] = useState(initialPreset === 'communication' && !messagesGroup && !routine ? 'Messages' : '');
  const [checklist, setChecklist] = useState((routine?.template.checklist ?? []).join('\n'));
  const [notes, setNotes] = useState(routine?.template.description ?? '');
  const [notify, setNotify] = useState<ItemNotify>(routine?.notify ?? DEFAULT_ITEM_NOTIFY);
  const notifyValue = notify.mode === 'default' && !notify.escalate ? null : notify;
  const [more, setMore] = useState(editing);
  const [applyFrom, setApplyFrom] = useState(day.today);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const many = !editing && preset === 'communication' && platforms.size > 0;

  const choosePreset = (p: Preset) => {
    setPreset(p);
    const def = PRESETS[p];
    setText(def.when);
    setSpec(startSpec(p));
    setPolicy(def.policy);
    setNecessity(def.necessity);
    setUnderstood(null);
    if (p === 'communication') { setGroupId(messagesGroup?.id ?? null); setNewGroup(messagesGroup ? '' : 'Messages'); if (!platforms.size) setPlatforms(new Set(['text', 'whatsapp', 'imessage'])); }
    else { setPlatforms(new Set()); setNewGroup(''); }
  };

  const onText = (v: string) => {
    setText(v);
    if (!v.trim()) { setUnderstood(null); return; }
    // a target you set with the controls carries over to new words; one that came from the words being replaced
    // (the habit preset's "3 times a week") doesn't, or "every day" would become "3 a day"
    const before = text.trim() ? parseRecurrence(text, pctx, { tz: spec.tz, startDate: spec.startDate }) : null;
    const fromWords = !!before?.ok && before.spec.measure !== 'check';
    const keep = { ...(fromWords ? {} : { measure: spec.measure, target: spec.target, unit: spec.unit, stretch: spec.stretch }), graceMin: spec.graceMin, tz: spec.tz, startDate: spec.startDate };
    const p = parseRecurrence(v, pctx, keep);
    if (p.ok) {
      const next = preset === 'communication' ? labelTimes(p.spec) : p.spec;
      setSpec(next);
      setUnderstood(null);
    } else setUnderstood(p.understood.length ? `Got “${p.understood.join(' ')}”. Say how often, e.g. “every day at 9am”.` : 'Try “every day at 10am and 10pm”, “every other monday”, “3 times a week” or “90 days after done”.');
  };
  /** A change from the controls: the words above stop applying, the summary shows the result. */
  const patch = (p: Partial<RuleSpec>) => { setSpec((s) => ({ ...s, ...p })); setText(''); setUnderstood(null); };

  const valid = RuleSpecSchema.safeParse(normalizeSpec(spec));
  const specError = valid.success ? null : valid.error.issues[0]?.message ?? 'That schedule doesn’t work yet.';

  // the next occurrences, exactly as Today and Upcoming will show them
  const preview = useMemo(() => {
    if (!valid.success) return [];
    const ctx = ctxOfDay(day);
    const now = day.now.toISOString();
    const base: Routine = routine ?? {
      id: 'k:00000000-0000-4000-8000-000000000000', key: null, title: title || 'This routine', description: '', groupId: null, areaId: null, projectId: null, preset,
      status: 'active', priority: 'normal', necessity, channel, missedPolicy: policy, template: {}, estimateMin: null, notify: null, rules: [], lastCompletedAt: null,
      lastOccurrence: null, personId: null, prepFor: null, originDate: null, creates: 'task', templateId: null, carryCap: null, rank: 'm', createdAt: now, updatedAt: now, deletedAt: null, version: 0,
    };
    const s = normalizeSpec(spec);
    const rules = editing && changedSchedule(routine, spec, day.today)
      ? [...base.rules.filter((v) => v.layer === 'override' || v.effectiveFrom < applyFrom).map((v) => (v.layer === 'base' && (!v.effectiveUntil || v.effectiveUntil > applyFrom) ? { ...v, effectiveUntil: applyFrom } : v)),
        { id: 'k:draft' as const, key: null, layer: 'base' as const, effectiveFrom: applyFrom, effectiveUntil: null, spec: s }]
      : editing ? base.rules : [{ id: 'k:draft' as const, key: null, layer: 'base' as const, effectiveFrom: s.startDate, effectiveUntil: null, spec: s }];
    const draft: Routine = { ...base, missedPolicy: policy, status: 'active', rules };
    const span = s.mode === 'after_completion' ? 1100 : s.freq === 'yearly' ? 1100 : s.freq === 'monthly' ? 400 : s.mode === 'goal' ? 70 : s.freq === 'weekly' ? 120 : 30;
    const rows = routine ? (rowsByRoutine(data).get(String(routine.id)) ?? []).filter((t) => !t.completedAt) : [];
    return agenda({ routines: [draft], pauses: pauseList(data), rows: new Map(routine ? [[String(routine.id), rows]] : []), from: day.today, to: addDays(day.today, span), now: day.now, ctx })
      .filter((o) => !o.task.completedAt).slice(0, 8);
  }, [valid.success, spec, routine, editing, applyFrom, policy, necessity, channel, title, preset, data, day]);

  const save = () => {
    setError(null);
    if (!valid.success) { setError(specError); return; }
    const s = normalizeSpec(spec);
    const template = { ...(checklist.trim() ? { checklist: checklist.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 50) } : {}), ...(notes.trim() ? { description: notes } : {}) };
    let group = groupId;
    if (newGroup.trim() && !groupId) group = act.group.create(newGroup.trim());
    if (!editing) {
      if (many) {
        act.routine.createMany([...platforms].map((ch) => ({ title: PLATFORM_NAME[ch] ?? CHANNEL_LABEL[ch], preset, missedPolicy: policy, necessity, channel: ch, groupId: group, template, notify: notifyValue })), s);
        navigate('/routines');
        return;
      }
      if (!title.trim()) { setError('Give it a name.'); return; }
      if (creates === 'project' && templateId == null) { setError('Choose the template each project is made from.'); return; }
      const ref = act.routine.create({ title: title.trim(), preset, missedPolicy: policy, necessity, channel, groupId: group, template, notify: notifyValue, ...recurring }, s);
      navigate(`/routines/${String(ref)}`);
      return;
    }
    const r = routine!;
    if (!title.trim()) { setError('Give it a name.'); return; }
    const changes: Parameters<typeof act.routine.update>[1] = {};
    if (title.trim() !== r.title) changes.title = title.trim();
    if (policy !== r.missedPolicy) changes.missedPolicy = policy;
    if (creates === 'project' && templateId == null) { setError('Choose the template each project is made from.'); return; }
    if (creates !== r.creates) changes.creates = creates;
    if (!sameRef(data, recurring.templateId, r.templateId) && !(recurring.templateId == null && r.templateId == null)) changes.templateId = recurring.templateId;
    if (recurring.carryCap !== r.carryCap) changes.carryCap = recurring.carryCap;
    if (necessity !== r.necessity) changes.necessity = necessity;
    if (channel !== r.channel) changes.channel = channel;
    if (!sameRef(data, group, r.groupId) && !(group == null && r.groupId == null)) changes.groupId = group;
    if (preset !== r.preset) changes.preset = preset;
    if (JSON.stringify(template) !== JSON.stringify(r.template)) changes.template = template;
    if (JSON.stringify(notifyValue) !== JSON.stringify(r.notify)) changes.notify = notifyValue;
    if (Object.keys(changes).length) act.routine.update(r, changes);
    if (changedSchedule(r, spec, day.today)) act.routine.reschedule(r, s, applyFrom, removed.filter((t) => keep.has(t.occurrenceKey!)).map((t) => t.occurrenceKey!));
    navigate(`/routines/${String(r.id)}`);
  };

  // open occurrences the new schedule no longer has: cancelled, unless you keep them as tasks
  const removed = useMemo(() => {
    if (!routine || !valid.success || !changedSchedule(routine, spec, day.today)) return [];
    const rows = (rowsByRoutine(data).get(String(routine.id)) ?? []).filter((t) => !t.completedAt && !t.deletedAt && !t.detached && (t.scheduledDate ?? '') >= applyFrom
      && (!t.windowEnd || Date.parse(t.windowEnd) > day.now.getTime()));
    if (!rows.length) return [];
    const s = normalizeSpec(spec);
    const versions = [...versionsOf(routine).filter((v) => v.layer === 'override' || v.effectiveFrom < applyFrom).map((v) => (v.layer === 'base' && (!v.effectiveUntil || v.effectiveUntil > applyFrom) ? { ...v, effectiveUntil: applyFrom } : v)),
      { layer: 'base' as const, effectiveFrom: applyFrom, effectiveUntil: null, spec: s }];
    const dates = rows.map((t) => t.scheduledDate!).sort();
    const keys = new Set(plan(versions, pausesFor(routine, pauseList(data)), addDays(dates[0]!, -1), addDays(dates[dates.length - 1]!, 2), ctxOfDay(day)).map((p) => p.slot.key));
    return rows.filter((t) => !keys.has(t.occurrenceKey!));
  }, [routine, valid.success, spec, applyFrom, data, day]);

  const mode = modeOf(spec);
  return (
    <>
      <PageHead crumbs={<><Link to="/routines">Routines</Link>{routine && <><span aria-hidden>›</span><Link to={`/routines/${String(routine.id)}`}>{routine.title}</Link></>}</>}
        title={editing ? 'Edit routine' : 'New routine'} />
      <div className="editor-grid">
        <div className="stack s4">
          {!editing && (
            <Panel title="What kind?">
              <div className="preset-chips" role="radiogroup" aria-label="Kind of routine">
                {(Object.keys(PRESETS) as Preset[]).filter((p) => p !== 'anniversary').map((p) => (
                  <button key={p} role="radio" aria-checked={preset === p} className={`pchip ${preset === p ? 'on' : ''}`} onClick={() => choosePreset(p)}>{PRESETS[p].label}</button>
                ))}
              </div>
              {PRESETS[preset]?.hint && <p className="dim small">{PRESETS[preset].hint}</p>}
            </Panel>
          )}

          <Panel>
            <div className="stack s4">
              {preset === 'communication' && !editing ? (
                <Field label="Which ones?" help={platforms.size ? `Each becomes its own routine in the group, ticked on its own. Your ${[...platforms].map((c) => PLATFORM_NAME[c]).join(', ')} replies stay separate tasks.` : 'Or name one yourself below.'}>
                  <div className="preset-chips">
                    {MESSAGING.map((c) => (
                      <button key={c} aria-pressed={platforms.has(c)} className={`pchip ${platforms.has(c) ? 'on' : ''}`}
                        onClick={() => setPlatforms((x) => { const n = new Set(x); if (n.has(c)) n.delete(c); else n.add(c); return n; })}>
                        <ChannelIcon channel={c} />{PLATFORM_NAME[c]}
                      </button>
                    ))}
                  </div>
                </Field>
              ) : null}
              {!many && (
                <Field label="Name" htmlFor="r-title">
                  <input id="r-title" className="input" value={title} maxLength={500} placeholder={preset === 'bill' ? 'e.g. Rent' : preset === 'habit' ? 'e.g. Gym' : preset === 'chore' ? 'e.g. Take out the bins' : 'What do you do?'} onChange={(e) => setTitle(e.target.value)} autoFocus={!editing} />
                </Field>
              )}
              {!many && (
                <Field label="Each time, make">
                  <div className="seg" role="radiogroup" aria-label="Each time, make">
                    <button role="radio" aria-checked={creates === 'task'} className={creates === 'task' ? 'on' : ''} onClick={() => chooseCreates('task')}>A task</button>
                    <button role="radio" aria-checked={creates === 'project'} className={creates === 'project' ? 'on' : ''} onClick={() => chooseCreates('project')}>A project from a template</button>
                  </div>
                </Field>
              )}
              {creates === 'project' && !many && (
                <Field label="Template" htmlFor="r-tpl" help="Each time, a new project is made from its latest version, dated to that time (a monthly one within its month). Projects already made never change.">
                  <select id="r-tpl" className="select" value={templateId != null ? String(templateId) : ''} onChange={(e) => setTemplateId(e.target.value ? (/^\d+$/.test(e.target.value) ? Number(e.target.value) : (e.target.value as Ref)) : null)}>
                    <option value="">Choose a template…</option>
                    {templateList(data).map((t) => <option key={String(t.id)} value={String(t.id)}>{t.name}</option>)}
                  </select>
                  {!templateList(data).length && <p className="small"><Link className="link" to="/templates/new">Make a template first</Link></p>}
                </Field>
              )}
              <Field label="When" htmlFor="r-when" help={understood ?? undefined}>
                <input id="r-when" className="input" value={text} placeholder={describe(normalizeSpec(spec))} onChange={(e) => onText(e.target.value)} />
              </Field>
              <div className={`understood ${specError ? 'bad' : ''}`} role="status">{specError ?? <><Check aria-hidden />{describe(normalizeSpec(spec))}</>}</div>

              <div className="seg wrap" role="radiogroup" aria-label="How it repeats">
                {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
                  <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => patch(modeDefaults(m, spec))}>{MODE_LABEL[m]}</button>
                ))}
              </div>
              <ScheduleControls spec={spec} patch={patch} />
            </div>
          </Panel>

          <Panel className="more-panel">
            <button className="fold-btn big" aria-expanded={more} onClick={() => setMore((v) => !v)}>
              <span><b>More options</b><span className="dim small"> · if missed: {POLICY_LABEL[policy].toLowerCase()}, {necessity === 'must' ? 'must do' : 'optional'}{spec.measure !== 'check' ? `, counts ${spec.measure === 'duration' ? 'minutes' : spec.unit ?? 'times'}` : ''}</span></span>
              <ChevronDown className={`chev ${more ? 'up' : ''}`} aria-hidden />
            </button>
            {more && (
              <div className="stack s4 more-body">
                <Field label={creates === 'project' ? 'If one isn’t finished in its time' : 'If one isn’t done in its window'}>
                  <div className="policy-cards" role="radiogroup" aria-label="If missed">
                    {policies.map((p) => (
                      <button key={p} role="radio" aria-checked={policy === p} className={`policy ${policy === p ? 'on' : ''}`} onClick={() => setPolicy(p)}>
                        <b>{POLICY_LABEL[p]}</b><span>{helpFor(p)}</span>
                      </button>
                    ))}
                  </div>
                </Field>
                {policy === 'carry_each' && (
                  <Field label="Ask me when more than this many are open" optional htmlFor="r-cap" help="Past this, you’re asked what to do with the oldest. Empty: never ask.">
                    <input id="r-cap" className="input num" type="number" min={1} max={50} value={carryCap ?? ''} onChange={(e) => setCarryCap(e.target.value ? Math.max(1, Math.min(50, Number(e.target.value))) : null)} />
                  </Field>
                )}
                <div className="fields g-2">
                  <Field label="Importance" htmlFor="r-nec">
                    <select id="r-nec" className="select" value={necessity} onChange={(e) => setNecessity(e.target.value as 'must' | 'optional')}><option value="must">Must do</option><option value="optional">Optional</option></select>
                  </Field>
                  <Field label="Grace after the window" htmlFor="r-grace" help="Done in the grace period counts as late, not missed.">
                    <select id="r-grace" className="select" value={spec.graceMin} onChange={(e) => setSpec((s) => ({ ...s, graceMin: Number(e.target.value) }))}>
                      {[0, 15, 30, 60, 120, 240].map((m) => <option key={m} value={m}>{m ? `${m} minutes` : 'None'}</option>)}
                    </select>
                  </Field>
                </div>
                <MeasureControls spec={spec} set={(p) => setSpec((s) => ({ ...s, ...p }))} />
                <div className="fields g-2">
                  <Field label="Group" htmlFor="r-group" help="Routines in a group show together on Today as one card.">
                    <select id="r-group" className="select" value={groupId == null ? (newGroup ? '__new' : '') : String(groupId)}
                      onChange={(e) => { const v = e.target.value; if (v === '__new') { setGroupId(null); setNewGroup(newGroup || 'New group'); } else { setNewGroup(''); setGroupId(v ? (/^\d+$/.test(v) ? Number(v) : (v as `k:${string}`)) : null); } }}>
                      <option value="">None</option>
                      {groupList(data).map((g) => <option key={String(g.id)} value={String(g.id)}>{g.name}</option>)}
                      <option value="__new">New group…</option>
                    </select>
                  </Field>
                  {newGroup && !groupId ? (
                    <Field label="New group’s name" htmlFor="r-newgroup"><input id="r-newgroup" className="input" value={newGroup} maxLength={80} onChange={(e) => setNewGroup(e.target.value)} /></Field>
                  ) : !many && (
                    <Field label="Channel" htmlFor="r-channel" help="For checking messages. Your replies stay separate tasks.">
                      <select id="r-channel" className="select" value={channel ?? ''} onChange={(e) => setChannel((e.target.value || null) as Channel | null)}>
                        <option value="">None</option>{CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
                      </select>
                    </Field>
                  )}
                </div>
                <div className="fields g-2">
                  <Field label="Starts" htmlFor="r-start"><input id="r-start" className="input" type="date" value={spec.startDate} onChange={(e) => e.target.value && setSpec((s) => ({ ...s, startDate: e.target.value }))} /></Field>
                  <Field label="Ends" htmlFor="r-end" help="Leave empty to keep going.">
                    <input id="r-end" className="input" type="date" value={spec.endDate ?? ''} min={spec.startDate} onChange={(e) => setSpec((s) => ({ ...s, endDate: e.target.value || null }))} />
                  </Field>
                </div>
                <Field label="Time zone" htmlFor="r-tz">
                  <select id="r-tz" className="select" value={spec.tz ?? ''} onChange={(e) => setSpec((s) => ({ ...s, tz: e.target.value || null }))}>
                    <option value="">Follows you (10 AM wherever you are)</option>
                    <option value={spec.tz ?? day.tz}>Stays on {spec.tz ?? day.tz} time</option>
                  </select>
                </Field>
                <Field label="Each one includes" htmlFor="r-check" optional help="A checklist, one item per line.">
                  <textarea id="r-check" className="input" rows={3} value={checklist} onChange={(e) => setChecklist(e.target.value)} placeholder={'e.g. Inbox to zero\nFlag anything that needs a reply'} />
                </Field>
                <Field label="Reminders" htmlFor="r-notify" help={notify.mode === 'default' ? (spec.times.length ? 'When each session starts (yours to change in Settings → Notifications). A group’s session is one reminder.' : 'None by default: it has no set time.') : undefined}>
                  <div className="stack s2">
                    <select id="r-notify" className="select" value={notify.mode} onChange={(e) => setNotify({ ...notify, mode: e.target.value as ItemNotify['mode'], reminders: e.target.value === 'custom' && !notify.reminders.length ? [{ anchor: 'window_start', offsetMin: 0 }] : notify.reminders })}>
                      <option value="default">Your defaults</option><option value="custom">Its own</option><option value="off">None</option>
                    </select>
                    {notify.mode === 'custom' && (
                      <div className="row-flex">
                        <select className="select auto" aria-label="When it opens" value={notify.reminders.find((r) => r.anchor === 'window_start')?.offsetMin ?? ''}
                          onChange={(e) => setNotify({ ...notify, reminders: [...notify.reminders.filter((r) => r.anchor !== 'window_start'), ...(e.target.value === '' ? [] : [{ anchor: 'window_start' as const, offsetMin: Number(e.target.value) }])] })}>
                          <option value="">Not when it opens</option>
                          {[0, -5, -10, -15, -30, -60].map((m) => <option key={m} value={m}>{m === 0 ? 'When it opens' : `${-m} min before it opens`}</option>)}
                        </select>
                        <select className="select auto" aria-label="Before it closes" value={notify.reminders.find((r) => r.anchor === 'window_end')?.offsetMin ?? ''}
                          onChange={(e) => setNotify({ ...notify, reminders: [...notify.reminders.filter((r) => r.anchor !== 'window_end'), ...(e.target.value === '' ? [] : [{ anchor: 'window_end' as const, offsetMin: Number(e.target.value) }])] })}>
                          <option value="">Not before it closes</option>
                          {[-15, -30, -60].map((m) => <option key={m} value={m}>{-m} min before it closes</option>)}
                        </select>
                      </div>
                    )}
                    {notify.mode !== 'off' && <label className="check small"><input type="checkbox" checked={notify.escalate} onChange={(e) => setNotify({ ...notify, escalate: e.target.checked })} />Escalate if it’s still not done</label>}
                  </div>
                </Field>
                <Field label="Notes" htmlFor="r-notes" optional><textarea id="r-notes" className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
              </div>
            )}
          </Panel>

          {editing && changedSchedule(routine, spec, day.today) && (
            <Panel title="When the new schedule starts">
              <div className="fields g-2">
                <Field label="From" htmlFor="r-from" help="Occurrences before then, and anything already done, missed or skipped, stay as they were.">
                  <input id="r-from" className="input" type="date" value={applyFrom} min={day.today} onChange={(e) => setApplyFrom(e.target.value || day.today)} />
                </Field>
              </div>
              {removed.length > 0 && (
                <fieldset className="keep-list">
                  <legend>{removed.length === 1 ? 'This open one isn’t in the new schedule' : `These ${removed.length} open ones aren’t in the new schedule`}</legend>
                  <p className="dim small">They’re cancelled, unless you keep them as ordinary tasks (with their day and time).</p>
                  {removed.map((t) => (
                    <label key={t.occurrenceKey!} className="check">
                      <input type="checkbox" checked={keep.has(t.occurrenceKey!)} onChange={() => setKeep((k) => { const n = new Set(k); if (n.has(t.occurrenceKey!)) n.delete(t.occurrenceKey!); else n.add(t.occurrenceKey!); return n; })} />
                      Keep {shortDay(t.scheduledDate!)}{t.scheduledTime ? `, ${timeLabel(t.scheduledTime)}` : ''}{t.slotLabel ? ` (${t.slotLabel})` : ''} as a task
                    </label>
                  ))}
                </fieldset>
              )}
            </Panel>
          )}
          <FormError error={error ? new Error(error) : null} />
          <div className="form-actions sticky-actions">
            <Link className="btn ghost" to={routine ? `/routines/${String(routine.id)}` : '/routines'}>Cancel</Link>
            <Button variant="primary" disabled={!!specError} onClick={save}>{editing ? 'Save' : many && platforms.size > 1 ? `Make ${platforms.size} routines` : 'Make the routine'}</Button>
          </div>
        </div>

        <aside className="stack s4 preview-col">
          <Panel title="Coming up" sub={many ? `For each of ${[...platforms].map((c) => PLATFORM_NAME[c]).join(', ')}.` : 'Exactly as Today and Upcoming will show them.'}>
            {preview.length === 0 ? <p className="muted small">{specError ? 'Fix the schedule to see it here.' : 'Nothing in that time. Check the start and end dates.'}</p> : (
              <ol className="preview-list">
                {preview.map((o) => (
                  <li key={o.task.occurrenceKey!}>
                    <b>{o.task.occurrenceKey?.startsWith('g:') ? `Week of ${shortDay(o.task.occurrenceKey.slice(2))}` : shortDay(o.task.scheduledDate ?? day.today)}</b>
                    <span>{o.task.scheduledTime ? timeLabel(o.task.scheduledTime) : o.task.occurrenceKey?.startsWith('g:') ? `${spec.target ?? 1} ${spec.target === 1 ? 'time' : 'times'}` : 'any time'}{o.task.slotLabel ? ` · ${o.task.slotLabel}` : ''}{o.task.windowEnd && o.task.scheduledTime ? ` · until ${timeLabel(new Date(o.task.windowEnd).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: day.tz }))}` : ''}</span>
                  </li>
                ))}
              </ol>
            )}
            {spec.mode === 'after_completion' && <p className="dim small">After that, each one is counted from when you finish the one before.</p>}
          </Panel>
        </aside>
      </div>
    </>
  );
}

function changedSchedule(r: Routine | undefined, spec: RuleSpec, today: string): boolean {
  if (!r) return false;
  const cur = currentVersion(r, today)?.spec;
  return !cur || JSON.stringify(normalizeSpec(cur)) !== JSON.stringify(normalizeSpec(spec));
}

function modeDefaults(m: Mode, s: RuleSpec): Partial<RuleSpec> {
  const keep = { times: s.mode === 'schedule' ? s.times : [] };
  switch (m) {
    case 'daily': return { mode: 'schedule', freq: 'daily', interval: 1, byWeekday: [], byMonthDay: [], byMonth: [], bySetPos: [], ...keep };
    case 'weekly': return { mode: 'schedule', freq: 'weekly', interval: 1, byWeekday: s.byWeekday.length && s.freq === 'weekly' ? s.byWeekday : [WEEKDAY_CODES[new Date(`${s.startDate}T12:00:00Z`).getUTCDay()]!], byMonthDay: [], byMonth: [], bySetPos: [], ...keep };
    case 'monthly': return { mode: 'schedule', freq: 'monthly', interval: 1, byWeekday: [], byMonthDay: [Number(s.startDate.slice(8, 10))], byMonth: [], bySetPos: [], ...keep };
    case 'yearly': return { mode: 'schedule', freq: 'yearly', interval: 1, byWeekday: [], byMonthDay: [Number(s.startDate.slice(8, 10))], byMonth: [Number(s.startDate.slice(5, 7))], bySetPos: [], ...keep };
    case 'after': return { mode: 'after_completion', freq: null, afterInterval: s.afterInterval ?? 30, afterUnit: s.afterUnit ?? 'day', times: [] };
    case 'goal': return { mode: 'goal', freq: null, goalPeriod: s.goalPeriod ?? 'week', measure: 'count', target: s.target ?? 3, times: [] };
  }
}

function ScheduleControls({ spec, patch }: { spec: RuleSpec; patch: (p: Partial<RuleSpec>) => void }) {
  const mode = modeOf(spec);
  const unit = mode === 'daily' ? 'day' : mode === 'weekly' ? 'week' : mode === 'monthly' ? 'month' : 'year';
  return (
    <div className="stack s3">
      {(mode === 'daily' || mode === 'weekly' || mode === 'monthly' || mode === 'yearly') && (
        <div className="row-flex">
          <label className="inline-label" htmlFor="r-every">Every</label>
          <input id="r-every" className="input num" type="number" min={1} max={99} value={spec.interval} onChange={(e) => patch({ interval: Math.max(1, Math.min(99, Number(e.target.value) || 1)) })} />
          <span>{spec.interval === 1 ? unit : `${unit}s`}</span>
        </div>
      )}
      {mode === 'weekly' && (
        <div className="day-picks" role="group" aria-label="On these days">
          {WEEKDAY_CODES.map((c, i) => (
            <button key={c} aria-pressed={spec.byWeekday.includes(c)} aria-label={DAY_FULL[i]} className={spec.byWeekday.includes(c) ? 'on' : ''}
              onClick={() => patch({ byWeekday: spec.byWeekday.includes(c) ? spec.byWeekday.filter((x) => x !== c) : [...spec.byWeekday, c] })}>{DAY_SHORT[i]}</button>
          ))}
        </div>
      )}
      {mode === 'monthly' && spec.byWeekday.length === 0 && (
        <div className="row-flex">
          <label className="inline-label" htmlFor="r-mday">On day</label>
          <input id="r-mday" className="input num" type="number" min={1} max={31} value={spec.byMonthDay[0] ?? 1} onChange={(e) => patch({ byMonthDay: [Math.max(1, Math.min(31, Number(e.target.value) || 1))] })} />
          {(spec.byMonthDay[0] ?? 1) > 28 && <span className="dim small">(the last day, in shorter months)</span>}
        </div>
      )}
      {mode === 'after' && (
        <div className="row-flex">
          <input aria-label="How many" className="input num" type="number" min={1} max={999} value={spec.afterInterval ?? 30} onChange={(e) => patch({ afterInterval: Math.max(1, Number(e.target.value) || 1) })} />
          <select aria-label="Unit" className="select auto" value={spec.afterUnit ?? 'day'} onChange={(e) => patch({ afterUnit: e.target.value as RuleSpec['afterUnit'] })}>
            {['day', 'week', 'month', 'year'].map((u) => <option key={u} value={u}>{u}s</option>)}
          </select>
          <span>after you finish the last one</span>
        </div>
      )}
      {mode === 'goal' && (
        <div className="row-flex">
          <input aria-label="How many times" className="input num" type="number" min={1} max={99} value={spec.target ?? 3} onChange={(e) => patch({ target: Math.max(1, Number(e.target.value) || 1) })} />
          <span>{spec.measure === 'duration' ? 'minutes' : spec.measure === 'quantity' ? spec.unit ?? '' : 'times'} a</span>
          <select aria-label="Period" className="select auto" value={spec.goalPeriod ?? 'week'} onChange={(e) => patch({ goalPeriod: e.target.value as RuleSpec['goalPeriod'] })}>
            <option value="day">day</option><option value="week">week</option><option value="month">month</option>
          </select>
        </div>
      )}
      {spec.mode === 'schedule' && <TimesEditor times={spec.times} set={(times) => patch({ times })} />}
    </div>
  );
}

function TimesEditor({ times, set }: { times: SlotTime[]; set: (t: SlotTime[]) => void }) {
  const [adding, setAdding] = useState('');
  const sorted = [...times].sort((a, b) => a.at.localeCompare(b.at));
  const update = (i: number, p: Partial<SlotTime>) => set(sorted.map((t, j) => (j === i ? { ...t, ...p } : t)));
  return (
    <div className="times">
      <div className="times-head small muted">{times.length ? 'Times (each is its own occurrence)' : 'Any time that day. Add a time for a set session.'}</div>
      {sorted.map((t, i) => (
        <div key={`${t.at}${i}`} className="time-row">
          <input aria-label="Time" className="input" type="time" value={t.at} onChange={(e) => e.target.value && update(i, { at: e.target.value })} />
          <input aria-label="Label" className="input" placeholder="Label, e.g. Morning" value={t.label ?? ''} maxLength={60} onChange={(e) => update(i, { label: e.target.value || undefined })} />
          <select aria-label="Window" className="select" value={t.after ?? ''} onChange={(e) => update(i, { after: e.target.value ? Number(e.target.value) : undefined })}>
            <option value="">Open until the next one</option>
            {[30, 60, 120, 180, 240, 360].map((m) => <option key={m} value={m}>Open for {m < 60 ? `${m} min` : `${m / 60} h`}</option>)}
          </select>
          <button className="icon-btn sm" aria-label={`Remove ${timeLabel(t.at)}`} onClick={() => set(sorted.filter((_, j) => j !== i))}><X aria-hidden /></button>
        </div>
      ))}
      <form className="row-flex" onSubmit={(e) => { e.preventDefault(); if (adding && !times.some((t) => t.at === adding)) { set([...times, { at: adding }]); setAdding(''); } }}>
        <input aria-label="Add a time" className="input auto" type="time" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <Button type="submit" variant="sm" icon={<Plus aria-hidden />} disabled={!adding}>Add a time</Button>
      </form>
    </div>
  );
}

function MeasureControls({ spec, set }: { spec: RuleSpec; set: (p: Partial<RuleSpec>) => void }) {
  const opts: { m: RuleSpec['measure']; label: string }[] = [{ m: 'check', label: 'Tick it off' }, { m: 'count', label: 'Count times' }, { m: 'duration', label: 'Minutes' }, { m: 'quantity', label: 'An amount' }];
  const goal = spec.mode === 'goal';
  return (
    <Field label="How it’s done">
      <div className="stack s3">
        <div className="seg wrap" role="radiogroup" aria-label="How it’s done">
          {opts.filter((o) => !(goal && o.m === 'check')).map((o) => (
            <button key={o.m} role="radio" aria-checked={spec.measure === o.m} className={spec.measure === o.m ? 'on' : ''}
              onClick={() => set({ measure: o.m, target: o.m === 'check' ? null : spec.target ?? (o.m === 'duration' ? 30 : o.m === 'quantity' ? 8 : 3), unit: o.m === 'quantity' ? spec.unit ?? 'glasses' : null })}>{o.label}</button>
          ))}
        </div>
        {spec.measure !== 'check' && !goal && (
          <div className="row-flex">
            <label className="inline-label" htmlFor="r-target">Target</label>
            <input id="r-target" className="input num" type="number" min={1} value={spec.target ?? 1} onChange={(e) => set({ target: Math.max(1, Number(e.target.value) || 1) })} />
            {spec.measure === 'quantity' ? <input aria-label="Unit" className="input auto" value={spec.unit ?? ''} maxLength={30} placeholder="glasses" onChange={(e) => set({ unit: e.target.value || null })} /> : <span>{spec.measure === 'duration' ? 'minutes' : 'times'}</span>}
            <span className="dim small">A timer counts toward minutes.</span>
          </div>
        )}
        {spec.measure !== 'check' && (
          <div className="row-flex">
            <label className="inline-label" htmlFor="r-stretch">Aim for</label>
            <input id="r-stretch" className="input num" type="number" min={0} value={spec.stretch ?? ''} placeholder="—" onChange={(e) => set({ stretch: e.target.value ? Math.max(1, Number(e.target.value)) : null })} />
            <span className="dim small">optional: a stretch beyond the target</span>
          </div>
        )}
      </div>
    </Field>
  );
}

