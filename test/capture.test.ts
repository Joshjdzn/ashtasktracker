// The capture parser against realistic personal phrases (docs/plan.md Phase 1 #2).
// Today is Tuesday 12/1/2026, 10:00; weeks start on Monday.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { type CaptureContext, type ParsedCapture, parseCapture } from '../shared/capture/parse';
import { parseBulk, splitLines } from '../shared/capture/bulk';

const ctx: CaptureContext = {
  today: '2026-12-01', now: '10:00', weekStart: 1,
  projects: [{ id: 1, name: 'Move apartment' }, { id: 2, name: 'Car' }, { id: 3, name: 'Wardrobe' }],
  areas: [{ id: 1, name: 'Home' }, { id: 2, name: 'Health' }, { id: 3, name: 'Finances' }],
  people: [{ id: 1, name: 'Mom' }, { id: 2, name: 'Sam' }, { id: 3, name: 'Sam Lee' }, { id: 4, name: 'Dana' }],
};

type Expect = Partial<Omit<ParsedCapture, 'tokens' | 'project' | 'area' | 'people'>> & {
  project?: string | [string, number | null]; area?: string | [string, number | null]; people?: [string, string][];
};
const DATE_KEYS = ['scheduled', 'deadline', 'available', 'followUp'] as const;

function check(input: string, exp: Expect) {
  const p = parseCapture(input, ctx);
  expect(p.title, `title of "${input}"`).toBe(exp.title);
  for (const k of DATE_KEYS) expect(p[k], `${k} of "${input}"`).toEqual(exp[k]);
  if (exp.tags) expect(p.tags).toEqual(exp.tags); else expect(p.tags, `tags of "${input}"`).toEqual([]);
  if (exp.project !== undefined) expect([p.project?.name, p.project?.id]).toEqual(Array.isArray(exp.project) ? exp.project : [exp.project, expect.anything()]);
  else expect(p.project).toBeUndefined();
  if (exp.area !== undefined) expect([p.area?.name, p.area?.id]).toEqual(Array.isArray(exp.area) ? exp.area : [exp.area, expect.anything()]);
  if (exp.people) expect(p.people.map((x) => [x.name, x.role])).toEqual(exp.people); else expect(p.people).toEqual([]);
  for (const k of ['priority', 'necessity', 'channel', 'estimateMin', 'durationMin', 'someday', 'waiting'] as const) expect(p[k], `${k} of "${input}"`).toEqual(exp[k]);
}
const at = (date: string, time: string | null = null) => ({ date, time });

