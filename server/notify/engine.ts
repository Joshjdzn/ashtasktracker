// Notifications on the server: planning what to tell you, and sending it.
//
// Planning (every minute, idempotent): from your tasks, routine occurrences,
// follow-ups, appointments and time blocks (Settings → Calendar), the morning
// agenda, the evening review and escalations, work out
// every notification wanted in the next 48 hours, insert the ones that don't
// exist yet (by dedupe key), and cancel pending ones that are no longer wanted
// (the task moved, was done, or its reminders changed). A routine group's
// session is one notification ("Messages · Morning: Texts, WhatsApp, iMessage").
//
// Sending (every minute): a due notification is checked once more (done
// already? cancelled), then fanned out to its channels as deliveries: the bell
// at once, push and Discord now or, in quiet hours, when they end. Several
// due together on a channel go as one message (bundling). Each delivery is
// claimed before it's sent; a failure is retried with backoff (Retry-After
// honoured), an expired push subscription is switched off, a broken Discord
// webhook is reported, and a delivery stuck mid-send (a crash) is retried.
//
// What this can and can't promise: a notification is planned once and each
// delivery is attempted until it succeeds or fails for good (at least once).
// A crash between a provider accepting a message and us recording it means a
// retry; for push the same Topic and tag make that replace rather than
// duplicate on your device, but Discord can't de-duplicate, so a rare
// duplicate is possible there. Nothing here claims exactly-once delivery.

import type { Db } from '../db/db';
import type { Config } from '../config';
import { type NotifyChannel, type NotifySettings, type ItemNotify, type Reminder, dayReminder, inQuietHours, offsetText } from '../../shared/notify';
import { plan } from '../../shared/recurrence/plan';
import { pausesFor, versionsOf } from '../../shared/recurrence/agenda';
import { loadPauses, loadRoutines } from '../routines/load';
import { addDays } from '../../shared/time/civil';
import { civilOf, resolve } from '../../shared/time/zone';
import { logicalDate } from '../../shared/time/logicalday';
import { ctxOf, userTime, type UserTime } from '../routines/engine';
import { loadDiscord, loadNotifySettings, saveDiscord, discordSealer, vapidKeys } from './settings';
import { type FetchFn, sendPush, topicFor } from './webpush';
import { sendDiscord } from './discord';
import { DEFAULT_CALENDAR_PREFS, type CalendarPrefs } from '../../shared/calendar/model';
import { loadWorld } from '../intel/world';
import { briefing, briefingText } from '../../shared/intel/briefing';
import { detect, shown } from '../../shared/intel/detect';

export const HORIZON_MS = 48 * 3_600_000;
/** when each account was last looked at for urgent suggestions (so it's at most every half hour, not every minute) */
const suggestionChecks = new Map<number, number>();
const MAX_ATTEMPTS = 6;
const STUCK_MS = 2 * 60_000;
const PLANNED = ['reminder', 'routine', 'follow_up', 'agenda', 'review', 'escalation'];

export interface NotifyDeps { db: Db; config: Config; fetch: FetchFn; now: () => Date }

interface Want {
  key: string; category: string; priority: 'high' | 'normal'; title: string; body: string; link: string;
  subjectIds: number[]; channels: NotifyChannel[]; fireAt: Date; staleAfter: Date | null; parentId?: number;
}

const clockText = (at: Date, zone: string) => at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).replace(':00', '');

function channelsFor(s: NotifySettings, category: keyof NotifySettings['channels']): NotifyChannel[] {
  return [...new Set<NotifyChannel>(['bell', ...s.channels[category]])];
}

// ── planning ──────────────────────────────────────────────────────────────

type TaskRow = {
  id: number; title: string; priority: string; notify: ItemNotify | null; scheduled_at: string | null; deadline_at: string | null; deadline_time: string | null;
  next_follow_up_at: string | null; people: string | null;
};
type OccRow = {
  id: number; title: string; routine_id: number; window_start: string; window_end: string | null; scheduled_time: string | null; slot_label: string | null;
  group_id: number | null; group_name: string | null; notify: ItemNotify | null; necessity: string;
};

