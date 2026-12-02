// Years of realistic personal history, for measuring performance (Phase 8 #6,
// docs/performance.md). Not for production: it writes a made-up account's life.
//
//   DATABASE_URL=postgres://…/ashtasks_perf_10y npm run seed:history -- --years 10
//   DATA_DIR=data/perf-1y npm run seed:history -- --years 1          (embedded PGlite)
//
// A year holds about: 2,500 tasks (most finished, some with people, checklists,
// tags, a cost, subtasks and dependencies), 4,300 routine occurrences from 18
// routines (daily, twice daily, weekdays, weekly, monthly), 25 projects, 1,000
// notes, 1,500 time entries, 1,450 calendar events, 600 time blocks, 100 links
// between tasks and appointments, 40 attachments, 52 weekly reviews and the
// history of all of it. Deterministic: the same seed makes the same data.

import { createHash, randomUUID } from 'node:crypto';
import { loadConfig } from '../server/config';
import { openDb, type Db } from '../server/db/db';
import { migrate } from '../server/db/migrate';
import { ensureOwner } from '../server/owner';
import { runOps } from '../server/ops/run';
import { materializeUser } from '../server/routines/engine';
import { spec } from '../shared/recurrence/rule';
import { addDays, weekdayOf } from '../shared/time/civil';
import { civilOf, resolve } from '../shared/time/zone';

const args = process.argv.slice(2);
const YEARS = Number(args[args.indexOf('--years') + 1] ?? 1) || 1;
const ZONE = 'America/New_York';

// a small, seeded random number generator (mulberry32)
let state = 0x5eed1234 + YEARS;
const rand = () => { state = (state + 0x6d2b79f5) | 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
const chance = (p: number) => rand() < p;
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

const VERBS = ['Call', 'Email', 'Book', 'Pay', 'Buy', 'Fix', 'Clean', 'Plan', 'Write', 'Read', 'Review', 'Order', 'Return', 'Renew', 'Sort', 'Send', 'Check', 'Draft', 'Update', 'Cancel', 'Schedule', 'Research', 'Measure', 'Paint', 'Organise', 'Pick up', 'Drop off', 'Ask about', 'Reply to', 'Prepare'];
const THINGS = ['the dentist', 'the car insurance', 'the electricity bill', 'groceries', 'the garden fence', 'the garage', 'the tax return', 'the gym membership', 'the plumber', 'the school forms', 'the birthday present', 'the passport', 'the bike', 'the bookshelf', 'the quarterly report', 'the budget', 'the newsletter', 'the doctor', 'the vet', 'the landlord', 'the boiler service', 'the lease', 'the holiday flights', 'the hotel', 'the kitchen tap', 'the photo album', 'the wardrobe', 'the recycling', 'the library books', 'the phone contract'];
const FIRST = ['Priya', 'Sam', 'Dana', 'Alex', 'Jordan', 'Maria', 'Ken', 'Lena', 'Omar', 'Grace', 'Theo', 'Nina', 'Rafael', 'Ivy', 'Marcus', 'Zoe', 'Hugo', 'Aisha', 'Ben', 'Clara'];
const LAST = ['Navarro', 'Moss', 'Chen', 'Okafor', 'Silva', 'Novak', 'Ahmed', 'Brooks', 'Larsen', 'Ito', 'Kowalski', 'Haddad', 'Reyes', 'Murphy', 'Singh'];
const AREAS = ['Home', 'Health', 'Work', 'Money', 'Family', 'Friends', 'Learning', 'Garden'];
const PROJECTS = ['Move house', 'Kitchen refresh', 'Tax year', 'Summer trip', 'Garden beds', 'Website', 'Wedding', 'New job', 'Car sale', 'Loft clear-out', 'Half marathon', 'Book club', 'Spanish', 'Savings plan', 'Birthday party'];
const ROLES = ['promised_to', 'requester', 'waiting_on', 'responsible', 'involved'] as const;

async function rows(db: Db, table: string, cols: string[], values: unknown[][], returning = false): Promise<number[]> {
  const ids: number[] = [];
  const per = Math.max(1, Math.floor(30_000 / cols.length));
  for (let i = 0; i < values.length; i += per) {
    const chunk = values.slice(i, i + per);
    const params: unknown[] = [];
    const tuples = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(', ')})`);
    const out = await db.query<{ id: number }>(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${tuples.join(', ')}${returning ? ' RETURNING id' : ''}`, params);
    for (const r of out) ids.push(Number(r.id));
  }
  return ids;
}

