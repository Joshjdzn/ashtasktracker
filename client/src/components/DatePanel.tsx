// Picking a date (and maybe a time): the common answers are one tap (Today,
// Tomorrow, This weekend, Next week), anything else can be typed the way you'd
// say it ("fri 3pm", "dec 12", "in 2 weeks"), or picked from the calendar.

import { useMemo, useState } from 'react';
import { CalendarDays, Sofa, Sun, Sunrise, X } from 'lucide-react';
import { addDays, weekdayOf } from '../../../shared/time/civil';
import { parseCapture } from '../../../shared/capture/parse';
import { useDay } from '../store/react';
import { dayHeading, timeLabel } from '../format';
import { Button } from './ui';

export interface Picked { date: string; time: string | null }

export function quickDates(today: string, weekStart: number) {
  const wd = weekdayOf(today);
  // on a Saturday or Sunday, "this weekend" is today
  const weekend = wd === 6 || wd === 0 ? today : addDays(today, 6 - wd);
  const nextWeek = addDays(today, ((weekStart - wd + 7) % 7) || 7);
  return { today, tomorrow: addDays(today, 1), weekend, nextWeek };
}

/** Read "fri 3pm" / "next week" / "12/4" as a date, the same way quick add does. */
export function readDate(text: string, day: { today: string; time: string; weekStart: number }): Picked | null {
  const t = text.trim();
  if (!t) return null;
  const ctx = { today: day.today, now: day.time, weekStart: day.weekStart, projects: [], areas: [], people: [] };
  const p = parseCapture(`on ${t}`, ctx);
  const w = p.scheduled ?? p.deadline ?? p.available;
  return w ? { date: w.date, time: w.time } : null;
}

export function DatePanel({ value, onPick, onClear, kind, withTime = true }: {
  value: Picked | null; onPick: (v: Picked) => void; onClear?: () => void; kind: 'scheduled' | 'deadline' | 'available'; withTime?: boolean;
}) {
  const day = useDay();
  const q = useMemo(() => quickDates(day.today, day.weekStart), [day.today, day.weekStart]);
  const [text, setText] = useState('');
  const read = useMemo(() => readDate(text, day), [text, day]);
  const [time, setTime] = useState(value?.time ?? '');
  const keepTime = (date: string): Picked => ({ date, time: withTime && time ? time : null });

  return (
    <div className="date-panel">
      <input
        className="input" placeholder={kind === 'deadline' ? 'Due… try “fri 5pm”' : kind === 'available' ? 'From… try “dec 20”' : 'When… try “tomorrow 3pm”'}
        aria-label="Type a date" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && read) { e.preventDefault(); onPick(read); } }}
      />
      {text.trim() && <div className={`date-read ${read ? '' : 'none'}`}>{read ? `${dayHeading(read.date, day.today)}${read.time ? ` at ${timeLabel(read.time)}` : ''} — press Enter` : 'Not a date I know yet. Try “fri”, “dec 12” or “in 3 days”.'}</div>}
      <div className="quick-dates">
        <button className="qd" onClick={() => onPick(keepTime(q.today))}><Sun aria-hidden />Today</button>
        <button className="qd" onClick={() => onPick(keepTime(q.tomorrow))}><Sunrise aria-hidden />Tomorrow</button>
        <button className="qd" onClick={() => onPick(keepTime(q.weekend))}><Sofa aria-hidden />This weekend</button>
        <button className="qd" onClick={() => onPick(keepTime(q.nextWeek))}><CalendarDays aria-hidden />Next week</button>
      </div>
      <div className="date-exact">
        <label className="sr-only" htmlFor={`dp-${kind}`}>Date</label>
        <input id={`dp-${kind}`} type="date" className="input" value={value?.date ?? ''} onChange={(e) => { if (e.target.value) onPick(keepTime(e.target.value)); }} />
        {withTime && (
          <>
            <label className="sr-only" htmlFor={`tp-${kind}`}>Time</label>
            <input id={`tp-${kind}`} type="time" className="input" value={time} step={300}
              onChange={(e) => { setTime(e.target.value); if (value?.date) onPick({ date: value.date, time: e.target.value || null }); }} />
          </>
        )}
      </div>
      {value && onClear && <Button variant="ghost sm" icon={<X aria-hidden />} onClick={onClear}>{kind === 'deadline' ? 'No deadline' : kind === 'available' ? 'Available now' : 'No date'}</Button>}
    </div>
  );
}