const CASES: [string, Expect][] = [
  // moving into an apartment
  ['Sign the lease by fri 5pm +move !high', { title: 'Sign the lease', deadline: at('2026-12-04', '17:00'), project: ['Move apartment', 1], priority: 'high' }],
  ['Book movers +move after 12/5', { title: 'Book movers', available: at('2026-12-05'), project: ['Move apartment', 1] }],
  ['Pack kitchen boxes this weekend +move #packing ~2h', { title: 'Pack kitchen boxes', scheduled: at('2026-12-05'), project: ['Move apartment', 1], tags: ['packing'], estimateMin: 120 }],
  ['Change address at the post office +move', { title: 'Change address at the post office', project: ['Move apartment', 1] }],
  ['Cancel the old internet by 12/15 +move', { title: 'Cancel the old internet', deadline: at('2026-12-15'), project: ['Move apartment', 1] }],
  ['Return the old keys to @Landlord by dec 31', { title: 'Return the old keys to Landlord', deadline: at('2026-12-31'), people: [['Landlord', 'involved']] }],
  ['Ask @Sam to help carry the sofa next saturday', { title: 'Ask Sam to help carry the sofa', scheduled: at('2026-12-12'), people: [['Sam', 'responsible']] }],
  ['Measure the bedroom for the wardrobe tomorrow morning', { title: 'Measure the bedroom for the wardrobe', scheduled: at('2026-12-02', '09:00') }],
  ['+Move apartment unpack books', { title: 'Unpack books', project: ['Move apartment', 1] }],
  ['Pack books +"Move apartment"', { title: 'Pack books', project: ['Move apartment', 1] }],
  ['Clean +garden shed', { title: 'Clean shed', project: ['garden', null] }],
  ['Get renter’s insurance before the 15th +move ~30m', { title: 'Get renter’s insurance', deadline: at('2026-12-15'), project: ['Move apartment', 1], estimateMin: 30 }],
  // assembling furniture
  ['Assemble PAX wardrobe +Wardrobe saturday 10am for 3h', { title: 'Assemble PAX wardrobe', scheduled: at('2026-12-05', '10:00'), project: ['Wardrobe', 3], durationMin: 180 }],
  ['Buy wood glue and wall anchors #errands', { title: 'Buy wood glue and wall anchors', tags: ['errands'] }],
  ['Mount the shelf with @Sam sun', { title: 'Mount the shelf with Sam', scheduled: at('2026-12-06'), people: [['Sam', 'involved']] }],
  ['Buy sun cream for the trip', { title: 'Buy sun cream for the trip' }],
  ['Assemble desk for 2h tomorrow 1pm', { title: 'Assemble desk', scheduled: at('2026-12-02', '13:00'), durationMin: 120 }],
  ['+wardrobe find the missing hinge', { title: 'Find the missing hinge', project: ['Wardrobe', 3] }],
  // responding to people
  ['Reply to @Sam on whatsapp about saturday', { title: 'Reply to Sam about saturday', channel: 'whatsapp', people: [['Sam', 'involved']] }],
  ['Call @Mom back tonight', { title: 'Call Mom back', scheduled: at('2026-12-01'), people: [['Mom', 'involved']] }],
  ['Send the recipe for @Mom tomorrow', { title: 'Send the recipe for Mom', scheduled: at('2026-12-02'), people: [['Mom', 'for']] }],
  // promises, what's owed, hand-offs and follow-ups (Phase 3)
  ['Promised @Mom the photos by fri', { title: 'Promised Mom the photos', deadline: at('2026-12-04'), people: [['Mom', 'promised_to']] }],
  ['Promise to @Dana the draft by monday', { title: 'Promise to Dana the draft', deadline: at('2026-12-07'), people: [['Dana', 'promised_to']] }],
  ['@Sam owes me $20 for the tickets', { title: 'Sam owes me $20 for the tickets', people: [['Sam', 'waiting_on']], waiting: true }],
  ['Ask @Sam to book the van follow up wed', { title: 'Ask Sam to book the van', followUp: at('2026-12-02'), people: [['Sam', 'responsible']] }],
  ['Talk to @Dana about the contract, check back on mon', { title: 'Talk to Dana about the contract', followUp: at('2026-12-07'), people: [['Dana', 'involved']] }],
  ['Fix the printer from @Mom by sunday', { title: 'Fix the printer from Mom', deadline: at('2026-12-06'), people: [['Mom', 'requester']] }],
  ['Get the deposit back from @Landlord after dec 20', { title: 'Get the deposit back from Landlord', available: at('2026-12-20'), people: [['Landlord', 'involved']] }],
  ['Pick up keys from @Landlord fri 5pm', { title: 'Pick up keys from Landlord', scheduled: at('2026-12-04', '17:00'), people: [['Landlord', 'involved']] }],
  ['Borrow a drill from @Alex', { title: 'Borrow a drill from Alex', people: [['Alex', 'involved']] }],
  ['Review the lease, asked by @Landlord', { title: 'Review the lease, asked by Landlord', people: [['Landlord', 'requester']] }],
  ['email @Dana about the invoice >email', { title: 'Email Dana about the invoice', channel: 'email', people: [['Dana', 'involved']] }],
  ['Text @Sam the address', { title: 'Text Sam the address', people: [['Sam', 'involved']] }],
  ['WhatsApp @Sam about dinner', { title: 'WhatsApp Sam about dinner', channel: 'whatsapp', people: [['Sam', 'involved']] }],
  ['Waiting on @Sam for the deposit', { title: 'Waiting on Sam for the deposit', people: [['Sam', 'waiting_on']], waiting: true }],
  ['Thank-you card for @Mom !must', { title: 'Thank-you card for Mom', necessity: 'must', people: [['Mom', 'for']] }],
  ['Reply to the landlord by email', { title: 'Reply to the landlord', channel: 'email' }],
  ['Check @Sam\'s availability', { title: 'Check Sam\'s availability', people: [['Sam', 'involved']] }],
  ['Lunch with @Sam Lee at noon', { title: 'Lunch with Sam Lee', scheduled: at('2026-12-01', '12:00'), people: [['Sam Lee', 'involved']] }],
  ['Buy a gift for @Mom\'s birthday dec 20', { title: 'Buy a gift for Mom\'s birthday', scheduled: at('2026-12-20'), people: [['Mom', 'for']] }],
  ['Email sam@example.com the invoice', { title: 'Email sam@example.com the invoice' }],
  ['Pick up @Sam from the airport 12/22 at 6:45pm', { title: 'Pick up Sam from the airport', scheduled: at('2026-12-22', '18:45'), people: [['Sam', 'involved']] }],
  ['Get quotes for internet ~20m >call', { title: 'Get quotes for internet', estimateMin: 20, channel: 'call' }],
  ['Have @Dana send the contract by thursday', { title: 'Have Dana send the contract', deadline: at('2026-12-03'), people: [['Dana', 'responsible']] }],
  ['Call back @"Dr Patel" tomorrow', { title: 'Call back Dr Patel', scheduled: at('2026-12-02'), people: [['Dr Patel', 'involved']] }],
  // errands
  ['Pick up dry cleaning #errands tomorrow', { title: 'Pick up dry cleaning', scheduled: at('2026-12-02'), tags: ['errands'] }],
  ['Return the Amazon package by thu #errands', { title: 'Return the Amazon package', deadline: at('2026-12-03'), tags: ['errands'] }],
  ['Buy picture hooks #errands ~15m', { title: 'Buy picture hooks', tags: ['errands'], estimateMin: 15 }],
  ['Get passport photos after jan 5 #errands', { title: 'Get passport photos', available: at('2027-01-05'), tags: ['errands'] }],
  ['Buy light bulbs #home-depot', { title: 'Buy light bulbs', tags: ['home-depot'] }],
  ['Fix leaky tap #home #diy #home', { title: 'Fix leaky tap', tags: ['home', 'diy'] }],
  ['Return library books before fri', { title: 'Return library books', deadline: at('2026-12-04') }],
  ['Café run tomorrow', { title: 'Café run', scheduled: at('2026-12-02') }],
  // appointments
  ['Dentist appointment thursday 2pm', { title: 'Dentist appointment', scheduled: at('2026-12-03', '14:00') }],
  ['Bring insurance card to the dentist by thu 1pm', { title: 'Bring insurance card to the dentist', deadline: at('2026-12-03', '13:00') }],
  ['Haircut at 4:30pm', { title: 'Haircut', scheduled: at('2026-12-01', '16:30') }],
  ['Doctor at 9am', { title: 'Doctor', scheduled: at('2026-12-02', '09:00') }],
  ['Vet check-up 12/10 at 11', { title: 'Vet check-up', scheduled: at('2026-12-10', '11:00') }],
  ['Call the bank at 9:30 tomorrow', { title: 'Call the bank', scheduled: at('2026-12-02', '09:30') }],
  ['Prep slides tomorrow at 9', { title: 'Prep slides', scheduled: at('2026-12-02', '09:00') }],
  ['Prepare questions for the doctor by tomorrow morning', { title: 'Prepare questions for the doctor', deadline: at('2026-12-02', '09:00') }],
  ['Dinner reservation for friday', { title: 'Dinner reservation', scheduled: at('2026-12-04') }],
  ['Meet @Sam on Friday at 2pm', { title: 'Meet Sam', scheduled: at('2026-12-04', '14:00'), people: [['Sam', 'involved']] }],
  // personal responsibilities and admin
  ['Pay parking ticket due 12/18 ^Finances', { title: 'Pay parking ticket', deadline: at('2026-12-18'), area: ['Finances', 3] }],
  ['Renew passport after 3/1 ^Admin', { title: 'Renew passport', available: at('2027-03-01'), area: ['Admin', null] }],
  ['Renew car registration +Car not before jan 15', { title: 'Renew car registration', available: at('2027-01-15'), project: ['Car', 2] }],
  ['Learn piano someday', { title: 'Learn piano', someday: true }],
  ['File taxes by 4/15 !must ^Finances', { title: 'File taxes', deadline: at('2027-04-15'), necessity: 'must', area: ['Finances', 3] }],
  ['Plan movie night', { title: 'Plan movie night' }],
  ['Gym ~45m this evening', { title: 'Gym', scheduled: at('2026-12-01', '19:00'), estimateMin: 45 }],
  ['Water the plants', { title: 'Water the plants' }],
  ['iPhone backup tomorrow', { title: 'iPhone backup', scheduled: at('2026-12-02') }],
  ['call mom', { title: 'Call mom' }],
  ['Book flights for christmas by friday !!', { title: 'Book flights for christmas', deadline: at('2026-12-04'), priority: 'urgent' }],
  ['Order groceries !low', { title: 'Order groceries', priority: 'low' }],
  ['Write thank-you notes !2', { title: 'Write thank-you notes', priority: 'high' }],
  ['Pay rent by fri 5pm #home !high ~10m', { title: 'Pay rent', deadline: at('2026-12-04', '17:00'), tags: ['home'], priority: 'high', estimateMin: 10 }],
  ['Pay rent on the 1st', { title: 'Pay rent', scheduled: at('2026-12-01') }],
  ['Submit report by 5pm', { title: 'Submit report', deadline: at('2026-12-01', '17:00') }],
  ['Submit report by 9am', { title: 'Submit report', deadline: at('2026-12-02', '09:00') }],
  ['Pay the plumber 12/3', { title: 'Pay the plumber', scheduled: at('2026-12-03') }],
  ['Starting monday walk 30 min', { title: 'Walk 30 min', available: at('2026-12-07') }],
  ['Visit grandma in 2 weeks', { title: 'Visit grandma', scheduled: at('2026-12-15') }],
  ['Take out recycling tue', { title: 'Take out recycling', scheduled: at('2026-12-01') }],
  ['Wed party planning', { title: 'Wed party planning' }],
  ['Deep clean the oven next month', { title: 'Deep clean the oven', scheduled: at('2027-01-01') }],
  ['Schedule car service +Car', { title: 'Schedule car service', project: ['Car', 2] }],
  ['Mail the rent check by the 28th', { title: 'Mail the rent check', deadline: at('2026-12-28') }],
  ['Call mom this afternoon', { title: 'Call mom', scheduled: at('2026-12-01', '14:00') }],
  ['Run 5k in the morning', { title: 'Run 5k', scheduled: at('2026-12-02', '09:00') }],
  ['Pay invoice in 3 days', { title: 'Pay invoice', scheduled: at('2026-12-04') }],
  ['Book holiday 12/24/2027', { title: 'Book holiday', scheduled: at('2027-12-24') }],
  ['Book holiday 12/24/27', { title: 'Book holiday', scheduled: at('2027-12-24') }],
  ['Insurance renewal 2027-03-01', { title: 'Insurance renewal', scheduled: at('2027-03-01') }],
  ['Annual check-up ^Health in a month', { title: 'Annual check-up', scheduled: at('2027-01-01'), area: ['Health', 2] }],
  ['Pick a paint color ^home !optional', { title: 'Pick a paint color', necessity: 'optional', area: ['Home', 1] }],
  ['Clear out the garage some day', { title: 'Clear out the garage', someday: true }],
  ['Back up photos ~1.5h', { title: 'Back up photos', estimateMin: 90 }],
  ['Fix bike !', { title: 'Fix bike', priority: 'high' }],
  ['Read https://example.com/#intro', { title: 'Read https://example.com/#intro' }],
  ['Sort receipts tomorrow by fri after thu', { title: 'Sort receipts', scheduled: at('2026-12-02'), deadline: at('2026-12-04'), available: at('2026-12-03') }],
  ['Pay rent today and tomorrow', { title: 'Pay rent and tomorrow', scheduled: at('2026-12-01') }],
  ['   lots   of   spaces   tomorrow  ', { title: 'Lots of spaces', scheduled: at('2026-12-02') }],
];

