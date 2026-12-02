// A held-out capture batch (R41, Phase 8): 30 messages written on 2 December
// 2026, with what a careful reader would take from each, *before* the rules
// were run on them. They're scored as they are and **never tuned on**: once
// the rules are changed because of anything in here, this batch is no longer
// held out, and a new one has to be written (docs/plan.md R41).
//
// Written by the same author as the rules (not an independent person), which
// is a limit: the messages may share the author's habits. Your own samples
// (Capture → Keep as a test sample) are the better test.
//
// The same day and people as the evaluation set (capture-eval.ts): Wednesday
// 2 December 2026, 9:00; Sam Lee, Sam Ortiz, Priya Shah, Dana Whitfield, Ken
// Moss, Mum; projects Kitchen and Garage clear-out; open tasks Renew passport,
// Call the bank, Book the car service.

import type { EvalCase } from './capture-eval';

export const HELD_OUT_3: EvalCase[] = [
  { name: 'text: a request, and their promise', text: 'Priya: Hey! Could you pick up the cake for Saturday? I’ll sort the balloons.', expect: [
    { kind: 'request', words: ['cake'], person: 'Priya Shah', role: 'requester' },
    { kind: 'waiting', words: ['balloons'], person: 'Priya Shah', role: 'waiting_on' },
  ] },
  { name: 'note: two things to do', text: 'Ring the dentist to move my appointment. Order new filters for the hoover.', expect: [
    { kind: 'task', words: ['dentist'] },
    { kind: 'task', words: ['filters'] },
  ] },
  { name: 'email: their promise with a day', text: `From: Ken Moss <ken@example.com>
Subject: Quote

Hi Alex, I'll have the quote for the kitchen worktops to you by Monday.
Ken`, expect: [{ kind: 'waiting', words: ['quote'], person: 'Ken Moss', role: 'waiting_on', deadline: '2026-12-07' }] },
  { name: 'chat: my promise to Mum', text: `Mum: Don't forget Gran's birthday on the 14th!
Me: I won't, I'll send a card this week.`, expect: [{ kind: 'promise', words: ['card'], person: 'Mum', role: 'promised_to' }] },
  { name: 'note: an appointment with a date and time', text: 'Dentist appointment Thursday 10 December at 2:30pm', expect: [
    { kind: 'appointment', words: ['dentist'], appointment: { date: '2026-12-10', time: '14:30' } },
  ] },
  { name: 'email: a request for me, and one for someone else', text: `From: Dana Whitfield
Can you and Sam Lee review the draft contract by the 10th? Sam, can you also check the numbers?`, expect: [
    { kind: 'request', words: ['contract'], person: 'Dana Whitfield', role: 'requester', deadline: '2026-12-10' },
  ] },
  { name: 'note: something I handed off', text: 'I asked Sam Ortiz to fix the gate latch; he said he’d do it at the weekend.', expect: [
    { kind: 'delegated', words: ['gate'], person: 'Sam Ortiz', role: 'responsible' },
  ] },
  { name: 'chat: nothing to do', text: `lol that's hilarious 😂
see you all later
ok`, expect: [] },
  { name: 'note: a weekly routine', text: 'Every Monday: put the recycling out', expect: [{ kind: 'routine', words: ['recycling'] }] },
  { name: 'note: a bill with a date', text: 'Reminder: pay the electricity bill before 15 December', expect: [
    { kind: 'task', words: ['electricity'], deadline: '2026-12-15' },
  ] },
  { name: 'email: an old request in the quoted reply', text: `Hi Alex,
Thanks, that's great.

> On Tue, Ken Moss wrote:
> Can you send me the floor plan?`, expect: [] },
  { name: 'note: someone else will send something', text: 'Priya will send the photos tomorrow.', expect: [
    { kind: 'waiting', words: ['photos'], person: 'Priya Shah', role: 'waiting_on' },
  ] },
  { name: 'note: a list, one already on my list', text: `Need to:
- book flights
- renew passport
- buy travel insurance`, expect: [
    { kind: 'task', words: ['flights'] },
    { kind: 'task', words: ['passport'], deselected: true },
    { kind: 'task', words: ['insurance'] },
  ] },
  { name: 'text: call me back', text: 'Can you call me back when you get a chance? — Sam Lee', expect: [
    { kind: 'request', words: ['call'], person: 'Sam Lee', role: 'requester' },
  ] },
  { name: 'note: my promise in the third person', text: 'I promised Ken I’d return his ladder by Friday.', expect: [
    { kind: 'promise', words: ['ladder'], person: 'Ken Moss', role: 'promised_to', deadline: '2026-12-04' },
  ] },
  { name: 'note: a meeting with a day and time', text: 'Meeting with the bank on Monday at 11', expect: [
    { kind: 'appointment', words: ['bank'], appointment: { date: '2026-12-07', time: '11:00' } },
  ] },
  { name: 'text: a request tied to a delivery', text: 'Dana: The skip arrives Friday morning. Please make sure the drive is clear.', expect: [
    { kind: 'request', words: ['drive'], person: 'Dana Whitfield', role: 'requester' },
  ] },
  { name: 'text: thanks only', text: 'Thanks for sorting the boiler!', expect: [] },
  { name: 'text: a plan to confirm', text: 'Sam Ortiz: are we still on for squash Thursday 7pm?', expect: [
    { kind: 'appointment', words: ['squash'], appointment: { date: '2026-12-03', time: '19:00' } },
    { kind: 'request', words: ['squash'], person: 'Sam Ortiz', role: 'requester' },
  ] },
  { name: 'note: an every-other-day routine', text: 'Water the plants every other day while the Moss family is away', expect: [
    { kind: 'routine', words: ['plants'] },
  ] },
  { name: 'email: pay it today', text: `From: Priya Shah
Subject: Invoice

Alex, the invoice is overdue — please pay it today.`, expect: [
    { kind: 'request', words: ['invoice'], person: 'Priya Shah', role: 'requester', deadline: '2026-12-02' },
  ] },
  { name: 'note: a date next year', text: 'Don’t forget: car MOT due 20 January', expect: [{ kind: 'task', words: ['mot'], deadline: '2027-01-20' }] },
  { name: 'note: money owed to me', text: 'Sam Lee owes me £40 for the concert tickets', expect: [
    { kind: 'waiting', words: ['concert'], person: 'Sam Lee', role: 'waiting_on' },
  ] },
  { name: 'text: a vague wish', text: 'Let’s catch up sometime!', expect: [] },
  { name: 'note: book ahead of an occasion', text: 'Book a table for Mum’s birthday dinner on Sunday', expect: [{ kind: 'task', words: ['table'] }] },
  { name: 'note: my promise to the group', text: 'I’ll draft the agenda and send it round by Wednesday next week — Alex', expect: [
    { kind: 'promise', words: ['agenda'], deadline: '2026-12-09' },
  ] },
  { name: 'text: their delivery', text: 'Ken: I’ve ordered the tiles, they’ll be here on the 9th.', expect: [
    { kind: 'waiting', words: ['tiles'], person: 'Ken Moss', role: 'waiting_on' },
  ] },
  { name: 'note: tonight', text: 'Take the bins out tonight', expect: [{ kind: 'task', words: ['bins'] }] },
  { name: 'text: a request to the group', text: 'Could you two sort out who’s driving on Saturday? — Dana', expect: [
    { kind: 'request', words: ['driving'], person: 'Dana Whitfield', role: 'requester' },
  ] },
  { name: 'note: cancel before it renews', text: 'Note: gym membership renews automatically on 1 Jan, cancel before then if not using it', expect: [
    { kind: 'task', words: ['gym'] },
  ] },
];