const at = (date: string, time: string) => resolve(date, time, ZONE).toISOString();

async function main() {
  const config = loadConfig({ ...process.env, NODE_ENV: 'development' });
  const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir, ssl: config.pgSsl });
  const started = Date.now();
  await migrate(db);
  await ensureOwner(db, config);
  const me = (await db.one<{ id: number }>(`SELECT id FROM users ORDER BY id LIMIT 1`))!.id;
  if (Number((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE user_id = $1`, [me]))!.n) > 0) {
    console.log('This database already has tasks: seed an empty one.');
    process.exit(1);
  }
  await db.query(`UPDATE users SET current_tz = $2, home_tz = $2, display_name = 'Perf Owner' WHERE id = $1`, [me, ZONE]);
  const now = new Date();
  const today = civilOf(now, ZONE).date;
  const start = addDays(today, -365 * YEARS);
  const days: string[] = [];
  for (let d = start; d < today; d = addDays(d, 1)) days.push(d);
  const log: unknown[][] = [];
  const history = (entity: string, id: number, action: string, when: string, after: Record<string, unknown> | null = null) =>
    log.push([me, when, 'me', randomUUID(), entity, id, action, after ? JSON.stringify(after) : null]);

  // areas, people, tags, fields
  const areaIds = await rows(db, 'areas', ['user_id', 'name', 'review_every_days', 'created_at'], AREAS.map((n) => [me, n, 30, at(start, '09:00')]), true);
  const people = Array.from({ length: 30 + 6 * YEARS }, (_, i) => [me, `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}${i >= FIRST.length * LAST.length ? ` ${i}` : ''}`,
    pick(['family', 'friend', 'work', 'contractor', 'service', 'other']), JSON.stringify([{ kind: 'email', value: `person${i}@example.com`, label: '' }]), at(days[Math.floor(rand() * days.length)]!, '10:00')]);
  const personIds = await rows(db, 'people', ['user_id', 'name', 'category', 'contacts', 'created_at'], people, true);
  const tagIds = await rows(db, 'tags', ['user_id', 'name'], ['errands', 'phone', 'computer', 'outside', 'quick', 'waiting', 'urgent-ish', 'weekend', 'money', 'kids'].map((n) => [me, n]), true);
  const costField = (await db.one<{ id: number }>(`INSERT INTO custom_fields (user_id, name, type, options) VALUES ($1, 'Cost', 'currency', '{"currency":"USD"}') RETURNING id`, [me]))!.id;

  // projects (25 a year), with two sections each
  const projects: { id: number; from: string; to: string; area: number }[] = [];
  for (let y = 0; y < YEARS; y++) {
    for (let i = 0; i < 25; i++) {
      const from = days[Math.min(days.length - 1, y * 365 + int(0, 330))]!;
      const to = addDays(from, int(14, 120));
      const done = to < addDays(today, -60);
      const area = pick(areaIds);
      const [id] = await rows(db, 'projects', ['user_id', 'name', 'area_id', 'status', 'start_date', 'deadline_date', 'completed_at', 'created_at'],
        [[me, `${pick(PROJECTS)} ${2026 - YEARS + y}${i ? ` (${i})` : ''}`, area, done ? 'done' : pick(['active', 'active', 'planning', 'on_hold']), from, chance(0.6) ? to : null,
          done ? at(to, '17:00') : null, at(from, '09:00')]], true);
      projects.push({ id: id!, from, to, area });
    }
  }
  await rows(db, 'project_sections', ['project_id', 'name', 'rank'], projects.flatMap((p) => [[p.id, 'To do', 'a'], [p.id, 'Later', 'b']]));

  // ordinary tasks: 2,500 a year
  const taskRows: unknown[][] = [];
  const meta: { created: string; done: string | null; project: number | null }[] = [];
  for (let i = 0; i < 2500 * YEARS; i++) {
    const day = days[Math.floor((i / (2500 * YEARS)) * days.length)]!;
    const created = at(day, `${String(int(7, 21)).padStart(2, '0')}:${String(int(0, 59)).padStart(2, '0')}`);
    const age = days.length - days.indexOf(day);
    const status = age > 21 ? (chance(0.88) ? 'done' : chance(0.4) ? 'canceled' : chance(0.5) ? 'someday' : 'open') : pick(['open', 'open', 'open', 'inbox', 'in_progress', 'waiting', 'done', 'done']);
    const doneDay = addDays(day, int(0, 10));
    const done = ['done', 'canceled'].includes(status) ? at(doneDay < today ? doneDay : day, '18:30') : null;
    const live = projects.filter((p) => p.from <= day && day <= p.to);
    const project = live.length && chance(0.35) ? pick(live) : null;
    const scheduled = chance(0.6) ? addDays(day, int(0, 7)) : null;
    const deadline = chance(0.25) ? addDays(day, int(1, 21)) : null;
    taskRows.push([me, `${pick(VERBS)} ${pick(THINGS)}`, chance(0.1) ? 'Notes about this, with a few details to remember.' : '', status,
      pick(['normal', 'normal', 'normal', 'high', 'low', 'urgent']), chance(0.2) ? pick(['must', 'optional']) : null, project?.id ?? null,
      !project && chance(0.3) ? pick(areaIds) : project?.area ?? null, scheduled, deadline, deadline ? new Date(resolve(deadline, '23:59', ZONE).getTime() + 59_000).toISOString() : null,
      deadline, chance(0.5) ? pick([5, 15, 30, 45, 60, 90, 120]) : null, done, chance(0.15) ? int(1, 4) : 0, 'm', pick(['manual', 'manual', 'quick_add', 'share']), created, done ?? created]);
    meta.push({ created, done, project: project?.id ?? null });
  }
  const taskIds = await rows(db, 'tasks', ['user_id', 'title', 'description', 'status', 'priority', 'necessity', 'project_id', 'area_id', 'scheduled_date', 'deadline_date',
    'deadline_at', 'first_due_date', 'estimate_min', 'completed_at', 'times_postponed', 'rank', 'source', 'created_at', 'updated_at'], taskRows, true);
  taskIds.forEach((id, i) => {
    history('task', id, 'created', meta[i]!.created, { title: taskRows[i]![1] });
    if (chance(0.3)) history('task', id, 'updated', meta[i]!.done ?? meta[i]!.created, { priority: 'high' });
    if (meta[i]!.done) history('task', id, 'completed', meta[i]!.done!);
  });
  // subtasks and dependencies on the task before, in the same project
  for (let i = 1; i < taskIds.length; i++) {
    if (meta[i]!.project && meta[i]!.project === meta[i - 1]!.project && chance(0.25)) {
      if (chance(0.5)) await db.query(`UPDATE tasks SET parent_id = $2 WHERE id = $1`, [taskIds[i], taskIds[i - 1]]);
      else await db.query(`INSERT INTO task_dependencies (task_id, depends_on_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [taskIds[i], taskIds[i - 1]]);
    }
  }
  const tp: unknown[][] = [], cl: unknown[][] = [], tt: unknown[][] = [], fv: unknown[][] = [];
  taskIds.forEach((id, i) => {
    if (chance(0.12)) tp.push([id, pick(personIds), pick(ROLES)]);
    if (chance(0.15)) for (let k = 0; k < int(2, 4); k++) cl.push([id, `Step ${k + 1}`, `a${k}`, meta[i]!.done]);
    if (chance(0.2)) tt.push([id, pick(tagIds)]);
    if (chance(0.08)) fv.push([id, costField, JSON.stringify(int(10, 900))]);
  });
  await rows(db, 'task_people', ['task_id', 'person_id', 'role'], [...new Map(tp.map((r) => [`${String(r[0])}-${String(r[1])}-${String(r[2])}`, r])).values()]);
  await rows(db, 'checklist_items', ['task_id', 'text', 'rank', 'done_at'], cl);
  await rows(db, 'task_tags', ['task_id', 'tag_id'], tt);
  await rows(db, 'task_field_values', ['task_id', 'field_id', 'value'], fv);
  // waiting since, as resolveInstants keeps it: delegated, owed to you or marked waiting, and not finished
  await db.query(`UPDATE tasks t SET waiting_since = t.created_at WHERE t.user_id = $1 AND t.completed_at IS NULL
                    AND (t.status = 'waiting' OR EXISTS (SELECT 1 FROM task_people p WHERE p.task_id = t.id AND p.role IN ('responsible','waiting_on')))`, [me]);

  // routines through the ordinary operations, then their history: 4,300 occurrences a year
  const ROUTINES: { title: string; freq: 'daily' | 'weekly' | 'monthly'; times?: string[]; byDay?: number[]; monthDay?: number }[] = [
    { title: 'Water the plants', freq: 'daily' }, { title: 'Floss', freq: 'daily' }, { title: 'Meditate', freq: 'daily' }, { title: 'Read 20 pages', freq: 'daily' },
    { title: 'Stretch', freq: 'daily' }, { title: 'Medication', freq: 'daily', times: ['08:00', '20:00'] }, { title: 'Walk the dog', freq: 'daily', times: ['07:30', '18:00'] },
    { title: 'Check email', freq: 'weekly', byDay: [1, 2, 3, 4, 5] }, { title: 'Plan the day', freq: 'weekly', byDay: [1, 2, 3, 4, 5] }, { title: 'Inbox zero', freq: 'weekly', byDay: [1, 2, 3, 4, 5] },
    { title: 'Laundry', freq: 'weekly', byDay: [6] }, { title: 'Groceries', freq: 'weekly', byDay: [0] }, { title: 'Clean the bathroom', freq: 'weekly', byDay: [6] },
    { title: 'Call parents', freq: 'weekly', byDay: [0] }, { title: 'Bins out', freq: 'weekly', byDay: [2] }, { title: 'Weekly review', freq: 'weekly', byDay: [5] },
    { title: 'Pay the rent', freq: 'monthly', monthDay: 1 }, { title: 'Change the water filter', freq: 'monthly', monthDay: 15 },
  ];
  const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
  const occ: unknown[][] = [];
  for (const r of ROUTINES) {
    const rule = spec({ startDate: start, freq: r.freq, ...(r.byDay ? { freq: 'weekly' as const, byWeekday: r.byDay.map((d) => DAYS[d]!) } : {}), ...(r.monthDay ? { byMonthDay: [r.monthDay] } : {}),
      ...(r.times ? { times: r.times.map((t) => ({ at: t, after: 180 })) } : {}) });
    const res = await runOps(db, me, [{ id: randomUUID(), type: 'routine.create', key: randomUUID(), ruleKey: randomUUID(), fields: { title: r.title, areaId: pick(areaIds), necessity: chance(0.5) ? 'must' : 'optional' }, rule }], { now: () => now });
    if (!res[0]!.ok) throw new Error(`routine ${r.title}: ${JSON.stringify(res[0]!.error)}`);
    const rid = (await db.one<{ id: number; rule: number }>(`SELECT r.id, rr.id AS rule FROM routines r JOIN routine_rules rr ON rr.routine_id = r.id WHERE r.user_id = $1 AND r.title = $2`, [me, r.title]))!;
    await db.query(`UPDATE routines SET created_at = $2 WHERE id = $1`, [rid.id, at(start, '08:00')]);
    for (const d of days) {
      if (r.byDay && !r.byDay.includes(weekdayOf(d))) continue;
      if (r.monthDay && Number(d.slice(8, 10)) !== r.monthDay) continue;
      for (const t of r.times ?? [null]) {
        const status = chance(0.82) ? 'done' : chance(0.65) ? 'missed' : 'skipped';
        const windowStart = at(d, t ?? '04:00'), windowEnd = t ? new Date(Date.parse(windowStart) + 3 * 3_600_000).toISOString() : at(addDays(d, 1), '04:00');
        occ.push([me, 'occurrence', rid.id, rid.rule, t ? `${d}T${t}` : d, r.title, status, d, t, windowStart, windowEnd, status === 'done' ? new Date(Date.parse(windowStart) + 3_600_000).toISOString() : windowEnd,
          status === 'missed' ? 1 : 0, 'routine', 'm', windowStart, windowEnd]);
      }
    }
  }
  const occIds = await rows(db, 'tasks', ['user_id', 'kind', 'routine_id', 'rule_id', 'occurrence_key', 'title', 'status', 'scheduled_date', 'scheduled_time', 'window_start', 'window_end',
    'completed_at', 'missed_count', 'source', 'rank', 'created_at', 'updated_at'], occ, true);
  occIds.forEach((id, i) => { if (occ[i]![6] === 'done') history('task', id, 'completed', String(occ[i]![11])); });
  await db.query(`UPDATE routines r SET last_completed_at = (SELECT max(completed_at) FROM tasks t WHERE t.routine_id = r.id AND t.status = 'done'), materialized_through = $2 WHERE r.user_id = $1`, [me, now.toISOString()]);

  // notes, time, calendars, events, blocks, links
  const doneTasks = taskIds.filter((_, i) => meta[i]!.done);
  await rows(db, 'notes', ['user_id', 'person_id', 'task_id', 'kind', 'body', 'noted_at', 'created_at'], Array.from({ length: 1000 * YEARS }, () => {
    const when = at(pick(days), '12:00');
    const onPerson = chance(0.6);
    return [me, onPerson ? pick(personIds) : null, onPerson ? null : pick(taskIds), pick(['note', 'call', 'message', 'meeting']), 'Talked it through; next step agreed.', when, when];
  }));
  await rows(db, 'time_entries', ['user_id', 'task_id', 'started_at', 'ended_at', 'source'], Array.from({ length: 1500 * YEARS }, () => {
    const s = at(pick(days), `${String(int(8, 19)).padStart(2, '0')}:00`);
    return [me, pick(doneTasks), s, new Date(Date.parse(s) + int(10, 120) * 60_000).toISOString(), pick(['timer', 'manual', 'block'])];
  }));
  const [local] = await rows(db, 'calendars', ['user_id', 'source', 'name', 'selected', 'is_write_target'], [[me, 'local', 'Ash Tasks', true, false]], true);
  const google = await rows(db, 'calendars', ['user_id', 'source', 'name', 'account_email', 'external_id', 'selected'],
    [[me, 'google', 'Personal', 'owner@example.com', 'primary', true], [me, 'google', 'Family', 'owner@example.com', 'family@group.calendar.google.com', true]], true);
  const ev: unknown[][] = [];
  for (let i = 0; i < 1300 * YEARS; i++) {
    const d = pick([...days, ...Array.from({ length: 60 }, (_, k) => addDays(today, k))]);
    const allDay = chance(0.12);
    const s = at(d, `${String(int(7, 20)).padStart(2, '0')}:${pick(['00', '30'])}`);
    ev.push([me, pick(google), `g${i}`, pick(['Team call', 'Dinner', 'School pickup', 'Dentist', 'Yoga', 'Haircut', 'Parents evening', 'Football', 'Coffee with a friend']),
      allDay, allDay ? null : s, allDay ? null : new Date(Date.parse(s) + int(30, 120) * 60_000).toISOString(), allDay ? d : null, allDay ? addDays(d, 1) : null, chance(0.03) ? 'cancelled' : 'confirmed', false]);
  }
  for (let i = 0; i < 150 * YEARS; i++) {
    const d = pick(days); const s = at(d, `${String(int(8, 17)).padStart(2, '0')}:00`);
    ev.push([me, local, null, pick(['Dentist', 'Doctor', 'Car service', 'Boiler service', 'Parents evening', 'Haircut']), false, s, new Date(Date.parse(s) + 3_600_000).toISOString(), null, null, 'confirmed', true]);
  }
  const evIds = await rows(db, 'events', ['user_id', 'calendar_id', 'external_id', 'title', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'status', 'is_appointment'], ev, true);
  const appts = evIds.slice(1300 * YEARS);
  await rows(db, 'time_blocks', ['user_id', 'task_id', 'start_at', 'end_at', 'done_at'], Array.from({ length: 600 * YEARS }, () => {
    const s = at(pick(days), `${String(int(8, 17)).padStart(2, '0')}:00`);
    return [me, pick(taskIds), s, new Date(Date.parse(s) + 3_600_000).toISOString(), chance(0.7) ? s : null];
  }));
  const links = new Map<string, unknown[]>();
  for (let i = 0; i < 100 * YEARS; i++) { const t = pick(taskIds), e = pick(appts); links.set(`${t}-${e}`, [t, e, 'prep', 'local', -1, randomUUID()]); }
  await rows(db, 'task_event_links', ['task_id', 'event_id', 'relation', 'offset_kind', 'offset_days', 'client_key'], [...links.values()]);

  // attachments (small files), reviews, suggestion decisions
  const att: unknown[][] = [], blobs = new Map<string, unknown[]>();
  for (let i = 0; i < 40 * YEARS; i++) {
    const bytes = Buffer.alloc(int(2_000, 30_000), i % 251);
    const sha = createHash('sha256').update(bytes).digest('hex');
    blobs.set(sha, [me, sha, bytes, bytes.length]);
    att.push([me, pick(taskIds), null, `scan-${i}.pdf`, 'application/pdf', bytes.length, sha]);
  }
  await rows(db, 'blobs', ['user_id', 'sha256', 'bytes', 'size_bytes'], [...blobs.values()]);
  await rows(db, 'attachments', ['user_id', 'task_id', 'project_id', 'filename', 'mime', 'size_bytes', 'sha256'], att);
  const weeks = new Set(days.filter((d) => weekdayOf(d) === 1));
  await rows(db, 'reviews', ['user_id', 'kind', 'period_start', 'step', 'completed_at'], [...weeks].map((d) => [me, 'weekly', d, 'done', at(d, '18:00')]));
  await rows(db, 'suggestion_states', ['user_id', 'key', 'kind', 'fingerprint', 'state', 'feedback'], Array.from({ length: 60 * YEARS }, (_, i) =>
    [me, `stalled_project|project:${pick(projects).id}|${i}`, 'stalled_project', `n=${i}`, pick(['dismissed', 'accepted']), pick(['useful', 'not_useful', 'handled'])]));
  await rows(db, 'activity_log', ['user_id', 'at', 'actor', 'batch_id', 'entity', 'entity_id', 'action', 'after'], log);

  // today's routines, as the job would make them
  await materializeUser(db, me, now);
  await db.query(`ANALYZE`);
  const counts = await db.query<{ t: string; n: number }>(
    `SELECT 'tasks' AS t, count(*)::int AS n FROM tasks WHERE kind <> 'occurrence' UNION ALL SELECT 'occurrences', count(*)::int FROM tasks WHERE kind = 'occurrence'
     UNION ALL SELECT 'projects', count(*)::int FROM projects UNION ALL SELECT 'people', count(*)::int FROM people UNION ALL SELECT 'notes', count(*)::int FROM notes
     UNION ALL SELECT 'time_entries', count(*)::int FROM time_entries UNION ALL SELECT 'events', count(*)::int FROM events UNION ALL SELECT 'time_blocks', count(*)::int FROM time_blocks
     UNION ALL SELECT 'checklist_items', count(*)::int FROM checklist_items UNION ALL SELECT 'activity_log', count(*)::int FROM activity_log UNION ALL SELECT 'attachments', count(*)::int FROM attachments`);
  console.log(JSON.stringify({ years: YEARS, seconds: Math.round((Date.now() - started) / 1000), counts: Object.fromEntries(counts.map((c) => [c.t, Number(c.n)])) }));
  await db.close();
}

main().catch((err: unknown) => { console.error(err); process.exit(1); });