// every date form, with each marker, on two titles: the scheduled / deadline / available grid
const DATE_FORMS: [string, string][] = [
  ['today', '2026-12-01'], ['tomorrow', '2026-12-02'], ['tmrw', '2026-12-02'], ['friday', '2026-12-04'], ['fri', '2026-12-04'],
  ['next friday', '2026-12-11'], ['this friday', '2026-12-04'], ['monday', '2026-12-07'], ['next week', '2026-12-07'],
  ['this weekend', '2026-12-05'], ['next weekend', '2026-12-12'], ['next month', '2027-01-01'], ['in 3 days', '2026-12-04'],
  ['in 2 weeks', '2026-12-15'], ['in a month', '2027-01-01'], ['12/24', '2026-12-24'], ['1/15', '2027-01-15'], ['dec 24', '2026-12-24'],
  ['24 dec', '2026-12-24'], ['december 24th', '2026-12-24'], ['jan 2', '2027-01-02'], ['the 15th', '2026-12-15'], ['2027-03-01', '2027-03-01'],
  ['tuesday', '2026-12-01'],
];
const MARKERS: ['' | 'by' | 'after' | 'due' | 'from', 'scheduled' | 'deadline' | 'available'][] = [['', 'scheduled'], ['by', 'deadline'], ['after', 'available'], ['due', 'deadline'], ['from', 'available']];

