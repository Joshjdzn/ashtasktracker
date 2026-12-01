// How the calendar reads: a link's timing in words ("2 days before",
// "30 min before it starts", "1 h after it ends", "the next day at 9 AM"),
// the quick choices for a task tied to an appointment, and an item's time.

import { addDays, type CivilDate } from '../../../shared/time/civil';
import { civilOf } from '../../../shared/time/zone';
import type { LinkFieldsInput, LinkOffset, TaskLink } from '../../../shared/calendar/model';
import type { CalItem } from '../../../shared/calendar/view';
import { dayLabel, minutesLabel, timeLabel } from '../format';

const span = (min: number) => (min % 1440 === 0 ? `${min / 1440} day${min === 1440 ? '' : 's'}` : minutesLabel(min));

/** "2 days before", "30 min before it starts", "1 h after it ends", "the next day at 9 AM", "the same day". */
export function offsetText(offset: LinkOffset, anchor: 'start' | 'end'): string {
  if (offset.kind === 'none') return 'not timed by it';
  if (offset.kind === 'elapsed') {
    if (offset.minutes === 0) return anchor === 'start' ? 'when it starts' : 'when it ends';
    const side = offset.minutes < 0 ? 'before' : 'after';
    const edge = (anchor === 'start' && side === 'before') || (anchor === 'end' && side === 'after') ? '' : anchor === 'start' ? ' it starts' : ' it ends';
    return `${span(Math.abs(offset.minutes))} ${side}${edge}`;
  }
  const at = offset.time ? ` at ${timeLabel(offset.time)}` : '';
  const d = offset.days;
  if (d === 0) return `the same day${at}`;
  if (d === 1) return `the next day${at}`;
  if (d === -1) return `the day before${at}`;
  return `${Math.abs(d)} days ${d < 0 ? 'before' : 'after'}${at}`;
}

const DATE_WORDS: Record<TaskLink['moves'][number], string> = { scheduled: 'planned for', deadline: 'due', available: 'available from' };

/** "Due 2 days before", "Planned for 30 min before". */
export function linkText(l: Pick<TaskLink, 'offset' | 'anchor' | 'moves'>): string {
  if (l.offset.kind === 'none' || !l.moves.length) return 'Tied to it (its dates are yours to set)';
  const what = l.moves.map((m) => DATE_WORDS[m]).join(' and ');
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} ${offsetText(l.offset, l.anchor)}`;
}

export const RELATION_LABEL: Record<TaskLink['relation'], string> = { prep: 'Before it', followup: 'After it', during: 'During it', related: 'Related' };
export const ON_MOVE_LABEL: Record<TaskLink['onMove'], string> = { ask: 'Ask me first', auto: 'Move it too', never: 'Leave it where it is' };
export const ON_CANCEL_LABEL: Record<TaskLink['onCancel'], string> = { ask: 'Ask me', cancel: 'Cancel the task', keep: 'Keep the task', unlink: 'Keep it, untied' };

/** The quick choices for a task for an appointment (from the brief: documents two days before, leave 30 minutes before, follow up an hour after, review the next day). */
export const LINK_PRESETS: { id: string; label: string; example: string; fields: LinkFieldsInput }[] = [
  { id: 'prep2d', label: '2 days before', example: 'Prepare the documents', fields: { relation: 'prep', anchor: 'start', offset: { kind: 'local', days: -2, time: null }, moves: ['deadline'], onMove: 'ask', onCancel: 'ask' } },
  { id: 'leave30', label: '30 min before', example: 'Leave for it', fields: { relation: 'prep', anchor: 'start', offset: { kind: 'elapsed', minutes: -30 }, moves: ['scheduled'], onMove: 'ask', onCancel: 'ask' } },
  { id: 'follow1h', label: '1 h after it ends', example: 'Follow up', fields: { relation: 'followup', anchor: 'end', offset: { kind: 'elapsed', minutes: 60 }, moves: ['scheduled'], onMove: 'ask', onCancel: 'ask' } },
  { id: 'review1d', label: 'The next day', example: 'Review how it went', fields: { relation: 'followup', anchor: 'end', offset: { kind: 'local', days: 1, time: null }, moves: ['scheduled'], onMove: 'ask', onCancel: 'ask' } },
];

/** "9 AM – 10:30 AM", "9 AM" (a mark), "All day", "Mar 9 – Mar 11". */
export function itemWhen(it: CalItem, zone: string, today: CivilDate): string {
  if (it.allDay) {
    const last = it.endDate && it.startDate && it.endDate > it.startDate ? lastDay(it.endDate) : it.startDate!;
    return last === it.startDate ? 'All day' : `${dayLabel(it.startDate!, today)} – ${dayLabel(last, today)}`;
  }
  const s = civilOf(new Date(it.start!), zone);
  if (it.noLength || it.start === it.end) return timeLabel(s.time);
  const e = civilOf(new Date(it.end!), zone);
  return e.date === s.date ? `${timeLabel(s.time)} – ${timeLabel(e.time)}` : `${timeLabel(s.time)} – ${dayLabel(e.date, today)} ${timeLabel(e.time)}`;
}
const lastDay = (endExclusive: CivilDate) => addDays(endExclusive, -1);
