// Everything you can do, as one function each. Every action is one op (so one
// Undo reverses it), says what happened in plain words, and offers Undo.
// Edits carry the values you saw (`base`), so a field changed meanwhile on
// another device is never silently overwritten.

import { useMemo } from 'react';
import type { ApplyableOp, Op, SuggestionRef } from '../../../shared/ops';
import type { ProposalSource, SuggestionFeedback } from '../../../shared/intel/kinds';
import type { SuggestedAction, Suggestion } from '../../../shared/intel/detect';
import { refOf } from '../../../shared/intel/kinds';
import { OPEN_ENDED, PROJECT_STATUSES, type Contact, type HealthOverrides, type Note, type NoteKind, type PersonCategory, type NavPrefs, type OverviewPrefs, type Project, type ProjectHealth, type Ref, type ReviewProgress, type Role, type SavedView, type Task, type TaskChanges, type TaskPerson, type Area, type Person, type Routine, type RoutineGroup, type RoutinePause } from '../../../shared/tasks/model';
import type { CustomField, FieldType, FieldOptions, FieldValue } from '../../../shared/fields';
import type { InstanceInput, Template, TemplatePayloadInput } from '../../../shared/templates/model';
import type { Availability, Calendar, CalendarPrefs, CalEvent, EventFieldsInput, LinkFieldsInput, TaskLink, TimeBlock } from '../../../shared/calendar/model';
import { api } from '../api';
import type { RuleSpec } from '../../../shared/recurrence/rule';
import { measurePhrase } from '../../../shared/recurrence/describe';
import { addDays } from '../../../shared/time/civil';
import { type DateKind, dateReminders, dateRule, dateTitle, originDate, prepReminders, prepRule } from '../../../shared/people/dates';
import type { ParsedCapture } from '../../../shared/capture/parse';
import type { BulkItem } from '../../../shared/capture/bulk';
import { fieldsFromCapture } from '../../../shared/capture/fields';
import { ranksBetween } from '../../../shared/rank';
import { useToast } from '../components/ui';
import { type Data, find, previewUndo, sameRef } from './local';
import { useStore } from './react';
import { type ConflictNote, type Store, uuid } from './store';

type NewOp = Op extends infer O ? (O extends { id: string } ? Omit<O, 'id' | 'at'> : never) : never;
type Toast = ReturnType<typeof useToast>;

const quote = (s: string) => `“${s.length > 48 ? `${s.slice(0, 46)}…` : s}”`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function useActions() {
  const store = useStore();
  const toast = useToast();
  return useMemo(() => actions(store, toast), [store, toast]);
}

export type Actions = ReturnType<typeof actions>;

