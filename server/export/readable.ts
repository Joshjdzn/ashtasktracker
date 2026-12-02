// The export's readable parts (R30): CSV files a spreadsheet opens, with names
// instead of ids, and Markdown files a person reads. Both are built from the
// same rows as data/*.json, which stays the complete record; these leave out
// what's in the trash and bookkeeping columns.
//
// Instants are shown in your time zone ("2026-12-02 14:30"); dates as
// YYYY-MM-DD. The JSON keeps instants in UTC (ISO 8601).

import type { Row } from '../backup/snapshot';
import { toCsvText, type CsvValue } from '../../shared/csv';
import { describe as describeRule } from '../../shared/recurrence/describe';
import { POLICY_LABEL, RuleSpecSchema, type Policy } from '../../shared/recurrence/rule';
import { TERMINAL } from '../../shared/tasks/model';
import { civilOf } from '../../shared/time/zone';

export type Tables = Record<string, Row[]>;
export interface OutFile { path: string; text: string }

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v));
const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));
const live = (r: Row) => r.deleted_at == null;
/** Add to a list kept by key (in place: copying the list each time is slow over years of rows). */
const into = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const list = m.get(k); if (list) list.push(v); else m.set(k, [v]); };
const idOf = (r: Row) => Number(r.id);

const ROLE: Record<string, string> = {
  requester: 'Asked of you by', promised_to: 'You promised', waiting_on: 'Waiting on', responsible: 'Delegated to', for: 'For', involved: 'Involved',
};

/** The rows and lookups the readable files share. */
class View {
  readonly tasks = new Map<number, Row>();
  readonly byId: Record<string, Map<number, Row>> = {};
  readonly peopleOf = new Map<number, { role: string; person: string }[]>();
  readonly tagsOf = new Map<number, string[]>();
  readonly checklistOf = new Map<number, Row[]>();
  readonly minutesOf = new Map<number, number>();
  constructor(readonly t: Tables, readonly zone: string) {
    for (const name of ['tasks', 'projects', 'areas', 'people', 'routines', 'project_sections', 'custom_fields', 'calendars', 'events', 'routine_groups', 'tags', 'templates']) {
      this.byId[name] = new Map((t[name] ?? []).map((r) => [idOf(r), r]));
    }
    for (const r of t.tasks ?? []) this.tasks.set(idOf(r), r);
    for (const tp of t.task_people ?? []) {
      const p = this.byId.people!.get(Number(tp.person_id));
      if (!p) continue;
      const list = this.peopleOf.get(Number(tp.task_id)) ?? [];
      list.push({ role: str(tp.role), person: str(p.name) });
      this.peopleOf.set(Number(tp.task_id), list);
    }
    for (const tt of t.task_tags ?? []) {
      const tag = this.byId.tags!.get(Number(tt.tag_id));
      if (tag) into(this.tagsOf, Number(tt.task_id), str(tag.name));
    }
    for (const c of (t.checklist_items ?? []).filter(live)) into(this.checklistOf, Number(c.task_id), c);
    for (const e of t.time_entries ?? []) {
      if (!e.ended_at) continue;
      const min = Math.round((Date.parse(str(e.ended_at)) - Date.parse(str(e.started_at))) / 60_000);
      this.minutesOf.set(Number(e.task_id), (this.minutesOf.get(Number(e.task_id)) ?? 0) + Math.max(0, min));
    }
  }
  name(table: string, id: unknown, col = 'name'): string {
    if (id == null) return '';
    return str(this.byId[table]?.get(Number(id))?.[col]);
  }
  title(id: unknown): string { return id == null ? '' : str(this.tasks.get(Number(id))?.title); }
  /** An instant in your zone, "YYYY-MM-DD HH:MM". */
  local(iso: unknown): string {
    if (!iso) return '';
    const c = civilOf(new Date(str(iso)), this.zone);
    return `${c.date} ${c.time}`;
  }
  people(taskId: number): string { return (this.peopleOf.get(taskId) ?? []).map((p) => `${ROLE[p.role] ?? p.role} ${p.person}`).join('; '); }
}

