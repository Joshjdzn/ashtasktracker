// Phase 7, the assistant by rules (criterion 7): the seven example questions
// are answered from the records, without AI, each listing the records it's
// built from; a question the rules don't know is left for AI (or says so).

import { describe, expect, it } from 'vitest';
import { answer, EXAMPLES, intentOf } from '../shared/intel/ask';
import { NY, mkArea, mkEvent, mkLink, mkPerson, mkProject, mkTask, mkWorld } from './factories';
import { resolve } from '../shared/time/zone';

const NOW = '2026-12-02T14:00:00Z'; // Wednesday 9:00
const TODAY = '2026-12-02';
const at = (d: string, t: string) => resolve(d, t, NY).toISOString();
const sam = mkPerson({ name: 'Sam' }), dana = mkPerson({ name: 'Dana' });
const home = mkArea({ name: 'Home' });
const kitchen = mkProject({ name: 'Kitchen', deadlineDate: '2026-12-04', areaId: home.id });
const dentist = mkEvent({ title: 'Dentist', startAt: at('2026-12-03', '14:00'), endAt: at('2026-12-03', '15:00') });

const tasks = [
  mkTask({ title: 'Pay the water bill', deadlineDate: '2026-11-30' }),
  mkTask({ title: 'Send Sam the photos', deadlineDate: '2026-12-03', people: [{ personId: sam.id, role: 'promised_to' }] }),
  mkTask({ title: 'Roof quote', status: 'waiting', people: [{ personId: dana.id, role: 'waiting_on' }], waitingSince: '2026-11-20T15:00:00Z', expectedBy: '2026-11-30' }),
  mkTask({ title: 'Fill in the forms' }),
  mkTask({ title: 'Return the library books', scheduledDate: '2026-12-03' }),
  mkTask({ title: 'Fix the gutter', areaId: home.id, scheduledDate: '2026-11-25', timesPostponed: 4 }),
  mkTask({ title: 'Order cabinets', projectId: kitchen.id, estimateMin: 1800 }),
  mkTask({ title: 'Plan the week', scheduledDate: TODAY, estimateMin: 60, necessity: 'must' }),
];
const forms = tasks[3]!;
const w = mkWorld({ now: NOW, tasks, people: [sam, dana], areas: [home], projects: [kitchen], events: [dentist], links: [mkLink({ taskId: forms.id, eventId: dentist.id })] });
const labels = (q: string) => answer(w, q)!.items.map((i) => i.label);

describe('the seven questions, from your records', () => {
  it('each example is recognised as its own question', () => {
    for (const x of EXAMPLES) expect(intentOf(x.question), x.question).toBe(x.intent);
    expect(intentOf('What’s the capital of France?')).toBeNull();
    expect(answer(w, 'Write me a poem about Tuesdays')).toBeNull();
  });

  it('most important today: the Today order, with why', () => {
    const a = answer(w, 'What are the most important things I need to do today?')!;
    // overdue; a promise due tomorrow; your must for today; then what's carried over
    expect(a.items.map((i) => i.label)).toEqual(['Pay the water bill', 'Send Sam the photos', 'Plan the week', 'Fix the gutter']);
    expect(a.items[0]!.detail).toBe('Overdue 2 days');
  });

  it('waiting on others, oldest first, with how long and when it was expected', () => {
    const a = answer(w, 'What responsibilities am I waiting on other people to complete?')!;
    expect(a.items).toEqual([expect.objectContaining({ label: 'Roof quote', detail: 'Dana · 12 days · was expected Mon, Nov 30' })]);
    expect(a.text).toBe('You’re waiting on 1 thing, 1 past when it was expected. Oldest first:');
  });

  it('waiting on others at 1 AM: something handed off after midnight is from the day you’re finishing, not tomorrow', () => {
    // 01:00 on Thursday in New York is still Wednesday's list (the day rolls over at 04:00)
    const late = mkWorld({ now: at('2026-12-03', '01:00'), people: [dana],
      tasks: [mkTask({ title: 'Deposit back', status: 'waiting', people: [{ personId: dana.id, role: 'waiting_on' }], waitingSince: at('2026-12-03', '00:30') })] });
    expect(late.day.today).toBe(TODAY);
    expect(answer(late, 'What am I waiting on other people for?')!.items[0]!.detail).toBe('Dana · 0 days');
  });

  it('promised this week', () => {
    expect(labels('What have I promised people this week?')).toEqual(['Send Sam the photos']);
  });

  it('projects falling behind: health rules and time before the deadline', () => {
    const a = answer(w, 'Which projects are falling behind?')!;
    expect(a.items).toEqual([expect.objectContaining({ type: 'project', label: 'Kitchen' })]);
    expect(a.items[0]!.detail).toMatch(/short of the time it needs before its deadline/);
  });

  it('prepare for tomorrow: the appointment, its preparation, what’s due or planned', () => {
    expect(labels('What should I prepare for tomorrow?')).toEqual(['Dentist', 'Fill in the forms', 'Send Sam the photos', 'Return the library books']);
  });

  it('time this week, from your hours and what’s planned', () => {
    const a = answer(w, 'How much available time do I have this week?')!;
    expect(a.text).toMatch(/^From now to Sun: \d+ h.* open in your hours, .* already planned or estimated, so about .* free\./);
  });

  it('neglected household things: the Home area’s overdue, carried-over and often-moved tasks', () => {
    const a = answer(w, 'What household responsibilities have I been neglecting?')!;
    expect(a.items.map((i) => [i.type, i.label])).toEqual([['task', 'Fix the gutter'], ['area', 'Home hasn’t had attention in a while']]);
    expect(a.items[0]!.detail).toBe('moved 4 times');
    expect(a.text).toMatch(/^In Home: 1 task overdue, carried over or moved again and again, and 1 suggestion\./);
  });
});