function actions(store: Store, toast: Toast) {
  const data = () => store.view;

  /** Send an op; with a label, say so and offer Undo. */
  function run(op: NewOp, label?: string, opts: { quiet?: boolean } = {}): string {
    const full = { id: uuid(), ...op } as Op;
    const preview = label ? previewUndo(store.view, full) : undefined;
    store.dispatch(full);
    if (label) {
      store.remember({ opId: full.id, label, preview });
      if (!opts.quiet) toast({ kind: 'ok', message: label, action: { label: 'Undo', run: () => undo(full.id) } });
    }
    return full.id;
  }

  /** Undo any past action from a task's history. */
  function undoBatch(batchId: string) {
    store.dispatch({ id: uuid(), type: 'undo', batchId });
    toast({ kind: 'ok', message: 'Undoing that change…' });
  }

  function undo(opId?: string) {
    const label = store.undo(opId);
    if (label) toast({ kind: 'ok', message: `Undone: ${label.charAt(0).toLowerCase()}${label.slice(1)}` });
    else toast({ kind: 'ok', message: 'Nothing to undo.' });
  }

  const base = (t: Task, changes: TaskChanges) => Object.fromEntries(Object.keys(changes).map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));

  function openSubtasks(d: Data, t: Task) {
    return [...d.tasks.values()].filter((s) => sameRef(d, s.parentId, t.id) && !s.deletedAt && !s.completedAt).length;
  }

  // ── tasks ───────────────────────────────────────────────────────────────

  /** `seen`: what you saw when you started editing (text fields), so a change made meanwhile elsewhere comes back as a conflict. */
  function update(t: Task, changes: TaskChanges, label?: string, seen?: Record<string, unknown>) {
    return run({ type: 'task.update', ref: t.id, changes, base: seen ?? base(t, changes) }, label);
  }

  function updateMany(tasks: Task[], changes: TaskChanges, label: string) {
    if (tasks.length === 1) return update(tasks[0]!, changes, label);
    return run({ type: 'task.bulkUpdate', refs: tasks.map((t) => t.id), changes, bases: Object.fromEntries(tasks.map((t) => [String(t.id), base(t, changes)])) }, label);
  }

  function complete(t: Task) {
    const subs = openSubtasks(data(), t);
    return run({ type: 'task.update', ref: t.id, changes: { status: 'done' }, base: { status: t.status }, completeSubtasks: subs > 0 },
      subs ? `Done: ${quote(t.title)} and ${plural(subs, 'subtask')}` : `Done: ${quote(t.title)}`);
  }

  function reopen(t: Task) {
    const status = t.scheduledDate || t.deadlineDate || t.projectId || t.areaId || t.parentId ? 'open' : 'inbox';
    return update(t, { status }, `Back on your list: ${quote(t.title)}`);
  }

  function toggle(t: Task) {
    return t.status === 'done' ? reopen(t) : complete(t);
  }

  function completeMany(tasks: Task[]) {
    const open = tasks.filter((t) => t.status !== 'done');
    if (open.length === 1) complete(open[0]!);
    else if (open.length) updateMany(open, { status: 'done' }, `Done: ${plural(open.length, 'task')}`);
  }

  function schedule(tasks: Task[], date: string | null, time: string | null = null, what = date ? 'Scheduled' : 'Unscheduled') {
    const changes: TaskChanges = { scheduledDate: date, ...(date ? { scheduledTime: time } : {}) };
    // a dated task has left the Inbox
    const fromInbox = date ? tasks.filter((t) => t.status === 'inbox') : [];
    const label = `${what}: ${tasks.length === 1 ? quote(tasks[0]!.title) : plural(tasks.length, 'task')}`;
    if (fromInbox.length === tasks.length) return updateMany(tasks, { ...changes, status: 'open' }, label);
    return updateMany(tasks, changes, label);
  }

  function setStatus(tasks: Task[], status: NonNullable<TaskChanges['status']>, label: string) {
    return updateMany(tasks, { status }, label);
  }

  function move(tasks: Task[], to: { projectId?: Ref | null; sectionId?: Ref | null; areaId?: Ref | null; parentId?: Ref | null }, where: string) {
    const changes: TaskChanges = { ...to };
    const fromInbox = tasks.every((t) => t.status === 'inbox') && (to.projectId || to.areaId || to.parentId);
    return updateMany(tasks, fromInbox ? { ...changes, status: 'open' } : changes, `${tasks.length === 1 ? `Moved ${quote(tasks[0]!.title)}` : `Moved ${plural(tasks.length, 'task')}`} to ${where}`);
  }

  /** Different changes to several tasks, as one step (a Board move of several cards; a Timeline shift with what waits for it). */
  function updateEach(items: { task: Task; changes: TaskChanges }[], label: string) {
    if (items.length === 1) return update(items[0]!.task, items[0]!.changes, label);
    return run({ type: 'task.updateEach', items: items.map(({ task: t, changes }) => ({ ref: t.id, changes, base: base(t, changes) })) }, label);
  }

  function remove(tasks: Task[]) {
    if (!tasks.length) return;
    const d = data();
    const subs = tasks.reduce((n, t) => n + [...d.tasks.values()].filter((s) => sameRef(d, s.parentId, t.id) && !s.deletedAt).length, 0);
    const what = tasks.length === 1 ? quote(tasks[0]!.title) : plural(tasks.length, 'task');
    return run({ type: 'task.delete', refs: tasks.map((t) => t.id) }, `Moved ${what}${subs ? ` and ${plural(subs, 'subtask')}` : ''} to the trash`);
  }

  function restore(refs: Ref[], label = 'Restored from the trash') {
    return run({ type: 'task.restore', refs }, label);
  }

  /** A new task; returns its reference. */
  function create(fields: TaskChanges, label?: string): Ref {
    const key = uuid();
    run({ type: 'task.create', key, fields }, label, { quiet: !label });
    return `k:${key}`;
  }

  function addSubtask(parent: Task, title: string) {
    return create({ title, parentId: parent.id, projectId: parent.projectId, areaId: parent.projectId ? null : parent.areaId, status: 'open' });
  }

  // ── capture ─────────────────────────────────────────────────────────────

  /** References for what a line names, making the projects, areas and people that don't exist yet. */
  function refsFor(p: ParsedCapture, made: Map<string, Ref>): { project: Ref | null; area: Ref | null; people: TaskPerson[] } {
    const make = (kind: 'project' | 'area' | 'person', name: string): Ref => {
      const k = `${kind}:${name.toLowerCase()}`;
      const have = made.get(k);
      if (have) return have;
      const key = uuid();
      if (kind === 'project') run({ type: 'project.create', key, fields: { name } });
      else if (kind === 'area') run({ type: 'area.create', key, fields: { name } });
      else run({ type: 'person.create', key, fields: { name } });
      made.set(k, `k:${key}`);
      return `k:${key}`;
    };
    return {
      project: p.project ? p.project.id ?? make('project', p.project.name) : null,
      area: p.area ? p.area.id ?? make('area', p.area.name) : null,
      people: p.people.map((x) => ({ personId: x.id ?? make('person', x.name), role: x.role })),
    };
  }

  /** Quick add: one parsed line → one task (plus anything new it names). Returns the op id, for Undo. */
  function capture(p: ParsedCapture, defaults: TaskChanges): { ref: Ref; opId: string } {
    const refs = refsFor(p, new Map());
    const key = uuid();
    const opId = run({ type: 'task.create', key, fields: fieldsFromCapture(p, refs, defaults) }, `Added ${quote(p.title)}`, { quiet: true });
    return { ref: `k:${key}`, opId };
  }

  /**
   * Bulk capture: many lines at once, nested as typed. A heading becomes a
   * section when the tasks go to a project (where you are, or one named in
   * "apply to all"), otherwise a task with the lines under it as subtasks.
   * One Undo removes the tasks.
   */
  function captureMany(items: BulkItem[], scopeDefaults: TaskChanges, shared?: ParsedCapture): { count: number; opId: string } {
    const made = new Map<string, Ref>();
    let defaults = scopeDefaults;
    if (defaults.projectId == null && shared?.project) {
      // the shared project exists (or is made) once, before its sections
      defaults = { ...defaults, projectId: refsFor({ ...shared, area: undefined, people: [] }, made).project };
    }
    const keys = items.map(() => uuid());
    const sectionFor = new Map<number, Ref>(); // heading line → its section
    const sectionOf = new Map<number, Ref>(); // task line → the section it's in
    const inProject = defaults.projectId != null;
    const list: { key: string; parentKey: string | null; fields: TaskChanges }[] = [];
    items.forEach((item, i) => {
      if (inProject && item.line.heading) {
        const key = uuid();
        run({ type: 'section.create', projectRef: defaults.projectId!, key, fields: { name: item.parsed.title || item.line.text } });
        sectionFor.set(i, `k:${key}`);
        return;
      }
      const refs = refsFor(item.parsed, made);
      const parentIsSection = item.parent !== null && sectionFor.has(item.parent);
      // a subtask sits in its parent's section, so it shows under its parent
      const section = item.parent !== null ? sectionFor.get(item.parent) ?? sectionOf.get(item.parent) : undefined;
      if (section) sectionOf.set(i, section);
      const p = item.parsed;
      const own = p.scheduled || p.deadline || p.available || p.someday;
      const { scheduledDate, ...rest } = defaults;
      const base = own || scheduledDate === undefined ? rest : { ...rest, scheduledDate };
      const fields = fieldsFromCapture(p, refs, { ...base, ...(section ? { sectionId: section } : {}) });
      list.push({ key: keys[i]!, parentKey: item.parent !== null && !parentIsSection ? keys[item.parent]! : null, fields });
    });
    if (!list.length) return { count: 0, opId: '' };
    const opId = run({ type: 'task.bulkCreate', items: list }, `Added ${plural(list.length, 'task')}`);
    return { count: list.length, opId };
  }

  // ── checklist and dependencies ──────────────────────────────────────────

  const checklist = {
    /** Add one item, or several pasted at once (in order). */
    add(t: Task, texts: string[]) {
      const last = t.checklist[t.checklist.length - 1]?.rank ?? null;
      const ranks = ranksBetween(last, null, texts.length);
      texts.forEach((text, i) => run({ type: 'checklist.add', taskRef: t.id, key: uuid(), text, rank: ranks[i]! }));
    },
    toggle(t: Task, item: Task['checklist'][number]) {
      run({ type: 'checklist.update', taskRef: t.id, ref: item.id, changes: { done: !item.done }, base: { done: item.done } });
    },
    rename(t: Task, item: Task['checklist'][number], text: string) {
      if (text.trim() && text !== item.text) run({ type: 'checklist.update', taskRef: t.id, ref: item.id, changes: { text }, base: { text: item.text } });
    },
    remove(t: Task, item: Task['checklist'][number]) {
      run({ type: 'checklist.delete', taskRef: t.id, ref: item.id }, `Removed ${quote(item.text)} from the checklist`);
    },
    toTask(t: Task, item: Task['checklist'][number]) {
      create({ title: item.text, parentId: t.id, projectId: t.projectId, status: 'open' });
      run({ type: 'checklist.delete', taskRef: t.id, ref: item.id });
    },
  };

  const depend = {
    add(t: Task, on: Task) { run({ type: 'dependency.add', taskRef: t.id, dependsOnRef: on.id }, `${quote(t.title)} now waits for ${quote(on.title)}`); },
    remove(t: Task, on: Ref) { run({ type: 'dependency.remove', taskRef: t.id, dependsOnRef: on }); },
  };

  // ── the library ─────────────────────────────────────────────────────────

  const project = {
    create(fields: { name: string; areaId?: Ref | null; deadlineDate?: string | null; outcome?: string; startDate?: string | null }): Ref {
      const key = uuid();
      run({ type: 'project.create', key, fields }, `Made the project ${quote(fields.name)}`, { quiet: true });
      return `k:${key}`;
    },
    update(p: Project, changes: {
      name?: string; areaId?: Ref | null; status?: (typeof PROJECT_STATUSES)[number]; outcome?: string; deadlineDate?: string | null; startDate?: string | null; rank?: string;
      health?: HealthOverrides | null; fieldIds?: Ref[];
    }, label?: string) {
      const b = Object.fromEntries(Object.keys(changes).map((k) => [k, (p as unknown as Record<string, unknown>)[k]]));
      run({ type: 'project.update', ref: p.id, changes, base: b }, label);
    },
    /** Archive: out of active lists with its tasks, kept whole; restore brings it back as it was. */
    archive(p: Project, archived: boolean) {
      run({ type: 'project.update', ref: p.id, changes: { archived }, base: {} }, archived ? `Archived ${quote(p.name)} (and its tasks)` : `Restored ${quote(p.name)}`);
    },
    remove(p: Project) { run({ type: 'project.delete', ref: p.id }, `Moved the project ${quote(p.name)} and its tasks to the trash`); },
    addSection(p: Project, name: string): Ref {
      const key = uuid();
      run({ type: 'section.create', projectRef: p.id, key, fields: { name } });
      return `k:${key}`;
    },
    renameSection(p: Project, sectionId: Ref, name: string) { run({ type: 'section.update', projectRef: p.id, ref: sectionId, changes: { name } }); },
    removeSection(p: Project, sectionId: Ref, name: string) { run({ type: 'section.delete', projectRef: p.id, ref: sectionId }, `Removed the section ${quote(name)} (its tasks stay in the project)`); },
  };

  const area = {
    create(name: string, color?: string): Ref {
      const key = uuid();
      run({ type: 'area.create', key, fields: { name, ...(color ? { color } : {}) } });
      return `k:${key}`;
    },
    update(a: Area, changes: { name?: string; color?: string; archived?: boolean; standard?: string; reviewEveryDays?: number | null }, label?: string) { run({ type: 'area.update', ref: a.id, changes, base: {} }, label); },
    reviewed(a: Area) { run({ type: 'area.reviewed', ref: a.id }, `Reviewed ${quote(a.name)}`); },
    remove(a: Area) { run({ type: 'area.delete', ref: a.id }, `Removed the area ${quote(a.name)}`); },
  };

  type PersonChanges = { name?: string; relationship?: string; preferredChannel?: Person['preferredChannel']; category?: PersonCategory | null; about?: string; keepInTouchDays?: number | null; contacts?: Contact[] };
  const person = {
    create(name: string, fields: Omit<PersonChanges, 'name'> = {}): Ref {
      const key = uuid();
      run({ type: 'person.create', key, fields: { name, ...fields } });
      return `k:${key}`;
    },
    update(p: Person, changes: PersonChanges, label?: string) {
      const b = Object.fromEntries(Object.keys(changes).map((k) => [k, (p as unknown as Record<string, unknown>)[k]]));
      run({ type: 'person.update', ref: p.id, changes, base: b }, label);
    },
    archive(p: Person, archived: boolean) { run({ type: 'person.update', ref: p.id, changes: { archived }, base: {} }, archived ? `Archived ${quote(p.name)}` : `Brought back ${quote(p.name)}`); },
  };

  // ── notes: a dated log on a person, a task or a project ─────────────────
  const note = {
    add(on: { personId?: Ref | null; taskId?: Ref | null; projectId?: Ref | null }, body: string, kind: NoteKind = 'note', notedAt?: string): Ref {
      const key = uuid();
      run({ type: 'note.create', key, fields: { ...on, body, kind, ...(notedAt ? { notedAt } : {}) } }, 'Note added', { quiet: true });
      return `k:${key}`;
    },
    update(n: Note, changes: { body?: string; kind?: NoteKind; notedAt?: string }) {
      const b = Object.fromEntries(Object.keys(changes).map((k) => [k, (n as unknown as Record<string, unknown>)[k]]));
      run({ type: 'note.update', ref: n.id, changes, base: b }, 'Note changed');
    },
    remove(n: Note) { run({ type: 'note.delete', ref: n.id }, 'Note deleted'); },
  };

  // ── important dates: yearly routines on a person, with an optional prep (shared/people/dates.ts) ──
  const importantDate = {
    create(p: Person, d: { kind: DateKind; label: string; month: number; day: number; year: number | null; remindDaysBefore: number[]; prep: { title: string; daysBefore: number } | null }): Ref | null {
      const origin = originDate(d.month, d.day, d.year);
      if (!origin) return null;
      const key = uuid();
      const title = dateTitle(d.kind, p.name, d.label);
      const ops = [run({ type: 'routine.create', key, ruleKey: uuid(), rule: dateRule(origin), fields: {
        title, preset: 'anniversary', personId: p.id, originDate: origin, necessity: 'must', missedPolicy: 'expire',
        notify: { mode: 'custom', reminders: dateReminders(d.remindDaysBefore), escalate: false } } }, title, { quiet: true })];
      if (d.prep) {
        ops.push(run({ type: 'routine.create', key: uuid(), ruleKey: uuid(), rule: prepRule(origin, d.prep.daysBefore), fields: {
          title: d.prep.title, preset: 'anniversary', personId: p.id, prepFor: `k:${key}`, necessity: 'optional', missedPolicy: 'expire',
          notify: { mode: 'custom', reminders: prepReminders(d.prep.daysBefore), escalate: false } } }, d.prep.title, { quiet: true }));
      }
      toast({ kind: 'ok', message: `Added ${quote(title)}${d.prep ? ` and ${quote(d.prep.title)}` : ''}`, action: { label: 'Undo', run: () => { for (const id of [...ops].reverse()) store.undo(id); } } });
      return `k:${key}`;
    },
  };

  /** Nudge: you followed up (a note on them and on the task) and when to next; nothing is sent, no task is made. */
  function nudge(t: Task, opts: { personId?: Ref | null; note?: string; next: string | null }) {
    const name = opts.personId ? find(data(), data().people, opts.personId)?.name : undefined;
    run({ type: 'task.followedUp', taskRef: t.id, personRef: opts.personId ?? null, noteKey: uuid(), ...(opts.note?.trim() ? { note: opts.note.trim() } : {}), next: opts.next },
      `Followed up${name ? ` with ${name}` : ''}${opts.next ? `; next on ${opts.next}` : ''}`);
  }

  /** A milestone, or an ordinary task again. */
  function setMilestone(t: Task, on: boolean) { update(t, { kind: on ? 'milestone' : 'task' }, on ? `${quote(t.title)} is a milestone` : `${quote(t.title)} is a task again`); }

  const view = {
    create(fields: Pick<SavedView, 'name' | 'query' | 'groupBy' | 'sort'> & Partial<Pick<SavedView, 'layout' | 'projectId' | 'options' | 'pinned'>>): Ref {
      const key = uuid();
      run({ type: 'view.create', key, fields: { pinned: !fields.projectId, ...fields } }, `Saved the view ${quote(fields.name)}`);
      return `k:${key}`;
    },
    update(v: SavedView, changes: Partial<Pick<SavedView, 'name' | 'query' | 'groupBy' | 'sort' | 'pinned' | 'rank' | 'layout' | 'options'>>, label?: string) { run({ type: 'view.update', ref: v.id, changes }, label); },
    remove(v: SavedView) { run({ type: 'view.delete', ref: v.id }, `Removed the view ${quote(v.name)}`); },
  };

  function setNav(nav: NavPrefs) { run({ type: 'nav.set', nav }, 'Navigation updated'); }

  // ── settings that travel with your data ─────────────────────────────────
  function setOverview(value: OverviewPrefs | null, label: string) { run({ type: 'setting.set', setting: { key: 'overview', value } }, label); }
  function setPriorities(date: string, refs: Ref[]) {
    run({ type: 'setting.set', setting: { key: 'priorities', value: refs.length ? { date, refs } : null } }, refs.length ? `Tomorrow’s priorities: ${plural(refs.length, 'task')}` : 'Cleared tomorrow’s priorities');
  }
  function finishReview(today: string) { run({ type: 'setting.set', setting: { key: 'reviewedOn', value: today } }, 'Day reviewed. See you tomorrow.'); }
  function setHealth(value: ProjectHealth | null) { run({ type: 'setting.set', setting: { key: 'projectHealth', value } }, value ? 'Saved when projects need attention' : 'Back to the usual thresholds'); }

  // ── custom fields ───────────────────────────────────────────────────────
  const field = {
    create(name: string, type: FieldType, options: FieldOptions = {}): Ref {
      const key = uuid();
      run({ type: 'field.create', key, fields: { name, type, options } }, `Made the field ${quote(name)}`);
      return `k:${key}`;
    },
    update(f: CustomField, changes: { name?: string; options?: FieldOptions; rank?: string }, label?: string) { run({ type: 'field.update', ref: f.id, changes }, label ?? `Updated ${quote(f.name)}`); },
    remove(f: CustomField) { run({ type: 'field.delete', ref: f.id }, `Removed the field ${quote(f.name)} (its values come back with Undo)`); },
    /** A task's value for one field (null clears it). */
    set(t: Task, f: CustomField, value: FieldValue | null) {
      const id = String(f.id);
      update(t, { fields: { [id]: value } }, value === null ? `Cleared ${f.name}` : undefined, { fields: t.fields });
    },
  };

  // ── templates ───────────────────────────────────────────────────────────
  const template = {
    create(name: string, payload: TemplatePayloadInput, description = ''): Ref {
      const key = uuid();
      run({ type: 'template.create', key, fields: { name, description, payload: payload as Template['payload'] } }, `Saved the template ${quote(name)}`);
      return `k:${key}`;
    },
    update(tpl: Template, changes: { name?: string; description?: string; payload?: TemplatePayloadInput }, label?: string) {
      const b: Record<string, unknown> = {};
      if (changes.name !== undefined) b.name = tpl.name;
      if (changes.description !== undefined) b.description = tpl.description;
      if (changes.payload !== undefined) b.version = tpl.version;
      run({ type: 'template.update', ref: tpl.id, changes: changes as { name?: string; description?: string; payload?: Template['payload'] }, base: b }, label);
    },
    remove(tpl: Template) { run({ type: 'template.delete', ref: tpl.id }, `Deleted the template ${quote(tpl.name)} (projects made from it stay)`); },
    /** A project from it, as previewed: returns the new project's reference. */
    use(tpl: Template, input: InstanceInput, name: string): Ref {
      const key = uuid();
      run({ type: 'template.instantiate', key, templateRef: tpl.id, version: tpl.version, input }, `Made ${quote(name)} from ${quote(tpl.name)}`);
      return `k:${key}`;
    },
  };

  // ── the weekly review ───────────────────────────────────────────────────
  function saveReview(period: string, o: { step?: string; progress?: ReviewProgress; completed?: boolean }, label?: string) {
    run({ type: 'review.save', kind: 'weekly', period, ...o }, label, { quiet: !label });
  }

  // ── attachments ─────────────────────────────────────────────────────────
  const attachment = {
    /** Upload a file (online only; a file isn't queued on the device). The server's answer is merged like any change. */
    async upload(file: File, on: { taskId?: Ref; projectId?: Ref }): Promise<void> {
      const ref = on.taskId ?? on.projectId!;
      const q = new URLSearchParams({ [on.taskId ? 'task' : 'project']: String(ref), name: file.name, key: uuid() });
      const r = await api<{ batchId: string; tasks: Task[]; projects: Project[] }>(`/api/attachments?${q.toString()}`, { raw: file, headers: { 'x-file-type': file.type || 'application/octet-stream' } });
      store.absorb({ tasks: r.tasks, projects: r.projects });
      toast({ kind: 'ok', message: `Attached ${quote(file.name)}`, action: { label: 'Undo', run: () => undoBatch(r.batchId) } });
    },
    remove(a: { id: Ref; name: string }) { run({ type: 'attachment.delete', ref: a.id }, `Removed ${quote(a.name)}`); },
  };

  // ── the calendar ────────────────────────────────────────────────────────
  const pick = <T extends object>(o: T, changes: object) => Object.fromEntries(Object.keys(changes).map((k) => [k, (o as Record<string, unknown>)[k]]));
  const cal = {
    /** An appointment made here (in your local calendar). */
    createAppointment(fields: EventFieldsInput): Ref {
      const key = uuid();
      run({ type: 'event.create', key, fields }, `Added ${quote(fields.title)}`);
      return `k:${key}`;
    },
    updateAppointment(e: CalEvent, changes: Partial<EventFieldsInput>, label?: string) {
      run({ type: 'event.update', ref: e.id, changes, base: pick(e, changes) }, label ?? `Saved ${quote(e.title)}`);
    },
    removeAppointment(e: CalEvent) { run({ type: 'event.delete', ref: e.id }, `Deleted ${quote(e.title)} (the tasks tied to it stay)`); },
    markAppointment(e: CalEvent, appointment: boolean) {
      run({ type: 'event.mark', ref: e.id, appointment }, appointment ? `${quote(e.title)} is one of your appointments now` : `${quote(e.title)} is a calendar event again`);
    },
    /** Tie a task to an appointment; with `apply`, its dates are set from it now. */
    tie(taskRef: Ref, taskTitle: string, e: CalEvent, fields: LinkFieldsInput, apply = true) {
      run({ type: 'link.create', key: uuid(), taskRef, eventRef: e.id, fields, apply }, `Tied ${quote(taskTitle)} to ${quote(e.title)}`);
    },
    /** A new task for an appointment (prep, a follow-up), tied to it: one message, one Undo. */
    addFor(e: CalEvent, title: string, fields: LinkFieldsInput) {
      const key = uuid();
      const made = run({ type: 'task.create', key, fields: { title, status: 'open' } }, `Added ${quote(title)}`, { quiet: true });
      const tied = run({ type: 'link.create', key: uuid(), taskRef: `k:${key}`, eventRef: e.id, fields, apply: true }, `Tied ${quote(title)} to ${quote(e.title)}`, { quiet: true });
      toast({ kind: 'ok', message: `Added ${quote(title)} for ${quote(e.title)}`, action: { label: 'Undo', run: () => { store.undo(tied); store.undo(made); } } });
      return `k:${key}` as Ref;
    },
    retie(l: TaskLink, changes: LinkFieldsInput, apply: boolean, label = 'Saved how it follows the appointment') { run({ type: 'link.update', ref: l.id, changes, apply }, label); },
    untie(l: TaskLink, taskTitle: string) { run({ type: 'link.delete', ref: l.id }, `${quote(taskTitle)} isn’t tied to the appointment any more`); },
    decide(l: TaskLink, action: 'move' | 'leave' | 'cancel' | 'keep' | 'unlink', label: string) { run({ type: 'link.decide', ref: l.id, action }, label); },
    /** Time set aside for a task (it isn't copied: the block points at it). */
    block(taskRef: Ref, taskTitle: string, startAt: string, endAt: string): Ref {
      const key = uuid();
      run({ type: 'block.create', key, taskRef, fields: { startAt, endAt } }, `Blocked time for ${quote(taskTitle)}`);
      return `k:${key}`;
    },
    moveBlock(b: TimeBlock, startAt: string, endAt: string, taskTitle: string) {
      run({ type: 'block.update', ref: b.id, changes: { startAt, endAt }, base: { startAt: b.startAt, endAt: b.endAt } }, `Moved the block for ${quote(taskTitle)}`);
    },
    removeBlock(b: TimeBlock, taskTitle: string) { run({ type: 'block.delete', ref: b.id }, `Removed the block for ${quote(taskTitle)} (the task stays)`); },
    blockDone(b: TimeBlock, done: boolean, record: boolean, taskTitle: string) {
      run({ type: 'block.done', ref: b.id, done, record }, done ? `Block done${record ? ', its time recorded' : ''}: ${quote(taskTitle)}` : `Block not done: ${quote(taskTitle)}`);
    },
    resolveBlock(b: TimeBlock, keep: 'google' | 'mine', taskTitle: string) {
      run({ type: 'block.resolve', ref: b.id, keep }, keep === 'google' ? `Kept Google’s times for ${quote(taskTitle)}` : `Kept your times for ${quote(taskTitle)}; Google will be updated`);
    },
    retryBlock(b: TimeBlock, taskTitle: string) { run({ type: 'block.resolve', ref: b.id, keep: 'mine' }, `Trying again to put ${quote(taskTitle)} in Google Calendar`); },
    updateCalendar(c: Calendar, changes: { shown?: boolean; selected?: boolean; countsAsBusy?: boolean; color?: string | null; name?: string }, label: string) {
      run({ type: 'calendar.update', ref: c.id, changes }, label);
    },
    setAvailability(value: Availability | null) { run({ type: 'setting.set', setting: { key: 'availability', value } }, value ? 'Saved your hours' : 'Back to the usual hours'); },
    setPrefs(value: CalendarPrefs, label: string, quiet = false) { run({ type: 'setting.set', setting: { key: 'calendar', value } }, label, { quiet }); },
  };

  // ── routines ────────────────────────────────────────────────────────────

  type RoutineFieldChanges = Partial<Pick<Routine, 'title' | 'description' | 'groupId' | 'areaId' | 'projectId' | 'preset' | 'status' | 'priority' | 'necessity' | 'channel' | 'missedPolicy' | 'template' | 'estimateMin' | 'rank' | 'notify' | 'creates' | 'templateId' | 'carryCap'>>;
  const routineBase = (r: Routine, changes: object) => Object.fromEntries(Object.keys(changes).map((k) => [k, (r as unknown as Record<string, unknown>)[k]]));
  const occ = (t: Task) => ({ routineRef: t.routineId!, key: t.occurrenceKey! });
  const slot = (t: Task) => (t.slotLabel ? ` (${t.slotLabel.toLowerCase()})` : '');

  const routine = {
    create(fields: RoutineFieldChanges & { title: string }, rule: RuleSpec): Ref {
      const key = uuid();
      run({ type: 'routine.create', key, ruleKey: uuid(), fields, rule }, `Made the routine ${quote(fields.title)}`);
      return `k:${key}`;
    },
    /** Several at once (your messaging platforms): one message, and one Undo takes them all back. */
    createMany(items: (RoutineFieldChanges & { title: string })[], rule: RuleSpec): Ref[] {
      const ops: string[] = [];
      const refs: Ref[] = [];
      for (const fields of items) {
        const key = uuid();
        ops.push(run({ type: 'routine.create', key, ruleKey: uuid(), fields, rule }, `Made the routine ${quote(fields.title)}`, { quiet: true }));
        refs.push(`k:${key}`);
      }
      toast({ kind: 'ok', message: `Made ${plural(items.length, 'routine')}: ${items.map((i) => i.title).join(', ')}`, action: { label: 'Undo', run: () => { for (const id of [...ops].reverse()) store.undo(id); } } });
      return refs;
    },
    update(r: Routine, changes: RoutineFieldChanges, label?: string) {
      run({ type: 'routine.update', ref: r.id, changes, base: routineBase(r, changes) }, label ?? `Saved ${quote(r.title)}`);
    },
    /** A new schedule from a date on; what happened before stays as it was. */
    reschedule(r: Routine, rule: RuleSpec, from: string, keepAsTasks: string[] = []) {
      run({ type: 'routine.reschedule', ref: r.id, ruleKey: uuid(), rule, from, keepAsTasks }, `New schedule for ${quote(r.title)}`);
    },
    exception(r: Routine, rule: RuleSpec, from: string, until: string) {
      run({ type: 'routine.exception', ref: r.id, ruleKey: uuid(), rule, from, until }, `Added an exception to ${quote(r.title)}`);
    },
    removeException(r: Routine, versionRef: Ref) {
      run({ type: 'routine.exceptionRemove', ref: r.id, versionRef }, `Removed the exception from ${quote(r.title)}`);
    },
    end(r: Routine) { routine.update(r, { status: 'ended' }, `Ended ${quote(r.title)}. Its history stays.`); },
    restart(r: Routine) { routine.update(r, { status: 'active' }, `Started ${quote(r.title)} again`); },
    remove(r: Routine) { run({ type: 'routine.delete', ref: r.id }, `Deleted the routine ${quote(r.title)}`); },
    pause(r: Routine, endsOn: string = OPEN_ENDED, startsOn: string, reason = '') {
      run({ type: 'pause.create', key: uuid(), routineRef: r.id, groupRef: null, fields: { startsOn, endsOn, reason } }, `Paused ${quote(r.title)}`);
    },
  };

  const group = {
    create(name: string): Ref {
      const key = uuid();
      run({ type: 'group.create', key, fields: { name } }, `Made the group ${quote(name)}`, { quiet: true });
      return `k:${key}`;
    },
    rename(g: RoutineGroup, name: string) { run({ type: 'group.update', ref: g.id, changes: { name } }); },
    remove(g: RoutineGroup) { run({ type: 'group.delete', ref: g.id }, `Removed the group ${quote(g.name)} (its routines stay)`); },
    pause(g: RoutineGroup, startsOn: string, endsOn: string = OPEN_ENDED) {
      run({ type: 'pause.create', key: uuid(), routineRef: null, groupRef: g.id, fields: { startsOn, endsOn, reason: '' } }, `Paused ${quote(g.name)}`);
    },
  };

  const pause = {
    /** Away Mode: everything pauses for the dates, except routines you keep going (bills, usually). */
    away(startsOn: string, endsOn: string, keep: Ref[], reason = 'Away') {
      run({ type: 'pause.create', key: uuid(), routineRef: null, groupRef: null, fields: { startsOn, endsOn, reason, exceptRoutines: keep } }, 'Away Mode is on');
    },
    /** Resume: the pause ends yesterday, so today picks up (nothing from the paused days is owed). */
    resume(p: RoutinePause, today: string, yesterday: string, what: string) {
      if (p.startsOn >= today) run({ type: 'pause.delete', ref: p.id }, `Resumed ${what}`);
      else run({ type: 'pause.update', ref: p.id, changes: { endsOn: yesterday } }, `Resumed ${what}`);
    },
    update(p: RoutinePause, changes: { startsOn?: string; endsOn?: string; reason?: string; exceptRoutines?: Ref[] }) { run({ type: 'pause.update', ref: p.id, changes }, 'Pause updated'); },
    remove(p: RoutinePause) { run({ type: 'pause.delete', ref: p.id }, 'Pause removed'); },
  };

  const occurrence = {
    done(t: Task) {
      // a recurring project's occurrence is done with its project: with steps still open, you're asked, never closed silently
      const p = t.spawnedProjectId != null ? find(data(), data().projects, t.spawnedProjectId) : undefined;
      if (p && !p.deletedAt) {
        const open = [...data().tasks.values()].filter((x) => sameRef(data(), x.projectId, p.id) && !x.deletedAt && !x.completedAt).length;
        if (!open) { project.update(p, { status: 'done' }, `Finished ${quote(p.name)}`); return; }
        toast({ kind: 'ok', message: `${quote(p.name)} still has ${plural(open, 'open step')}. Finish them, or mark it done anyway.`, action: { label: 'Mark it done', run: () => project.update(p, { status: 'done' }, `Finished ${quote(p.name)}`) } });
        return;
      }
      run({ type: 'occurrence.act', occurrence: occ(t), action: 'done' }, `Done: ${quote(t.title)}${slot(t)}`);
    },
    /** An *ask* routine's question answered: keep it open (on a new day if you choose). */
    keep(t: Task, scheduledDate?: string) {
      run({ type: 'occurrence.act', occurrence: occ(t), action: 'keep', ...(scheduledDate ? { changes: { scheduledDate } } : {}) }, scheduledDate ? `Kept ${quote(t.title)} for ${scheduledDate}` : `Kept ${quote(t.title)} open`);
    },
    reopen(t: Task) { run({ type: 'occurrence.act', occurrence: occ(t), action: 'reopen' }, `Not done: ${quote(t.title)}${slot(t)}`); },
    toggle(t: Task) { if (t.status === 'done') occurrence.reopen(t); else occurrence.done(t); },
    skip(t: Task) { run({ type: 'occurrence.act', occurrence: occ(t), action: 'skip' }, `Skipped ${quote(t.title)}${slot(t)}. It won’t count as missed.`); },
    progress(t: Task, amount: number) {
      const total = Math.max(0, t.progress + amount);
      run({ type: 'occurrence.act', occurrence: occ(t), action: 'progress', amount }, `${quote(t.title)}: ${measurePhrase({ measure: t.measure, target: total, unit: t.unit, stretch: null })}${t.target ? ` of ${t.target}` : ''}`);
    },
    /** Just this one: a different time or day, or a different name. */
    edit(t: Task, changes: { title?: string; scheduledDate?: string; scheduledTime?: string | null; description?: string }) {
      const { scheduledTime, ...rest } = changes;
      run({ type: 'occurrence.act', occurrence: occ(t), action: 'edit', changes: { ...rest, ...(scheduledTime ? { scheduledTime } : {}) } }, `Moved just this one: ${quote(t.title)}`);
    },
  };

  const timer = {
    start(t: Task) {
      if (t.kind === 'occurrence' && t.routineId != null && t.occurrenceKey) run({ type: 'timer.start', taskRef: null, occurrence: occ(t) }, `Timing ${quote(t.title)}`, { quiet: true });
      else run({ type: 'timer.start', taskRef: t.id, occurrence: null }, `Timing ${quote(t.title)}`, { quiet: true });
    },
    stop(label?: string) {
      run({ type: 'timer.stop', taskRef: store.view.timer?.taskId ?? null }, label, { quiet: true });
      if (label) toast({ kind: 'ok', message: label });
    },
    /** Time spent without the timer; negative corrects. */
    add(t: Task, minutes: number) {
      run({ type: 'time.add', taskRef: t.id, minutes }, `${minutes > 0 ? 'Added' : 'Took off'} ${Math.abs(minutes)} min on ${quote(t.title)}`);
    },
  };

  // ── conflicts ───────────────────────────────────────────────────────────

  function resolveConflict(c: ConflictNote, keep: 'mine' | 'theirs') {
    store.dismissConflict(c.id);
    if (keep === 'theirs') return;
    if (c.entity === 'task') {
      const t = find(data(), data().tasks, c.ref);
      if (t) run({ type: 'task.update', ref: t.id, changes: { [c.field]: c.mine } as TaskChanges, base: { [c.field]: c.theirs } }, `Kept your change to ${quote(t.title)}`);
    } else {
      const p = find(data(), data().projects, c.ref);
      if (p) run({ type: 'project.update', ref: p.id, changes: { [c.field]: c.mine }, base: { [c.field]: c.theirs } }, `Kept your change to ${quote(p.name)}`);
    }
  }

  /**
   * Hand tasks to someone: they're responsible, it waits on them (Waiting On),
   * and you follow up on a day. Tasks with the same people change together
   * (one Undo for the usual case).
   */
  function delegate(tasks: Task[], personId: Ref, followUpDate: string | null) {
    const groups = new Map<string, Task[]>();
    for (const t of tasks) {
      const k = t.people.filter((p) => p.role !== 'responsible').map((p) => `${String(p.personId)}:${p.role}`).sort().join(',');
      groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    const name = find(data(), data().people, personId)?.name ?? 'them';
    for (const g of groups.values()) {
      const people = [...g[0]!.people.filter((p) => p.role !== 'responsible'), { personId, role: 'responsible' as Role }];
      const changes: TaskChanges = { people, followUpDate, ...(g.every((t) => t.status === 'inbox') ? { status: 'open' as const } : {}) };
      updateMany(g, changes, `Handed ${g.length === 1 ? quote(g[0]!.title) : plural(g.length, 'task')} to ${name}`);
    }
  }

  /** Followed up: the next follow-up comes round again after the cadence (or is cleared). */
  function followedUp(t: Task, today: string, next?: string | null) {
    const every = t.followUpEveryDays;
    const date = next !== undefined ? next : every ? addDays(today, every) : null;
    update(t, { followUpDate: date }, date ? `Followed up; next on ${date}` : 'Followed up');
  }

  /** The roles a person can have on a task, as you'd say them. */
  function setPersonRole(t: Task, personId: Ref, role: Role | null) {
    const rest = t.people.filter((p) => String(p.personId) !== String(personId));
    update(t, { people: role ? [...rest, { personId, role }] : rest });
  }

  // ── proposals and suggestions (Phase 7): nothing changes until you approve it, and then as one step (one Undo) ──
  const intel = {
    /** Make a proposal you approved: its operations as one change. */
    apply(source: ProposalSource, label: string, ops: ApplyableOp[], suggestion?: SuggestionRef) {
      if (!ops.length) return null;
      return run({ type: 'proposal.apply', source, label: label.slice(0, 200), ops, ...(suggestion ? { suggestion } : {}) }, label);
    },
    accept(s: Suggestion, action: SuggestedAction) {
      return intel.apply('suggestion', action.label, action.ops, refOf(s));
    },
    dismiss(s: Suggestion, feedback?: SuggestionFeedback) {
      return run({ type: 'suggestion.act', suggestion: refOf(s), action: 'dismiss', ...(feedback ? { feedback } : {}) }, `Dismissed: ${s.title}`);
    },
    snooze(s: Suggestion, until: string, label: string) {
      return run({ type: 'suggestion.act', suggestion: refOf(s), action: 'snooze', until }, `Snoozed until ${label}: ${s.title}`);
    },
    rate(s: Suggestion, feedback: SuggestionFeedback) {
      run({ type: 'suggestion.act', suggestion: refOf(s), action: 'feedback', feedback });
      toast({ kind: 'ok', message: 'Thanks: noted.' });
    },
    bringBack(s: Suggestion) {
      return run({ type: 'suggestion.act', suggestion: refOf(s), action: 'reopen' }, `Brought back: ${s.title}`);
    },
  };

  return {
    intel,
    updateEach, field, template, saveReview, attachment, setHealth, cal,
    undo, undoBatch, update, updateMany, complete, completeMany, reopen, toggle, schedule, setStatus, move, remove, restore, create, addSubtask,
    capture, captureMany, checklist, depend, project, area, person, note, importantDate, nudge, setMilestone, view, setNav, resolveConflict, setPersonRole,
    routine, group, pause, occurrence, timer, setOverview, setPriorities, finishReview, delegate, followedUp,
    canUndo: () => store.canUndo(),
  };
}