const when = (date: unknown, time: unknown) => (date ? (time ? `${str(date)} ${str(time).slice(0, 5)}` : str(date)) : '');
const DONE = new Set(['done']);
/** Finished one way or another (shared/tasks/model.ts). */
const CLOSED: ReadonlySet<string> = TERMINAL;

function schedule(rules: Row[]): string {
  const current = rules.filter((r) => live(r) && r.layer === 'base').sort((a, b) => str(b.effective_from).localeCompare(str(a.effective_from)))[0];
  if (!current) return '';
  const spec = RuleSpecSchema.safeParse(current.spec);
  return spec.success ? describeRule(spec.data) : '';
}

function contacts(v: unknown): string {
  if (!Array.isArray(v)) return str(v);
  return v.map((c: unknown) => (c && typeof c === 'object' ? Object.values(c as Record<string, unknown>).map(str).filter(Boolean).join(': ') : str(c))).join('; ');
}

// ── CSV ─────────────────────────────────────────────────────────────────────

/** The CSV files, one at a time (each goes into the zip and is let go before the next is made). */
export function* csvFiles(t: Tables, zone: string): Generator<OutFile> {
  const v = new View(t, zone);
  const file = (name: string, columns: string[], rows: CsvValue[][]): OutFile => ({ path: `csv/${name}.csv`, text: toCsvText(columns, rows) });
  const tasks = (t.tasks ?? []).filter(live);
  const ordinary = tasks.filter((r) => r.routine_id == null);

  yield file('tasks', ['ID', 'Title', 'Status', 'Kind', 'Priority', 'Must or optional', 'Project', 'Section', 'Area', 'Part of', 'Planned for', 'Deadline', 'Available from',
    'Estimate (min)', 'Recorded (min)', 'People', 'Tags', 'Checklist', 'Created', 'Completed', 'Description'],
  ordinary.map((r) => {
    const items = v.checklistOf.get(idOf(r)) ?? [];
    return [idOf(r), str(r.title), str(r.status), str(r.kind), str(r.priority), str(r.necessity), v.name('projects', r.project_id), v.name('project_sections', r.section_id),
      v.name('areas', r.area_id), v.title(r.parent_id), when(r.scheduled_date, r.scheduled_time), when(r.deadline_date, r.deadline_time), when(r.available_date, r.available_time),
      num(r.estimate_min), v.minutesOf.get(idOf(r)) ?? null, v.people(idOf(r)), (v.tagsOf.get(idOf(r)) ?? []).join('; '),
      items.length ? `${items.filter((c) => c.done_at).length} of ${items.length} done` : '', v.local(r.created_at), v.local(r.completed_at), str(r.description)];
  }));

  const occ = tasks.filter((r) => r.routine_id != null);
  const rulesOf = (id: number) => (t.routine_rules ?? []).filter((r) => Number(r.routine_id) === id);
  yield file('routines', ['ID', 'Title', 'Schedule', 'Status', 'Group', 'Area', 'Project', 'Person', 'Must or optional', 'Estimate (min)', 'If missed', 'Done', 'Not done in its window',
    'Skipped', 'Last done', 'Created', 'Description'],
  (t.routines ?? []).filter(live).map((r) => {
    const mine = occ.filter((o) => Number(o.routine_id) === idOf(r));
    return [idOf(r), str(r.title), schedule(rulesOf(idOf(r))), str(r.status), v.name('routine_groups', r.group_id), v.name('areas', r.area_id), v.name('projects', r.project_id),
      v.name('people', r.person_id), str(r.necessity), num(r.estimate_min), POLICY_LABEL[str(r.missed_policy) as Policy] ?? str(r.missed_policy),
      mine.filter((o) => o.status === 'done').length, mine.filter((o) => o.status === 'missed').length, mine.filter((o) => o.status === 'skipped').length,
      v.local(r.last_completed_at), v.local(r.created_at), str(r.description)];
  }));

  yield file('routine-occurrences', ['ID', 'Routine', 'Window opens', 'Window closes', 'Planned for', 'Status', 'Completed', 'Amount', 'Unit'],
    occ.map((r) => [idOf(r), v.name('routines', r.routine_id, 'title'), v.local(r.window_start), v.local(r.window_end), when(r.scheduled_date, r.scheduled_time), str(r.status),
      v.local(r.completed_at), num(r.progress_amount), str(r.unit)]));

  yield file('projects', ['ID', 'Name', 'Status', 'Area', 'Outcome', 'Start', 'Target', 'Deadline', 'Open tasks', 'Done tasks', 'Completed', 'Archived', 'Created', 'Description'],
    (t.projects ?? []).filter(live).map((p) => {
      const mine = ordinary.filter((r) => Number(r.project_id) === idOf(p));
      return [idOf(p), str(p.name), str(p.status), v.name('areas', p.area_id), str(p.outcome), str(p.start_date), str(p.target_date), str(p.deadline_date),
        mine.filter((r) => !CLOSED.has(str(r.status))).length, mine.filter((r) => DONE.has(str(r.status))).length, v.local(p.completed_at), v.local(p.archived_at), v.local(p.created_at), str(p.description)];
    }));

  yield file('areas', ['ID', 'Name', 'Standard', 'Review every (days)', 'Last reviewed', 'Archived', 'Description'],
    (t.areas ?? []).filter(live).map((a) => [idOf(a), str(a.name), str(a.standard), num(a.review_every_days), v.local(a.last_reviewed_at), v.local(a.archived_at), str(a.description)]));

  yield file('people', ['ID', 'Name', 'Nickname', 'Relationship', 'Category', 'Birthday', 'Contacts', 'Prefers', 'Keep in touch (days)', 'Last contact', 'Archived', 'Notes'],
    (t.people ?? []).filter(live).map((p) => [idOf(p), str(p.name), str(p.nickname), str(p.relationship), str(p.category), str(p.birthday), contacts(p.contacts), str(p.preferred_channel),
      num(p.keep_in_touch_days), v.local(p.last_contact_at), v.local(p.archived_at), str(p.notes)]));

  yield file('commitments', ['Task ID', 'Task', 'Direction', 'Person', 'Status', 'Due', 'Completed'],
    (t.task_people ?? []).filter((tp) => v.tasks.get(Number(tp.task_id)) && live(v.tasks.get(Number(tp.task_id))!)).map((tp) => {
      const r = v.tasks.get(Number(tp.task_id))!;
      return [idOf(r), str(r.title), ROLE[str(tp.role)] ?? str(tp.role), v.name('people', tp.person_id), str(r.status), when(r.deadline_date, r.deadline_time), v.local(r.completed_at)];
    }));

  yield file('notes', ['ID', 'When', 'Kind', 'Person', 'Task', 'Project', 'Note'],
    (t.notes ?? []).filter(live).map((n) => [idOf(n), v.local(n.noted_at ?? n.created_at), str(n.kind), v.name('people', n.person_id), v.title(n.task_id), v.name('projects', n.project_id), str(n.body)]));

  yield file('time-entries', ['ID', 'Task', 'Started', 'Ended', 'Minutes', 'Source', 'Note'],
    (t.time_entries ?? []).map((e) => [idOf(e), v.title(e.task_id), v.local(e.started_at), v.local(e.ended_at),
      e.ended_at ? Math.max(0, Math.round((Date.parse(str(e.ended_at)) - Date.parse(str(e.started_at))) / 60_000)) : null, str(e.source), str(e.note)]));

  yield file('calendar-events', ['ID', 'Calendar', 'Title', 'Starts', 'Ends', 'All day', 'Location', 'Status', 'Appointment', 'Description'],
    (t.events ?? []).filter(live).map((e) => [idOf(e), v.name('calendars', e.calendar_id), str(e.title), e.all_day ? str(e.start_date) : v.local(e.start_at),
      e.all_day ? str(e.end_date) : v.local(e.end_at), !!e.all_day, str(e.location), str(e.status), !!e.is_appointment, str(e.description)]));

  yield file('time-blocks', ['ID', 'Task', 'Starts', 'Ends', 'Done'],
    (t.time_blocks ?? []).filter(live).map((b) => [idOf(b), v.title(b.task_id), v.local(b.start_at), v.local(b.end_at), v.local(b.done_at)]));

  yield file('calendar-links', ['Task', 'Appointment', 'Relation', 'Timing', 'Moves with it', 'If it moves', 'If cancelled'],
    (t.task_event_links ?? []).filter(live).map((l) => [v.title(l.task_id), v.name('events', l.event_id, 'title'), str(l.relation),
      [str(l.anchor), str(l.offset_kind), l.offset_min != null ? `${str(l.offset_min)} min` : '', l.offset_days != null ? `${str(l.offset_days)} days` : '', str(l.offset_time)].filter(Boolean).join(' '),
      !!l.moves, str(l.on_move), str(l.on_cancel)]));

  yield file('dependencies', ['Task', 'Waits for', 'Lag (min)'],
    (t.task_dependencies ?? []).map((d) => [v.title(d.task_id), v.title(d.depends_on_id), num(d.lag_min)]));

  yield file('checklists', ['Task ID', 'Task', 'Item', 'Done'],
    (t.checklist_items ?? []).filter(live).map((c) => [Number(c.task_id), v.title(c.task_id), str(c.text), v.local(c.done_at)]));

  yield file('custom-fields', ['ID', 'Name', 'Type', 'Options'],
    (t.custom_fields ?? []).filter(live).map((f) => [idOf(f), str(f.name), str(f.type), Array.isArray(f.options) ? f.options.map(str).join('; ') : str(f.options)]));

  yield file('custom-field-values', ['Task ID', 'Task', 'Field', 'Value'],
    (t.task_field_values ?? []).map((fv) => [Number(fv.task_id), v.title(fv.task_id), v.name('custom_fields', fv.field_id), str(fv.value)]));

  yield file('templates', ['ID', 'Name', 'Kind', 'Version', 'Last used', 'Description'],
    (t.templates ?? []).filter(live).map((tp) => [idOf(tp), str(tp.name), str(tp.kind), num(tp.version), v.local(tp.last_used_at), str(tp.description)]));

  yield file('history', ['When', 'By', 'What', 'ID', 'Action', 'Undone', 'Before', 'After'],
    (t.activity_log ?? []).map((a) => [v.local(a.at), str(a.actor), str(a.entity), str(a.entity_id), str(a.action), v.local(a.undone_at), str(a.before), str(a.after)]));

}