export async function planUser(db: Db, userId: number, now: Date, s: NotifySettings, u: UserTime): Promise<{ created: number; canceled: number }> {
  const from = new Date(now.getTime() - s.staleMin * 60_000), to = new Date(now.getTime() + HORIZON_MS);
  const inWindow = (d: Date) => d >= from && d <= to;
  const wants = new Map<string, Want>();
  const want = (w: Want) => { if (inWindow(w.fireAt)) wants.set(w.key, w); };
  const stale = (d: Date) => new Date(d.getTime() + s.staleMin * 60_000);

  // tasks: their own reminders, or your defaults (at the time; before a timed deadline; on the follow-up day)
  const tasks = await db.query<TaskRow>(
    `SELECT t.id, t.title, t.priority, t.notify, t.scheduled_at, t.deadline_at, to_char(t.deadline_time, 'HH24:MI') AS deadline_time, t.next_follow_up_at,
            (SELECT string_agg(p.name, ', ') FROM task_people tp JOIN people p ON p.id = tp.person_id WHERE tp.task_id = t.id AND NOT p.is_self) AS people
       FROM tasks t
      WHERE t.user_id = $1 AND t.kind <> 'occurrence' AND t.deleted_at IS NULL AND t.completed_at IS NULL AND t.status <> 'someday'
        AND (t.scheduled_at IS NOT NULL OR t.deadline_at IS NOT NULL OR t.next_follow_up_at IS NOT NULL OR t.notify IS NOT NULL)`, [userId]);
  for (const t of tasks) {
    const n = t.notify;
    if (n?.mode === 'off') continue;
    const reminders: Reminder[] = n?.mode === 'custom' ? n.reminders : [
      ...(s.task.atTime && t.scheduled_at ? [{ anchor: 'scheduled' as const, offsetMin: 0 }] : []),
      ...(s.task.deadlineLeadMin !== null && t.deadline_at && t.deadline_time ? [{ anchor: 'deadline' as const, offsetMin: -s.task.deadlineLeadMin }] : []),
      ...(t.next_follow_up_at ? [{ anchor: 'follow_up' as const, offsetMin: 0 }] : []),
    ];
    for (const r of reminders) {
      const base = r.anchor === 'scheduled' ? t.scheduled_at : r.anchor === 'deadline' ? t.deadline_at : r.anchor === 'follow_up' ? t.next_follow_up_at : r.anchor === 'absolute' ? r.at ?? null : null;
      if (!base) continue;
      const fireAt = new Date(Date.parse(base) + (r.anchor === 'absolute' ? 0 : r.offsetMin * 60_000));
      const body = r.anchor === 'deadline' ? `Due at ${clockText(new Date(t.deadline_at!), u.zone)}` : r.anchor === 'follow_up' ? `Follow up${t.people ? ` with ${t.people}` : ''}`
        : r.anchor === 'scheduled' ? (r.offsetMin === 0 ? `Now (${clockText(new Date(base), u.zone)})` : `At ${clockText(new Date(base), u.zone)}`) : 'Reminder';
      want({
        key: `task:${t.id}:${r.anchor}:${r.offsetMin}:${fireAt.toISOString()}`, category: r.anchor === 'follow_up' ? 'follow_up' : 'reminder',
        priority: t.priority === 'urgent' || t.priority === 'high' ? 'high' : 'normal', title: t.title, body, link: `/?task=${t.id}`,
        subjectIds: [t.id], channels: channelsFor(s, r.anchor === 'follow_up' ? 'follow_up' : 'reminder'), fireAt, staleAfter: stale(fireAt),
      });
    }
  }

  // appointments (yours, and Google events a task is tied to or you marked) and time blocks: as set in Settings → Calendar
  const calPrefs = { ...DEFAULT_CALENDAR_PREFS, ...((await db.one<{ value: Partial<CalendarPrefs> }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'calendar'`, [userId]))?.value ?? {}) };
  const lead = calPrefs.appointmentReminderMin;
  if (lead !== null) {
    const appts = await db.query<{ id: number; title: string; location: string; start_at: string }>(
      `SELECT e.id, e.title, e.location, e.start_at FROM events e JOIN calendars c ON c.id = e.calendar_id
        WHERE e.user_id = $1 AND e.is_appointment AND NOT e.all_day AND e.deleted_at IS NULL AND e.status <> 'cancelled' AND c.deleted_at IS NULL
          AND e.start_at BETWEEN $2 AND $3`, [userId, from.toISOString(), new Date(to.getTime() + lead * 60_000).toISOString()]);
    for (const e of appts) {
      const start = new Date(e.start_at), fireAt = new Date(start.getTime() - lead * 60_000);
      want({
        key: `appt:${e.id}:${lead}:${start.toISOString()}`, category: 'reminder', priority: 'normal', title: e.title,
        body: `${lead ? `At ${clockText(start, u.zone)}` : 'Now'}${e.location ? ` · ${e.location}` : ''}`, link: `/calendar?view=day&date=${civilOf(start, u.zone).date}`,
        subjectIds: [], channels: channelsFor(s, 'reminder'), fireAt, staleAfter: new Date(Math.max(start.getTime(), stale(fireAt).getTime())),
      });
    }
  }
  if (calPrefs.blockReminders) {
    const blocks = await db.query<{ id: number; task_id: number; title: string; start_at: string; end_at: string }>(
      `SELECT b.id, b.task_id, t.title, b.start_at, b.end_at FROM time_blocks b JOIN tasks t ON t.id = b.task_id
        WHERE b.user_id = $1 AND b.deleted_at IS NULL AND b.done_at IS NULL AND t.deleted_at IS NULL AND t.completed_at IS NULL AND b.start_at BETWEEN $2 AND $3`,
      [userId, from.toISOString(), to.toISOString()]);
    for (const b of blocks) {
      const start = new Date(b.start_at), end = new Date(b.end_at);
      want({
        key: `block:${b.id}:${start.toISOString()}`, category: 'reminder', priority: 'normal', title: b.title,
        body: `Time set aside: ${clockText(start, u.zone)} – ${clockText(end, u.zone)}`, link: `/?task=${b.task_id}`,
        subjectIds: [Number(b.task_id)], channels: channelsFor(s, 'reminder'), fireAt: start, staleAfter: end,
      });
    }
  }

  // routine occurrences: at the start of a timed session by default; a group's session is one notification
  const occ = await db.query<OccRow>(
    `SELECT t.id, t.title, t.routine_id, t.window_start, t.window_end, to_char(t.scheduled_time, 'HH24:MI') AS scheduled_time, t.slot_label,
            g.id AS group_id, g.name AS group_name, r.notify, r.necessity
       FROM tasks t JOIN routines r ON r.id = t.routine_id LEFT JOIN routine_groups g ON g.id = r.group_id AND g.deleted_at IS NULL
      WHERE t.user_id = $1 AND t.kind = 'occurrence' AND t.deleted_at IS NULL AND t.completed_at IS NULL AND r.deleted_at IS NULL AND r.status = 'active'
        AND t.window_start <= $3 AND (t.window_end IS NULL OR t.window_end >= $2)
      ORDER BY r.rank, r.id`, [userId, from.toISOString(), to.toISOString()]);
  for (const o of occ) {
    const n = o.notify;
    if (n?.mode === 'off') continue;
    const reminders: Reminder[] = n?.mode === 'custom' ? n.reminders.filter((r) => r.anchor === 'window_start' || r.anchor === 'window_end')
      : s.routine.atWindowStart && o.scheduled_time ? [{ anchor: 'window_start', offsetMin: 0 }] : [];
    for (const r of reminders) {
      const base = r.anchor === 'window_end' ? o.window_end : o.window_start;
      if (!base) continue;
      const fireAt = new Date(Date.parse(base) + r.offsetMin * 60_000);
      const key = o.group_id ? `grp:${o.group_id}:${fireAt.toISOString()}` : `occ:${o.id}:${r.anchor}:${r.offsetMin}:${fireAt.toISOString()}`;
      const have = wants.get(key);
      if (have) { if (!have.subjectIds.includes(o.id)) { have.subjectIds.push(o.id); have.body = `${have.body}, ${o.title}`; } continue; }
      const label = o.slot_label ? ` · ${o.slot_label}` : '';
      want({
        key, category: 'routine', priority: o.necessity === 'must' ? 'high' : 'normal',
        title: o.group_id ? `${o.group_name}${label}` : `${o.title}${label}`,
        body: o.group_id ? o.title : r.anchor === 'window_end' ? `Closes ${offsetText(r.offsetMin).replace('at the time', 'now')}` : o.scheduled_time ? `At ${clockText(new Date(o.window_start), u.zone)}` : 'Today',
        link: o.group_id ? '/communications' : '/', subjectIds: [o.id], channels: channelsFor(s, 'routine'), fireAt,
        // a session's reminder isn't worth sending once its window has closed
        staleAfter: o.window_end ? new Date(Math.min(Date.parse(o.window_end), stale(fireAt).getTime())) : stale(fireAt),
      });
    }
  }

  // days ahead of a routine's date ('day' reminders: a birthday a week before, and on the day). The
  // occurrence may not exist yet (rows are made hours ahead), so they're planned from the rule, with
  // the same engine; one already done sends nothing.
  const ahead = await loadRoutines(db, userId, `deleted_at IS NULL AND status = 'active' AND notify->>'mode' = 'custom'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(notify->'reminders') x WHERE x->>'anchor' = 'day')`);
  if (ahead.length) {
    const pauses = await loadPauses(db, userId, 'deleted_at IS NULL');
    const today = logicalDate(now, u.zone, u.rollover);
    const rows = await db.query<{ id: number; routine_id: number; occurrence_key: string; done: boolean }>(
      `SELECT id, routine_id, occurrence_key, (completed_at IS NOT NULL OR deleted_at IS NOT NULL) AS done FROM tasks
        WHERE user_id = $1 AND routine_id = ANY($2::bigint[]) AND scheduled_date BETWEEN $3 AND $4`,
      [userId, ahead.map((r) => Number(r.id)), addDays(today, -2), addDays(today, 40)]);
    const row = new Map(rows.map((r) => [`${Number(r.routine_id)}|${r.occurrence_key}`, r]));
    const dayLabel = (d: string) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
    for (const r of ahead) {
      const reminders = (r.notify?.reminders ?? []).filter((x) => x.anchor === 'day');
      for (const p of plan(versionsOf(r), pausesFor(r, pauses), addDays(today, -1), addDays(today, 32), ctxOf(u))) {
        const have = row.get(`${String(r.id)}|${p.slot.key}`);
        if (have?.done) continue;
        for (const x of reminders) {
          const { daysBefore, time } = dayReminder(x.offsetMin);
          const fireAt = resolve(addDays(p.slot.date, -daysBefore), time, u.zone);
          const when = daysBefore === 0 ? 'today' : daysBefore === 1 ? 'tomorrow' : `in ${daysBefore} days`;
          want({
            key: `day:${String(r.id)}:${p.slot.key}:${x.offsetMin}`, category: 'routine', priority: r.necessity === 'must' ? 'high' : 'normal',
            title: r.prepFor ? r.title : daysBefore === 0 ? r.title : `${r.title} ${when}`,
            body: r.prepFor ? `By ${dayLabel(p.slot.date)}` : daysBefore === 0 ? 'Today' : dayLabel(p.slot.date),
            link: r.personId ? `/people/${String(r.personId)}` : `/routines/${String(r.id)}`, subjectIds: have ? [Number(have.id)] : [],
            channels: channelsFor(s, 'routine'), fireAt, staleAfter: stale(fireAt),
          });
        }
      }
    }
  }

  // the morning agenda and the evening review, today and tomorrow
  const today = logicalDate(now, u.zone, u.rollover);
  const reviewed = (await db.one<{ value: unknown }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'reviewedOn'`, [userId]))?.value;
  for (const d of [today, addDays(today, 1)]) {
    if (s.agenda.on) {
      const fireAt = resolve(d, s.agenda.at, u.zone);
      want({ key: `agenda:${d}`, category: 'agenda', priority: 'normal', title: 'Your day', body: '', link: '/overview', subjectIds: [], channels: channelsFor(s, 'agenda'), fireAt, staleAfter: new Date(fireAt.getTime() + 4 * 3_600_000) });
    }
    if (s.review.on && reviewed !== d) {
      const fireAt = resolve(d, s.review.at, u.zone);
      want({ key: `review:${d}`, category: 'review', priority: 'normal', title: 'Time to review your day', body: 'Two minutes: what you did, what’s left, and tomorrow’s priorities.', link: '/review', subjectIds: [], channels: channelsFor(s, 'review'), fireAt, staleAfter: new Date(fireAt.getTime() + 3 * 3_600_000) });
    }
  }

  // urgent suggestions still open at their time (one notice a day at most; looked for at most every half hour until it's sent)
  if (s.suggestions.on) {
    const fireAt = resolve(today, s.suggestions.at, u.zone);
    const last = suggestionChecks.get(userId) ?? 0;
    if (now >= fireAt && now.getTime() < fireAt.getTime() + 4 * 3_600_000 && now.getTime() - last >= 30 * 60_000) {
      const sentToday = await db.one(`SELECT 1 FROM notifications WHERE user_id = $1 AND dedupe_key = $2`, [userId, `suggest:${today}`]);
      if (!sentToday) {
        suggestionChecks.set(userId, now.getTime());
        const { w, states } = await loadWorld(db, userId, now);
        const urgent = shown(detect(w), states, w.day.today).filter((x) => x.urgent).slice(0, 3);
        if (urgent.length) {
          want({ key: `suggest:${today}`, category: 'suggestion', priority: 'normal', title: urgent.length === 1 ? urgent[0]!.title : `${urgent.length} things need a decision`,
            body: urgent.length === 1 ? urgent[0]!.why : urgent.map((x) => x.title).join('; '), link: '/suggestions', subjectIds: [], channels: channelsFor(s, 'suggestion'),
            fireAt: now, staleAfter: new Date(now.getTime() + 3 * 3_600_000) });
        }
      }
    }
  }

  // escalation: marked "escalate", sent, not acted on, still not done after a while: once more, by other channels
  const sent = await db.query<{ id: number; title: string; body: string; link: string; subject_ids: number[]; fire_at: string; esc: boolean }>(
    `SELECT n.id, n.title, n.body, n.link, n.subject_ids, n.fire_at,
            EXISTS (SELECT 1 FROM tasks t LEFT JOIN routines r ON r.id = t.routine_id WHERE t.id = ANY(n.subject_ids)
                     AND coalesce((t.notify->>'escalate')::boolean, (r.notify->>'escalate')::boolean, false)) AS esc
       FROM notifications n
      WHERE n.user_id = $1 AND n.state = 'sent' AND n.category IN ('reminder','routine','follow_up') AND n.acted_at IS NULL AND n.fire_at > $2`,
    [userId, new Date(now.getTime() - 24 * 3_600_000).toISOString()]);
  for (const n of sent) {
    if (!n.esc) continue;
    const fireAt = new Date(Date.parse(n.fire_at) + s.escalate.afterMin * 60_000);
    want({ key: `esc:${n.id}`, category: 'escalation', priority: 'high', title: `Still to do: ${n.title}`, body: n.body, link: n.link, subjectIds: n.subject_ids.map(Number),
      channels: [...new Set<NotifyChannel>(['bell', ...s.escalate.to])], fireAt, staleAfter: stale(fireAt), parentId: n.id });
  }

  let created = 0;
  for (const w of wants.values()) {
    const row = await db.one<{ id: number }>(
      `INSERT INTO notifications (user_id, dedupe_key, category, priority, title, body, link, subject_ids, channels, fire_at, stale_after, parent_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
      [userId, w.key, w.category, w.priority, w.title.slice(0, 300), w.body.slice(0, 2000), w.link, w.subjectIds, w.channels, w.fireAt.toISOString(), w.staleAfter?.toISOString() ?? null, w.parentId ?? null]);
    if (row) { created++; continue; }
    // wanted at another time now (your zone or the agenda, review or escalation time changed): a pending one moves
    await db.query(`UPDATE notifications SET fire_at = $3, stale_after = $4 WHERE user_id = $1 AND dedupe_key = $2 AND state = 'pending' AND planned
                     AND (fire_at <> $3::timestamptz OR stale_after IS DISTINCT FROM $4::timestamptz)`, [userId, w.key, w.fireAt.toISOString(), w.staleAfter?.toISOString() ?? null]);
    // a group's list can grow (another platform's occurrence made later): keep a pending one's subjects current
    if (w.subjectIds.length > 1) await db.query(`UPDATE notifications SET subject_ids = $3, body = $4 WHERE user_id = $1 AND dedupe_key = $2 AND state = 'pending'`, [userId, w.key, w.subjectIds, w.body.slice(0, 2000)]);
  }
  const canceled = await db.query(
    `UPDATE notifications SET state = 'canceled', note = 'Not needed any more: it was changed, done or its reminders were turned off.'
      WHERE user_id = $1 AND planned AND state = 'pending' AND category = ANY($2::text[]) AND fire_at BETWEEN $3 AND $4 AND NOT (dedupe_key = ANY($5::text[]))
      RETURNING id`, [userId, PLANNED, from.toISOString(), to.toISOString(), [...wants.keys()]]);
  return { created, canceled: canceled.length };
}

// ── sending ───────────────────────────────────────────────────────────────

type NotifRow = { id: number; dedupe_key: string; category: string; priority: string; title: string; body: string; link: string; subject_ids: number[]; channels: string[]; fire_at: string; stale_after: string | null };

/** Right before sending: is it still wanted, and what should it say now? */
async function freshen(db: Db, userId: number, n: NotifRow, now: Date, u: UserTime): Promise<{ cancel: string | null; body: string }> {
  const ids = n.subject_ids.map(Number);
  if (ids.length) {
    const open = await db.query<{ id: number; title: string }>(`SELECT id, title FROM tasks WHERE user_id = $1 AND id = ANY($2::bigint[]) AND completed_at IS NULL AND deleted_at IS NULL ORDER BY array_position($2::bigint[], id)`, [userId, ids]);
    if (!open.length) return { cancel: ids.length > 1 ? 'Not sent: all done already.' : 'Not sent: done already.', body: n.body };
    if (n.category === 'routine' && ids.length > 1) return { cancel: null, body: open.map((o) => o.title).join(', ') };
    return { cancel: null, body: n.body };
  }
  const today = logicalDate(now, u.zone, u.rollover);
  if (n.category === 'review') {
    const reviewed = (await db.one<{ value: unknown }>(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'reviewedOn'`, [userId]))?.value;
    if (reviewed === today) return { cancel: 'Not sent: you’d reviewed the day already.', body: n.body };
  }
  if (n.category === 'agenda') return { cancel: null, body: await agendaText(db, userId, now) };
  return { cancel: null, body: n.body };
}

