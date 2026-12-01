// Starter templates (plan.md R32): an optional library to begin from. Nothing
// here is in your account until you choose "Add to my templates", which makes
// an ordinary template of your own (yours to change, versioned like any
// other); a project is made only when you then use it. They name no people and
// no custom fields, so nothing of anyone else's is suggested as yours.
//
// Dates are relative to the project's start or its deadline, like any
// template: a trip counts back from the day you leave, an event from the day
// itself, monthly finances run to the month's last day.

import type { TemplatePayloadInput } from './model';

export interface Starter {
  id: string;
  name: string;
  description: string;
  payload: TemplatePayloadInput;
}

const at = (from: 'start' | 'deadline', days: number, months = 0, time: string | null = null) => ({ from, days, months, time });

export const STARTERS: Starter[] = [
  {
    id: 'moving',
    name: 'Moving home',
    description: 'From booking movers to the first week in the new place, counted back from moving day.',
    payload: {
      name: 'Move to {{place}}', outcome: 'Moved in, settled, and the old place handed back.',
      variables: [{ name: 'place', label: 'Where to', default: 'the new place' }],
      deadline: at('start', 0, 2),
      sections: [{ key: 'before', name: 'Weeks before' }, { key: 'pack', name: 'Packing' }, { key: 'day', name: 'Moving day' }, { key: 'after', name: 'Settling in' }],
      items: [
        { key: 'movers', sectionKey: 'before', title: 'Book the movers or a van', deadline: at('deadline', -42), priority: 'high', estimateMin: 45 },
        { key: 'notice', sectionKey: 'before', title: 'Give notice on the current place', deadline: at('deadline', -30), priority: 'high' },
        { key: 'utilities', sectionKey: 'before', title: 'Set up electricity, internet and water at {{place}}', deadline: at('deadline', -14), checklist: ['Electricity', 'Internet', 'Water', 'Gas'] },
        { key: 'address', sectionKey: 'before', title: 'Change your address', deadline: at('deadline', -7), checklist: ['Bank', 'Employer', 'Doctor', 'Post redirect'] },
        { key: 'declutter', sectionKey: 'pack', title: 'Sort what to sell, give away or bin', scheduled: at('deadline', -35), estimateMin: 180 },
        { key: 'boxes', sectionKey: 'pack', title: 'Get boxes and tape', scheduled: at('deadline', -21) },
        { key: 'packing', sectionKey: 'pack', title: 'Pack room by room', start: at('deadline', -14), end: at('deadline', -2), dependsOn: ['boxes'] },
        { key: 'essentials', sectionKey: 'pack', title: 'Pack a first-night box', scheduled: at('deadline', -1), checklist: ['Bedding', 'Toiletries', 'Chargers', 'Kettle and mugs'] },
        { key: 'moved', sectionKey: 'day', kind: 'milestone', title: 'Moving day', deadline: at('deadline', 0), dependsOn: ['packing'] },
        { key: 'meters', sectionKey: 'day', title: 'Take meter readings at both places', scheduled: at('deadline', 0) },
        { key: 'keys', sectionKey: 'after', title: 'Hand back the old keys', deadline: at('deadline', 3) },
        { key: 'unpack', sectionKey: 'after', title: 'Unpack the kitchen and bedroom', scheduled: at('deadline', 1), dependsOn: ['moved'] },
        { key: 'deposit', sectionKey: 'after', title: 'Chase the deposit', scheduled: at('deadline', 14), optional: true },
      ],
    },
  },
  {
    id: 'room',
    name: 'Set up a room or studio',
    description: 'Measure, plan, order, build and finish a room, office or studio.',
    payload: {
      name: 'Set up the {{room}}', outcome: 'The {{room}} is ready to use.',
      variables: [{ name: 'room', label: 'Which room', default: 'studio' }],
      deadline: at('start', 0, 1),
      sections: [{ key: 'plan', name: 'Plan' }, { key: 'build', name: 'Build' }, { key: 'finish', name: 'Finish' }],
      items: [
        { key: 'measure', sectionKey: 'plan', title: 'Measure the {{room}}', scheduled: at('start', 0), estimateMin: 30 },
        { key: 'layout', sectionKey: 'plan', title: 'Sketch the layout', scheduled: at('start', 2), dependsOn: ['measure'] },
        { key: 'budget', sectionKey: 'plan', title: 'Set a budget', scheduled: at('start', 2) },
        { key: 'order', sectionKey: 'plan', title: 'Order furniture and equipment', deadline: at('start', 7), dependsOn: ['layout', 'budget'], priority: 'high' },
        { key: 'clear', sectionKey: 'build', title: 'Clear and clean the room', scheduled: at('start', 10) },
        { key: 'install', sectionKey: 'build', title: 'Assemble and install', start: at('start', 14), end: at('start', 17), dependsOn: ['order', 'clear'] },
        { key: 'power', sectionKey: 'build', title: 'Sort power, lighting and cables', scheduled: at('start', 18), dependsOn: ['install'] },
        { key: 'ready', sectionKey: 'finish', kind: 'milestone', title: 'The {{room}} is ready', deadline: at('deadline', 0), dependsOn: ['power'] },
        { key: 'extras', sectionKey: 'finish', title: 'Finishing touches', scheduled: at('deadline', -3), optional: true },
      ],
    },
  },
  {
    id: 'travel',
    name: 'A trip',
    description: 'Documents, bookings and packing, counted back from the day you leave.',
    payload: {
      name: 'Trip to {{destination}}', outcome: 'Everything booked and packed before you leave.',
      variables: [{ name: 'destination', label: 'Destination', default: '' }],
      deadline: at('start', 0, 1),
      sections: [{ key: 'book', name: 'Book' }, { key: 'prepare', name: 'Prepare' }],
      items: [
        { key: 'passport', sectionKey: 'book', title: 'Check passport and visa for {{destination}}', deadline: at('deadline', -28), priority: 'high' },
        { key: 'travel', sectionKey: 'book', title: 'Book flights or trains', deadline: at('deadline', -21), priority: 'high', estimateMin: 45 },
        { key: 'stay', sectionKey: 'book', title: 'Book somewhere to stay', deadline: at('deadline', -21), estimateMin: 45 },
        { key: 'insurance', sectionKey: 'book', title: 'Travel insurance', deadline: at('deadline', -14), optional: true },
        { key: 'plans', sectionKey: 'prepare', title: 'Plan the days', scheduled: at('deadline', -7), optional: true },
        { key: 'home', sectionKey: 'prepare', title: 'Arrange the house while you’re away', deadline: at('deadline', -3), checklist: ['Plants', 'Post', 'Bins'] },
        { key: 'checkin', sectionKey: 'prepare', title: 'Check in online', scheduled: at('deadline', -1), dependsOn: ['travel'] },
        { key: 'pack', sectionKey: 'prepare', title: 'Pack', scheduled: at('deadline', -1, 0, '19:00'), checklist: ['Passport', 'Chargers', 'Medication', 'Cards and some cash'] },
        { key: 'leave', kind: 'milestone', title: 'Leave for {{destination}}', deadline: at('deadline', 0), dependsOn: ['pack', 'checkin'] },
      ],
    },
  },
  {
    id: 'finances',
    name: 'Monthly finances',
    description: 'Statements, reconciling, bills and next month’s budget; it suits a routine that makes one each month.',
    payload: {
      name: 'Finances: {{month}} {{year}}', outcome: 'The books for {{month}} closed.',
      deadline: at('start', -1, 1),
      sections: [{ key: 'gather', name: 'Gather' }, { key: 'close', name: 'Close' }],
      items: [
        { key: 'statements', sectionKey: 'gather', title: 'Download the statements', scheduled: at('start', 2), estimateMin: 15 },
        { key: 'bills', sectionKey: 'gather', title: 'Check this month’s bills are paid', deadline: at('start', 7) },
        { key: 'reconcile', sectionKey: 'close', title: 'Reconcile the accounts', deadline: at('deadline', -3), dependsOn: ['statements'], estimateMin: 60, priority: 'high' },
        { key: 'savings', sectionKey: 'close', title: 'Move money to savings', deadline: at('deadline', -2), optional: true },
        { key: 'budget', sectionKey: 'close', title: 'Set next month’s budget', deadline: at('deadline', 0), dependsOn: ['reconcile'], estimateMin: 30 },
        { key: 'closed', kind: 'milestone', title: 'Books closed', deadline: at('deadline', 0), dependsOn: ['budget'] },
      ],
    },
  },
  {
    id: 'annual-admin',
    name: 'Annual admin',
    description: 'The once-a-year paperwork: renewals, tax papers, subscriptions and check-ups.',
    payload: {
      name: 'Annual admin {{year}}', outcome: 'This year’s renewals and paperwork done.',
      deadline: at('start', 0, 2),
      sections: [{ key: 'money', name: 'Money and tax' }, { key: 'renew', name: 'Renewals' }, { key: 'health', name: 'Health' }],
      items: [
        { key: 'tax', sectionKey: 'money', title: 'Gather tax documents', deadline: at('start', 21), checklist: ['Income statements', 'Receipts', 'Pension and savings'] },
        { key: 'subs', sectionKey: 'money', title: 'Review subscriptions and cancel what you don’t use', scheduled: at('start', 7), estimateMin: 30 },
        { key: 'insurance', sectionKey: 'renew', title: 'Review home and car insurance before renewal', deadline: at('start', 30) },
        { key: 'documents', sectionKey: 'renew', title: 'Check passports, licences and cards for expiry', scheduled: at('start', 3) },
        { key: 'backups', sectionKey: 'renew', title: 'Check your backups and passwords', scheduled: at('start', 14), optional: true },
        { key: 'doctor', sectionKey: 'health', title: 'Book a check-up', deadline: at('deadline', -14), optional: true },
        { key: 'dentist', sectionKey: 'health', title: 'Book the dentist', deadline: at('deadline', -14), optional: true },
      ],
    },
  },
  {
    id: 'home-maintenance',
    name: 'Home maintenance',
    description: 'A seasonal round of the jobs that keep a home in order; it suits a routine every three months.',
    payload: {
      name: 'Home maintenance: {{month}}', outcome: 'This season’s checks done.',
      deadline: at('start', 0, 1),
      items: [
        { key: 'alarms', title: 'Test the smoke and CO alarms', scheduled: at('start', 0), estimateMin: 10 },
        { key: 'filters', title: 'Change or clean the filters', scheduled: at('start', 3), checklist: ['Extractor hood', 'Vacuum', 'Air or heating'] },
        { key: 'leaks', title: 'Check under sinks for leaks', scheduled: at('start', 3), estimateMin: 15 },
        { key: 'gutters', title: 'Clear the gutters and drains', scheduled: at('start', 10), optional: true },
        { key: 'boiler', title: 'Book the boiler or heating service', deadline: at('deadline', -7), optional: true },
        { key: 'outside', title: 'Walk round outside: roof, windows, fences', scheduled: at('start', 14), optional: true },
      ],
    },
  },
  {
    id: 'event',
    name: 'An event',
    description: 'A party, a gathering or a celebration, counted back from the day and with thank-yous after.',
    payload: {
      name: '{{event}}', outcome: 'A good day, and everyone thanked.',
      variables: [{ name: 'event', label: 'The event', default: 'The party' }],
      deadline: at('start', 0, 1),
      sections: [{ key: 'plan', name: 'Plan' }, { key: 'week', name: 'The week before' }, { key: 'after', name: 'After' }],
      items: [
        { key: 'guests', sectionKey: 'plan', title: 'Make the guest list', scheduled: at('deadline', -35) },
        { key: 'venue', sectionKey: 'plan', title: 'Book the venue', deadline: at('deadline', -28), priority: 'high' },
        { key: 'invites', sectionKey: 'plan', title: 'Send the invitations', deadline: at('deadline', -28), dependsOn: ['guests', 'venue'] },
        { key: 'food', sectionKey: 'plan', title: 'Sort food and drink', deadline: at('deadline', -10) },
        { key: 'numbers', sectionKey: 'week', title: 'Confirm numbers', deadline: at('deadline', -5), dependsOn: ['invites'] },
        { key: 'shop', sectionKey: 'week', title: 'Do the shopping', scheduled: at('deadline', -2) },
        { key: 'setup', sectionKey: 'week', title: 'Set up', scheduled: at('deadline', -1) },
        { key: 'day', kind: 'milestone', title: 'The day', deadline: at('deadline', 0) },
        { key: 'thanks', sectionKey: 'after', title: 'Send thank-yous', scheduled: at('deadline', 2), dependsOn: ['day'] },
      ],
    },
  },
  {
    id: 'general',
    name: 'A general project',
    description: 'A simple shape for anything: what done looks like, the steps, and a wrap-up.',
    payload: {
      name: 'New project', outcome: '',
      sections: [{ key: 'plan', name: 'Plan' }, { key: 'do', name: 'Do' }, { key: 'wrap', name: 'Wrap up' }],
      items: [
        { key: 'done', sectionKey: 'plan', title: 'Write down what done looks like', scheduled: at('start', 0), estimateMin: 15 },
        { key: 'steps', sectionKey: 'plan', title: 'List the steps', scheduled: at('start', 0), dependsOn: ['done'] },
        { key: 'first', sectionKey: 'do', title: 'Do the first step', scheduled: at('start', 1), dependsOn: ['steps'] },
        { key: 'review', sectionKey: 'do', title: 'Check progress', scheduled: at('start', 7), optional: true },
        { key: 'lessons', sectionKey: 'wrap', title: 'Note what you’d do differently', optional: true },
      ],
    },
  },
];
