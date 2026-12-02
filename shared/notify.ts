// Notifications, as both sides see them: what kinds there are, where each can
// go, your settings (with sensible defaults), the choices on a task or routine,
// and quiet hours. The server plans and sends (server/notify/); the device shows
// the bell, the history and the settings.

import { z } from 'zod';
import { isWallTime } from './time/civil';

export const NOTIFY_CHANNELS = ['bell', 'push', 'discord'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];
export const CHANNEL_NAME: Record<NotifyChannel, string> = { bell: 'In the app', push: 'Push (this and your other devices)', discord: 'Discord' };

export const NOTIFY_CATEGORIES = ['reminder', 'routine', 'follow_up', 'agenda', 'review', 'suggestion', 'system'] as const;
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number] | 'escalation' | 'snooze';
export const CATEGORY_NAME: Record<(typeof NOTIFY_CATEGORIES)[number], string> = {
  reminder: 'Task reminders', routine: 'Routines (grouped by session)', follow_up: 'Follow-ups', agenda: 'Morning agenda', review: 'Evening review', suggestion: 'Urgent suggestions (one a day at most)', system: 'Problems and notices',
};

const hhmm = z.string().refine(isWallTime, 'Use a time like 07:30.');
const chans = z.array(z.enum(NOTIFY_CHANNELS)).max(3);

export const NotifySettingsSchema = z.object({
  /** where each kind goes (the bell always keeps a copy) */
  channels: z.object({ reminder: chans, routine: chans, follow_up: chans, agenda: chans, review: chans, suggestion: chans, system: chans }),
  quiet: z.object({ on: z.boolean(), start: hhmm, end: hhmm }),
  /** several due within this many minutes arrive as one message (0: never bundle) */
  bundleMin: z.union([z.literal(0), z.literal(5), z.literal(15)]),
  /** defaults for a task without its own reminders */
  task: z.object({ atTime: z.boolean(), deadlineLeadMin: z.number().int().min(0).max(10080).nullable() }),
  /** defaults for a routine without its own: at the start of each timed session */
  routine: z.object({ atWindowStart: z.boolean() }),
  agenda: z.object({ on: z.boolean(), at: hhmm }),
  review: z.object({ on: z.boolean(), at: hhmm }),
  /** urgent suggestions still open by then (an overdue promise, preparation for an appointment, too little time before a deadline): one notice a day at most */
  suggestions: z.object({ on: z.boolean(), at: hhmm }),
  /** for tasks and routines you mark "escalate": if it's still not done after this long, once more by these */
  escalate: z.object({ afterMin: z.number().int().min(5).max(1440), to: z.array(z.enum(['push', 'discord'])).min(1).max(2) }),
  /** a reminder more than this late (the server was down) isn't sent; it's kept in the history */
  staleMin: z.number().int().min(10).max(1440),
});
export type NotifySettings = z.infer<typeof NotifySettingsSchema>;

export const DEFAULT_NOTIFY: NotifySettings = {
  channels: { reminder: ['bell', 'push'], routine: ['bell', 'push'], follow_up: ['bell', 'push'], agenda: ['bell', 'push'], review: ['bell', 'push'], suggestion: ['bell'], system: ['bell', 'push', 'discord'] },
  quiet: { on: true, start: '22:30', end: '07:00' },
  bundleMin: 5,
  task: { atTime: true, deadlineLeadMin: 60 },
  routine: { atWindowStart: true },
  agenda: { on: true, at: '07:30' },
  review: { on: true, at: '21:00' },
  suggestions: { on: true, at: '13:00' },
  escalate: { afterMin: 30, to: ['discord'] },
  staleMin: 120,
};

/**
 * A reminder on a task (before or after one of its times, or at a moment) or a routine (its window,
 * or 'day': a number of days before its date at a time of day, for important dates: "a week before
 * at 9 AM" is offsetMin -7 × 1440 + 540; see dayReminder).
 */
export const REMINDER_ANCHORS = ['scheduled', 'deadline', 'follow_up', 'absolute', 'window_start', 'window_end', 'day'] as const;
export const ReminderSchema = z.object({
  anchor: z.enum(REMINDER_ANCHORS),
  /** minutes after the anchor (negative: before) */
  offsetMin: z.number().int().min(-43200).max(1440),
  /** for 'absolute' */
  at: z.iso.datetime().nullable().optional(),
}).refine((r) => (r.anchor === 'absolute') === !!r.at, 'A reminder at a set moment needs that moment.');
export type Reminder = z.infer<typeof ReminderSchema>;

/** On a task or routine: follow your defaults, choose its own reminders, or none. */
export const ItemNotifySchema = z.object({
  mode: z.enum(['default', 'custom', 'off']),
  reminders: z.array(ReminderSchema).max(5),
  escalate: z.boolean(),
});
export type ItemNotify = z.infer<typeof ItemNotifySchema>;
export const DEFAULT_ITEM_NOTIFY: ItemNotify = { mode: 'default', reminders: [], escalate: false };

const minutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number) as [number, number]; return h * 60 + m; };

/** Is this wall time inside quiet hours (which may cross midnight)? */
export function inQuietHours(time: string, q: NotifySettings['quiet']): boolean {
  if (!q.on || q.start === q.end) return false;
  const t = minutes(time), s = minutes(q.start), e = minutes(q.end);
  return s < e ? t >= s && t < e : t >= s || t < e;
}

/** A 'day' reminder: days before the date (0: that day) and the time of day. */
export function dayReminder(offsetMin: number): { daysBefore: number; time: string } {
  const days = Math.floor(offsetMin / 1440);
  const m = offsetMin - days * 1440;
  return { daysBefore: -days, time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` };
}
export const dayOffset = (daysBefore: number, time: string) => { const [h, m] = time.split(':').map(Number) as [number, number]; return -daysBefore * 1440 + h * 60 + m; };

/** "10 min before", "at the time", "1 h after", "1 day before" */
export function offsetText(min: number): string {
  if (min === 0) return 'at the time';
  const a = Math.abs(min);
  const amount = a % 1440 === 0 ? `${a / 1440} ${a === 1440 ? 'day' : 'days'}` : a % 60 === 0 ? `${a / 60} h` : `${a} min`;
  return `${amount} ${min < 0 ? 'before' : 'after'}`;
}

/** One line of the notification history: what it was, and what happened on each channel. */
export interface DeliveryView { channel: NotifyChannel; target: string; state: 'pending' | 'sending' | 'sent' | 'failed' | 'gone' | 'held' | 'skipped'; error: string | null; at: string | null; attempts: number }
export interface NotificationView {
  id: number; category: NotifyCategory; title: string; body: string; link: string; fireAt: string;
  state: 'pending' | 'sent' | 'canceled' | 'stale' | 'failed'; note: string | null; readAt: string | null; actedAt: string | null;
  subjectIds: number[]; deliveries: DeliveryView[];
}