// ── Markdown ────────────────────────────────────────────────────────────────

const md = (s: string) => s.replace(/([\\`*_[\]<>#|])/g, '\\$1');
const lines = (s: string) => s.split(/\r?\n/).map((l) => `  ${l}`).join('\n');

/** The readable Markdown files, one at a time. */
export function* markdownFiles(t: Tables, zone: string): Generator<OutFile> {
  const v = new View(t, zone);
  const tasks = (t.tasks ?? []).filter((r) => live(r) && r.routine_id == null);
  const open = tasks.filter((r) => !CLOSED.has(str(r.status)));

  const taskLine = (r: Row, done = false) => {
    const bits = [
      r.scheduled_date ? `planned ${when(r.scheduled_date, r.scheduled_time)}` : '',
      r.deadline_date ? `due ${when(r.deadline_date, r.deadline_time)}` : '',
      r.estimate_min ? `~${str(r.estimate_min)} min` : '',
      v.people(idOf(r)),
    ].filter(Boolean);
    const items = (v.checklistOf.get(idOf(r)) ?? []).map((c) => `\n  - [${c.done_at ? 'x' : ' '}] ${md(str(c.text))}`).join('');
    const desc = r.description ? `\n\n${lines(str(r.description))}\n` : '';
    return `- [${done ? 'x' : ' '}] ${md(str(r.title))}${bits.length ? ` — ${md(bits.join(' · '))}` : ''}${items}${desc}`;
  };

  // open tasks, by project (then area, then the rest)
  {
    const groups = new Map<string, Row[]>();
    for (const r of open) {
      const key = r.project_id != null ? `Project: ${v.name('projects', r.project_id)}` : r.area_id != null ? `Area: ${v.name('areas', r.area_id)}` : 'Not in a project';
      into(groups, key, r);
    }
    const body = [...groups.entries()].sort(([a], [b]) => (a === 'Not in a project' ? 1 : b === 'Not in a project' ? -1 : a.localeCompare(b)))
      .map(([k, rs]) => `## ${md(k)}\n\n${rs.map((r) => taskLine(r)).join('\n')}`).join('\n\n');
    yield { path: 'readable/open-tasks.md', text: `# Open tasks\n\n${open.length} open, as of the export.\n\n${body}\n` };
  }

  // finished tasks, a file a year, by month
  {
    const byYear = new Map<string, Row[]>();
    for (const r of tasks.filter((x) => x.status === 'done' && x.completed_at)) {
      const d = v.local(r.completed_at).slice(0, 10);
      into(byYear, d.slice(0, 4), r);
    }
    for (const [year, rs] of byYear) {
      const months = new Map<string, Row[]>();
      for (const r of rs.sort((a, b) => str(a.completed_at).localeCompare(str(b.completed_at)))) {
        const m = v.local(r.completed_at).slice(0, 7);
        into(months, m, r);
      }
      const body = [...months.entries()].map(([m, list]) => `## ${m}\n\n${list.map((r) => {
        const where = r.project_id != null ? ` (${v.name('projects', r.project_id)})` : '';
        return `- [x] ${v.local(r.completed_at).slice(0, 10)} ${md(str(r.title))}${md(where)}`;
      }).join('\n')}`).join('\n\n');
      yield { path: `readable/finished/${year}.md`, text: `# Finished in ${year}\n\n${rs.length} tasks.\n\n${body}\n` };
    }
  }

  // projects and areas
  {
    const parts = (t.projects ?? []).filter(live).map((p) => {
      const mine = tasks.filter((r) => Number(r.project_id) === idOf(p));
      const head = [`**Status:** ${str(p.status)}`, p.area_id != null ? `**Area:** ${md(v.name('areas', p.area_id))}` : '', p.outcome ? `**Outcome:** ${md(str(p.outcome))}` : '',
        p.deadline_date ? `**Deadline:** ${str(p.deadline_date)}` : '', p.target_date ? `**Target:** ${str(p.target_date)}` : '',
        `**Tasks:** ${mine.filter((r) => !CLOSED.has(str(r.status))).length} open, ${mine.filter((r) => r.status === 'done').length} done`].filter(Boolean).join('  \n');
      const openList = mine.filter((r) => !CLOSED.has(str(r.status))).map((r) => taskLine(r)).join('\n');
      return `## ${md(str(p.name))}\n\n${head}${p.description ? `\n\n${md(str(p.description))}` : ''}${openList ? `\n\n${openList}` : ''}`;
    });
    const areas = (t.areas ?? []).filter(live).map((a) => `- **${md(str(a.name))}**${a.standard ? ` — ${md(str(a.standard))}` : ''}${a.archived_at ? ' (archived)' : ''}`);
    yield { path: 'readable/projects.md', text: `# Projects\n\n${parts.join('\n\n')}\n\n# Areas\n\n${areas.join('\n')}\n` };
  }

  // people: details, what's open between you, and the notes
  {
    const parts = (t.people ?? []).filter(live).map((p) => {
      const pid = idOf(p);
      const head = [p.nickname ? `**Also:** ${md(str(p.nickname))}` : '', p.relationship ? `**Relationship:** ${md(str(p.relationship))}` : '', p.birthday ? `**Birthday:** ${str(p.birthday)}` : '',
        contacts(p.contacts) ? `**Contacts:** ${md(contacts(p.contacts))}` : '', p.last_contact_at ? `**Last contact:** ${v.local(p.last_contact_at)}` : ''].filter(Boolean).join('  \n');
      const links = (t.task_people ?? []).filter((tp) => Number(tp.person_id) === pid).map((tp) => ({ tp, r: v.tasks.get(Number(tp.task_id)) }))
        .filter((x): x is { tp: Row; r: Row } => !!x.r && live(x.r) && !CLOSED.has(str(x.r.status)));
      const between = links.map(({ tp, r }) => `- ${md(ROLE[str(tp.role)] ?? str(tp.role))}: ${md(str(r.title))}${r.deadline_date ? ` — due ${when(r.deadline_date, r.deadline_time)}` : ''}`).join('\n');
      const notes = (t.notes ?? []).filter((n) => live(n) && Number(n.person_id) === pid).sort((a, b) => str(a.noted_at).localeCompare(str(b.noted_at)))
        .map((n) => `- ${v.local(n.noted_at ?? n.created_at)} (${str(n.kind)}): ${md(str(n.body)).replace(/\n/g, '\n  ')}`).join('\n');
      return `## ${md(str(p.name))}${p.archived_at ? ' (archived)' : ''}\n\n${head}${p.notes ? `\n\n${md(str(p.notes))}` : ''}${between ? `\n\n### Open between you\n\n${between}` : ''}${notes ? `\n\n### Notes\n\n${notes}` : ''}`;
    });
    yield { path: 'readable/people.md', text: `# People\n\n${parts.join('\n\n')}\n` };
  }

  // routines
  {
    const occ = (t.tasks ?? []).filter((r) => live(r) && r.routine_id != null);
    const parts = (t.routines ?? []).filter(live).map((r) => {
      const mine = occ.filter((o) => Number(o.routine_id) === idOf(r));
      const rules = (t.routine_rules ?? []).filter((x) => Number(x.routine_id) === idOf(r));
      return `## ${md(str(r.title))}${r.status === 'ended' ? ' (ended)' : ''}\n\n**Schedule:** ${md(schedule(rules) || 'not set')}  \n`
        + `**So far:** ${mine.filter((o) => o.status === 'done').length} done, ${mine.filter((o) => o.status === 'missed').length} not done in their window, ${mine.filter((o) => o.status === 'skipped').length} skipped`
        + `${r.last_completed_at ? `  \n**Last done:** ${v.local(r.last_completed_at)}` : ''}${r.description ? `\n\n${md(str(r.description))}` : ''}`;
    });
    yield { path: 'readable/routines.md', text: `# Routines\n\n${parts.join('\n\n')}\n` };
  }

  // every note, oldest first
  {
    const rows = (t.notes ?? []).filter(live).sort((a, b) => str(a.noted_at ?? a.created_at).localeCompare(str(b.noted_at ?? b.created_at)));
    const body = rows.map((n) => {
      const about = [v.name('people', n.person_id), v.title(n.task_id), v.name('projects', n.project_id)].filter(Boolean).join(', ');
      return `## ${v.local(n.noted_at ?? n.created_at)}${about ? ` — ${md(about)}` : ''}\n\n${md(str(n.body))}`;
    }).join('\n\n');
    yield { path: 'readable/notes.md', text: `# Notes\n\n${body}\n` };
  }
}