describe('capture: realistic phrases', () => {
  it.each(CASES)('%s', (input, exp) => check(input, exp));
});

describe('capture: every date form with every marker', () => {
  const grid = DATE_FORMS.flatMap(([phrase, date]) => MARKERS.map(([marker, kind]) => [phrase, date, marker, kind] as const));
  it.each(grid)('"%s" (%s) after "%s" → %s', (phrase, date, marker, kind) => {
    for (const title of ['Call the plumber', 'Renew the lease']) {
      const p = parseCapture(`${title} ${marker ? `${marker} ` : ''}${phrase}`, ctx);
      expect(p.title).toBe(title);
      expect(p[kind]).toEqual({ date, time: null });
      for (const other of DATE_KEYS.filter((k) => k !== kind)) expect(p[other]).toBeUndefined();
    }
  });
  it('covers at least 200 phrases', () => expect(CASES.length + DATE_FORMS.length * MARKERS.length * 2).toBeGreaterThanOrEqual(200));
});

describe('capture: no word is ever dropped', () => {
  const vocab = ['call', 'mom', 'tomorrow', 'by', 'fri', '5pm', '#home', '+move', '@Sam', 'for', 'after', '3/1', '!high', '~30m', 'the', 'sun',
    'next', 'week', 'on', 'whatsapp', 'pack', 'boxes', 'at', 'noon', 'someday', 'dec', '24', 'in', '3', 'days', 'night', 'about', 'saturday', 'iPhone'];
  it('keeps every word either in the title or in a chip', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom(...vocab), { minLength: 1, maxLength: 12 }), (words) => {
      const input = words.join(' ');
      const p = parseCapture(input, ctx);
      const kept = `${p.title} ${p.tokens.map((t) => t.text).join(' ')}`.toLowerCase();
      for (const w of words) {
        const bare = w.replace(/^[@#+^!~>]+/, '').toLowerCase();
        if (bare && !kept.includes(bare)) return false;
      }
      return true;
    }), { numRuns: 2000, seed: 42 });
  });
  it('puts the words back when a chip is removed', () => {
    const first = parseCapture('Sign the lease by fri 5pm +move', ctx);
    const deadline = first.tokens.find((t) => t.kind === 'deadline')!;
    const again = parseCapture('Sign the lease by fri 5pm +move', ctx, { ignore: [deadline] });
    expect(again.deadline).toBeUndefined();
    expect(again.title).toBe('Sign the lease by fri 5pm');
    expect(again.project?.id).toBe(1);
  });
});