/** The morning agenda: the daily briefing (shared/intel/briefing.ts) as words, so it says what Today says. */
async function agendaText(db: Db, userId: number, now: Date): Promise<string> {
  const { w, states } = await loadWorld(db, userId, now);
  return briefingText(briefing(w, states));
}

/** When quiet hours end next (your zone). */
function quietEnd(now: Date, s: NotifySettings, u: UserTime): Date {
  const local = civilOf(now, u.zone);
  const end = resolve(local.date, s.quiet.end, u.zone);
  return end > now ? end : resolve(addDays(local.date, 1), s.quiet.end, u.zone);
}

export async function dispatchUser(deps: NotifyDeps, userId: number, s: NotifySettings, u: UserTime): Promise<{ sent: number; failed: number }> {
  const { db } = deps;
  const now = deps.now();
  await db.query(`UPDATE notifications SET state = 'stale', note = 'Not sent: it was too late by the time it could go (the server was down or busy).'
                   WHERE user_id = $1 AND state = 'pending' AND stale_after IS NOT NULL AND stale_after < $2`, [userId, now.toISOString()]);
  const due = await db.query<NotifRow>(
    `SELECT id, dedupe_key, category, priority, title, body, link, subject_ids, channels, fire_at, stale_after FROM notifications
      WHERE user_id = $1 AND state = 'pending' AND fire_at <= $2 ORDER BY fire_at, id`, [userId, now.toISOString()]);
  const subs = await db.query<{ id: number }>(`SELECT id FROM push_subscriptions WHERE user_id = $1 AND disabled_at IS NULL`, [userId]);
  const discord = await loadDiscord(db, userId);
  const quiet = inQuietHours(civilOf(now, u.zone).time, s.quiet);
  const heldUntil = quiet ? quietEnd(now, s, u) : null;
  for (const n of due) {
    const f = await freshen(db, userId, n, now, u);
    if (f.cancel) { await db.query(`UPDATE notifications SET state = 'canceled', note = $2 WHERE id = $1`, [n.id, f.cancel]); continue; }
    const hold = heldUntil && n.priority !== 'high' ? heldUntil : null;
    const targets: { channel: NotifyChannel; target: string }[] = [{ channel: 'bell', target: '' }];
    if (n.channels.includes('push')) for (const sub of subs) targets.push({ channel: 'push', target: String(sub.id) });
    if (n.channels.includes('discord') && discord && discord.status !== 'broken') targets.push({ channel: 'discord', target: '' });
    for (const t of targets) {
      const bell = t.channel === 'bell';
      await db.query(
        `INSERT INTO deliveries (notification_id, channel, target, state, next_attempt_at, sent_at, held) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (notification_id, channel, target) DO NOTHING`,
        [n.id, t.channel, t.target, bell ? 'sent' : hold ? 'held' : 'pending', (hold ?? now).toISOString(), bell ? now.toISOString() : null, !bell && !!hold]);
    }
    const missing = n.channels.includes('push') && !subs.length ? 'Push isn’t on for any device.' : n.channels.includes('discord') && (!discord || discord.status === 'broken') ? 'Discord isn’t connected.' : null;
    const note = hold ? `Held for quiet hours until ${clockText(hold, u.zone)}.` : missing;
    await db.query(`UPDATE notifications SET state = 'sent', body = $2, note = $3 WHERE id = $1`, [n.id, f.body.slice(0, 2000), note]);
  }
  // quiet hours over: held deliveries go now
  await db.query(`UPDATE deliveries d SET state = 'pending' FROM notifications n WHERE n.id = d.notification_id AND n.user_id = $1 AND d.state = 'held' AND d.next_attempt_at <= $2`, [userId, now.toISOString()]);
  // a send interrupted by a crash or restart is tried again (the same Topic and tag keep it from showing twice on a device)
  // (up to MAX_ATTEMPTS, like any other retry: a send that keeps being interrupted stops)
  await db.query(`UPDATE deliveries d SET state = CASE WHEN d.attempts >= $3 THEN 'failed' ELSE 'pending' END,
                          last_error = CASE WHEN d.attempts >= $3 THEN 'Interrupted too many times.' ELSE 'Interrupted; trying again.' END
                    FROM notifications n
                   WHERE n.id = d.notification_id AND n.user_id = $1 AND d.state = 'sending' AND d.claimed_at < $2`, [userId, new Date(now.getTime() - STUCK_MS).toISOString(), MAX_ATTEMPTS]);
  return sendDue(deps, userId, s, discord);
}

