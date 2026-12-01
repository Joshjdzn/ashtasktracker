// Starter templates (plan.md R32): each is a valid template, makes a sensible
// project from any start (a month end and a clock change included), names no
// people and no fields, and the library covers what you asked for.

import { describe, expect, it } from 'vitest';
import { TemplatePayloadSchema } from '../shared/templates/model';
import { planProject } from '../shared/templates/plan';
import { STARTERS } from '../shared/templates/starters';

describe('starter templates', () => {
  it('cover moving, a room or studio, travel, monthly finances, annual admin, home maintenance, an event and a general project', () => {
    expect(STARTERS.map((s) => s.id)).toEqual(['moving', 'room', 'travel', 'finances', 'annual-admin', 'home-maintenance', 'event', 'general']);
    expect(new Set(STARTERS.map((s) => s.name)).size).toBe(STARTERS.length);
  });

  for (const st of STARTERS) {
    it(`${st.name}: a valid template that plans cleanly, from a month end and across a clock change`, () => {
      const payload = TemplatePayloadSchema.parse(st.payload);
      // nothing of anyone else's: no people, no custom fields, no area
      expect(payload.items.every((i) => i.people.length === 0 && Object.keys(i.fields).length === 0)).toBe(true);
      expect(payload.fieldIds).toEqual([]);
      expect(payload.areaId).toBeNull();
      for (const start of ['2027-01-31', '2027-03-13', '2027-10-30']) {
        const p = planProject(payload, { start, variables: {}, overrides: {} }, '0f0f0f0f-0000-4000-8000-000000000001');
        expect(p.warnings).toEqual([]);
        expect(p.name).not.toMatch(/\{\{/);
        expect(p.tasks.every((t) => !String(t.fields.title).includes('{{'))).toBe(true);
        expect(p.tasks.length).toBe(payload.items.length);
        // a step dated from the deadline has a date whenever the template has a deadline
        if (payload.deadline) {
          for (const i of payload.items.filter((x) => x.deadline?.from === 'deadline' || x.scheduled?.from === 'deadline')) {
            const t = p.tasks.find((x) => x.itemKey === i.key)!;
            expect(t.fields.deadlineDate ?? t.fields.scheduledDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          }
        }
        // spans end on or after they start
        for (const t of p.tasks) if (t.fields.startDate && t.fields.endDate) expect(t.fields.endDate >= t.fields.startDate).toBe(true);
      }
    });
  }

  it('monthly finances runs to the month’s last day, February too', () => {
    const fin = STARTERS.find((s) => s.id === 'finances')!;
    const p = planProject(TemplatePayloadSchema.parse(fin.payload), { start: '2027-02-01', variables: {}, overrides: {} }, '0f0f0f0f-0000-4000-8000-000000000002');
    expect(p).toMatchObject({ name: 'Finances: February 2027', deadlineDate: '2027-02-28' });
  });

  it('a trip counts back from the day you leave, with your destination in the names', () => {
    const trip = STARTERS.find((s) => s.id === 'travel')!;
    const p = planProject(TemplatePayloadSchema.parse(trip.payload), { start: '2027-05-01', deadline: '2027-06-10', variables: { destination: 'Lisbon' }, overrides: {} }, '0f0f0f0f-0000-4000-8000-000000000003');
    const by = new Map(p.tasks.map((t) => [t.itemKey, t]));
    expect(p.name).toBe('Trip to Lisbon');
    expect(by.get('passport')!.fields).toMatchObject({ title: 'Check passport and visa for Lisbon', deadlineDate: '2027-05-13' });
    expect(by.get('pack')!.fields).toMatchObject({ scheduledDate: '2027-06-09', scheduledTime: '19:00' });
    expect(by.get('leave')!.fields).toMatchObject({ kind: 'milestone', deadlineDate: '2027-06-10' });
  });
});