describe('bulk capture', () => {
  const text = [
    'Packing:',
    '- kitchen boxes',
    '  - wrap the glasses',
    '- books by fri #fragile',
    '1. label every box',
    '',
    'Moving day:',
    '* confirm the movers @Sam',
    '[ ] keys from the landlord',
  ].join('\n');

  it('strips bullets, keeps nesting, and makes headings', () => {
    expect(splitLines(text).map((l) => [l.text, l.depth, l.heading])).toEqual([
      ['Packing', 0, true], ['kitchen boxes', 0, false], ['wrap the glasses', 1, false], ['books by fri #fragile', 0, false], ['label every box', 0, false],
      ['Moving day', 0, true], ['confirm the movers @Sam', 0, false], ['keys from the landlord', 0, false],
    ]);
  });
  it('nests lines under headings and indented lines under the line above, and applies shared words', () => {
    const { items } = parseBulk(text, '+move ^Home by sat', ctx);
    expect(items.map((i) => [i.parsed.title, i.parent])).toEqual([
      ['Packing', null], ['Kitchen boxes', 0], ['Wrap the glasses', 1], ['Books', 0], ['Label every box', 0],
      ['Moving day', null], ['Confirm the movers Sam', 5], ['Keys from the landlord', 5],
    ]);
    // shared words fill gaps; a line's own words win
    expect(items[1]!.parsed.project?.name).toBe('Move apartment');
    expect(items[1]!.parsed.deadline).toEqual({ date: '2026-12-05', time: null });
    expect(items[3]!.parsed.deadline).toEqual({ date: '2026-12-04', time: null });
    expect(items[3]!.parsed.tags).toEqual(['fragile']);
    expect(items[6]!.parsed.people.map((p) => p.name)).toEqual(['Sam']);
  });
  it('caps a paste at 200 lines and says so', () => {
    const big = Array.from({ length: 230 }, (_, i) => `item ${i + 1}`).join('\n');
    const r = parseBulk(big, '', ctx);
    expect(r.items).toHaveLength(200);
    expect(r.truncated).toBe(true);
  });
});