type DueRow = { id: number; channel: NotifyChannel; target: string; attempts: number; held: boolean; bundled_into: number | null; nid: number; key: string; title: string; body: string; link: string; priority: string; category: string; subject_ids: number[]; stale_after: string | null };

async function sendDue(deps: NotifyDeps, userId: number, s: NotifySettings, discord: Awaited<ReturnType<typeof loadDiscord>>): Promise<{ sent: number; failed: number }> {
  const { db, config } = deps;
  const now = deps.now();
  const rows = await db.query<DueRow>(
    `SELECT d.id, d.channel, d.target, d.attempts, d.held, d.bundled_into, n.id AS nid, n.dedupe_key AS key, n.title, n.body, n.link, n.priority, n.category, n.subject_ids, n.stale_after
       FROM deliveries d JOIN notifications n ON n.id = d.notification_id
      WHERE n.user_id = $1 AND d.state = 'pending' AND d.next_attempt_at <= $2 AND d.channel <> 'bell' ORDER BY n.fire_at, d.id`, [userId, now.toISOString()]);
  if (!rows.length) return { sent: 0, failed: 0 };
  // a delivery past its notification's stale point isn't worth sending now (one held for quiet hours still goes: you chose to wait)
  const fresh: DueRow[] = [];
  for (const r of rows) {
    if (!r.held && r.stale_after && Date.parse(r.stale_after) < now.getTime()) await db.query(`UPDATE deliveries SET state = 'skipped', last_error = 'Too late to be useful.' WHERE id = $1`, [r.id]);
    else fresh.push(r);
  }
  const groups = new Map<string, DueRow[]>();
  for (const r of fresh) { const k = `${r.channel}:${r.target}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  // the push key only when something goes by push (so a problem with it never holds up Discord)
  let keys: Awaited<ReturnType<typeof vapidKeys>> | null = null;
  let keysError: string | null = null;
  if ([...groups.keys()].some((k) => k.startsWith('push:'))) {
    try { keys = await vapidKeys(db, config); } catch (err) { keysError = `The server’s push key couldn’t be loaded (${(err as Error).name}).`; }
  }
  // VAPID's contact: your https address (RFC 8292 §2.1); in production, push waits until PUBLIC_URL is one
  const subject = config.publicUrl?.startsWith('https://') ? config.publicUrl : config.production ? null : 'https://localhost';
  const origin = config.publicUrl ? config.publicUrl.replace(/\/$/, '') : null;
  let sent = 0, failed = 0;
  for (const list of groups.values()) {
    // several at once on one channel: one message (bundling), unless switched off. A retry always goes
    // on its own, with its first tag and Topic, so if the first try did arrive it's replaced, not repeated.
    const firsts = list.filter((r) => r.attempts === 0), retries = list.filter((r) => r.attempts > 0);
    // a retried bundle goes again as the same bundle (same tag and Topic), never as separate messages
    const retryGroups = new Map<number, DueRow[]>();
    for (const r of retries) { const k = Number(r.bundled_into ?? r.id); retryGroups.set(k, [...(retryGroups.get(k) ?? []), r]); }
    const batches = [...(s.bundleMin > 0 && firsts.length > 1 ? [firsts] : firsts.map((r) => [r])), ...[...retryGroups.entries()].map(([lead, rs]) => rs.sort((a, b) => (Number(a.id) === lead ? -1 : Number(b.id) === lead ? 1 : 0)))];
    for (const batch of batches) {
      const claimed = await db.query<{ id: number }>(`UPDATE deliveries SET state = 'sending', claimed_at = $2, attempts = attempts + 1 WHERE id = ANY($1::bigint[]) AND state = 'pending' RETURNING id`,
        [batch.map((b) => b.id), now.toISOString()]);
      const ids = new Set(claimed.map((c) => Number(c.id)));
      const mine = batch.filter((b) => ids.has(Number(b.id)));
      if (!mine.length) continue;
      const lead = mine[0]!;
      const single = mine.length === 1;
      const title = single ? lead.title : `${mine.length} reminders`;
      // held for quiet hours: it arrives later than it says, so it says so ("Now (11 PM)" at 7 AM would mislead)
      const body = single ? (lead.held ? `${lead.body.replace(/^Now \((.+)\)$/, 'Due at $1')} · held for quiet hours` : lead.body) : mine.map((m) => m.title).join(' · ');
      const link = single ? lead.link : '/notifications';
      let result: { ok: boolean; status?: number; gone: boolean; retry: boolean; retryAfterMs: number | null; error: string | null; broken?: boolean };
      if (lead.channel === 'push') {
        const sub = await db.one<{ endpoint: string; p256dh: string; auth: string; disabled_at: string | null }>(`SELECT endpoint, p256dh, auth, disabled_at FROM push_subscriptions WHERE id = $1 AND user_id = $2`, [Number(lead.target), userId]);
        if (!sub || sub.disabled_at) result = { ok: false, gone: true, retry: false, retryAfterMs: null, error: 'This device isn’t subscribed any more.' };
        else if (!keys) result = { ok: false, gone: false, retry: true, retryAfterMs: null, error: keysError ?? 'The server’s push key isn’t ready.' };
        else if (!subject) result = { ok: false, gone: false, retry: false, retryAfterMs: null, error: 'Push needs PUBLIC_URL set to your https address.' };
        else {
          const tag = single ? lead.key : `bundle:${mine.map((m) => m.nid).join('-')}`;
          const actionable = single && lead.subject_ids.length === 1 && lead.category !== 'agenda' && lead.category !== 'review';
          result = await sendPush(deps.fetch, sub, { title, body, tag, url: link, id: lead.nid, actions: actionable }, keys, subject,
            { now, urgency: mine.some((m) => m.priority === 'high') ? 'high' : 'normal', ttlSec: s.staleMin * 60, topic: topicFor(tag, keys) });
          if (result.ok) await db.query(`UPDATE push_subscriptions SET last_success_at = $2, last_error = NULL WHERE id = $1`, [Number(lead.target), now.toISOString()]);
          else if (result.gone) {
            await db.query(`UPDATE push_subscriptions SET disabled_at = $2, disabled_reason = $3, last_failure_at = $2, last_error = $4 WHERE id = $1`,
              [Number(lead.target), now.toISOString(), result.status === 404 || result.status === 410 ? 'expired' : result.error, result.error]);
          }
          else await db.query(`UPDATE push_subscriptions SET last_failure_at = $2, last_error = $3 WHERE id = $1`, [Number(lead.target), now.toISOString(), result.error]);
        }
      } else {
        if (!discord || discord.status === 'broken') result = { ok: false, gone: true, retry: false, retryAfterMs: null, error: 'Discord isn’t connected.' };
        else {
          let url: string | null = null;
          try { url = discordSealer(config).unseal(discord.sealed); } catch { url = null; }
          if (!url) result = { ok: false, gone: true, retry: false, retryAfterMs: null, error: 'The saved Discord webhook can’t be read (the server’s secret changed). Set it again.' };
          else {
            result = await sendDiscord(deps.fetch, url, { title, body, url: origin ? `${origin}${link}` : null, color: lead.priority === 'high' ? 0xF2A599 : 0x9D89EF });
            if (result.ok && discord.status !== 'ok') await saveDiscord(db, userId, { ...discord, status: 'ok', lastError: null, lastSuccessAt: now.toISOString() });
            else if (result.ok) await saveDiscord(db, userId, { ...discord, lastSuccessAt: now.toISOString() });
            if (result.broken) {
              await saveDiscord(db, userId, { ...discord, status: 'broken', lastError: result.error });
              // tell you in the app (Discord itself can't)
              await db.query(`INSERT INTO notifications (user_id, dedupe_key, category, planned, priority, title, body, link, channels, fire_at)
                               VALUES ($1, $2, 'system', false, 'high', 'Discord stopped accepting messages', $3, '/settings/notifications', ARRAY['bell','push'], $4)
                               ON CONFLICT (user_id, dedupe_key) DO NOTHING`, [userId, `system:discord-broken:${now.toISOString().slice(0, 10)}`, result.error ?? '', now.toISOString()]);
            }
          }
        }
      }
      const idsArr = mine.map((m) => m.id);
      if (result.ok) {
        await db.query(`UPDATE deliveries SET state = 'sent', sent_at = $2, last_error = NULL, bundled_into = CASE WHEN id = $3 THEN NULL ELSE $3::bigint END WHERE id = ANY($1::bigint[])`,
          [idsArr, now.toISOString(), lead.id]);
        sent += mine.length;
      } else if (result.gone) {
        await db.query(`UPDATE deliveries SET state = 'gone', last_error = $2 WHERE id = ANY($1::bigint[])`, [idsArr, result.error]);
        failed += mine.length;
      } else if (result.retry && lead.attempts + 1 < MAX_ATTEMPTS) {
        const wait = result.retryAfterMs ?? Math.min(60, 2 ** lead.attempts) * 60_000;
        // a bundle stays together for its retry (bundled_into names its lead)
        await db.query(`UPDATE deliveries SET state = 'pending', next_attempt_at = $2, last_error = $3, bundled_into = CASE WHEN id = $4 OR NOT $5 THEN NULL ELSE $4::bigint END
                         WHERE id = ANY($1::bigint[])`, [idsArr, new Date(now.getTime() + wait).toISOString(), result.error, lead.id, mine.length > 1]);
      } else {
        await db.query(`UPDATE deliveries SET state = 'failed', last_error = $2 WHERE id = ANY($1::bigint[])`, [idsArr, result.error]);
        failed += mine.length;
      }
    }
  }
  return { sent, failed };
}

/** One pass for one person: plan, then send what's due. */
export async function notifyUser(deps: NotifyDeps, userId: number): Promise<{ created: number; canceled: number; sent: number; failed: number }> {
  const s = await loadNotifySettings(deps.db, userId);
  const u = await userTime(deps.db, userId);
  const p = await planUser(deps.db, userId, deps.now(), s, u);
  const d = await dispatchUser(deps, userId, s, u);
  return { ...p, ...d };
}
