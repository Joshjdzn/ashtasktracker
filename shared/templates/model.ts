// A project template: the shape of a project to make again and again (moving
// house, a trip, monthly finances). Dates are relative: "3 days after the
// start", "2 days before the deadline", "a month after the start" (so the
// 31st becomes the 28th in February). Everything a project can hold is here:
// sections, subtasks, checklists, milestones, dependencies, people and their
// roles, estimates, priorities, reminders, custom field values, and items
// marked optional, which the preview lets you leave out.
//
// Variables in names and text ({{month}}, {{year}}, your own like
// {{destination}}) are filled in when the project is made.

import { z } from 'zod';
import { isWallTime } from '../time/civil';
import { CHANNELS, NECESSITIES, PRIORITIES, ROLES, type Ref, TaskFields } from '../tasks/model';
import { ItemNotifySchema } from '../notify';

const ref = TaskFields.shape.parentId.unwrap().unwrap();
const itemKey = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/** A date relative to the project's start or its deadline: months first (the 31st stays at the month's end), then days. */
export const RelDateSchema = z.object({
  from: z.enum(['start', 'deadline']),
  months: z.number().int().min(-120).max(120).default(0),
  days: z.number().int().min(-3650).max(3650).default(0),
  time: z.string().refine(isWallTime, 'Use a time like 09:00.').nullable().default(null),
});
export type RelDate = z.infer<typeof RelDateSchema>;

export const TemplateItemSchema = z.object({
  key: itemKey,
  parentKey: itemKey.nullable().default(null),
  sectionKey: itemKey.nullable().default(null),
  kind: z.enum(['task', 'milestone']).default('task'),
  title: z.string().trim().min(1, 'Each step needs a title.').max(500),
  description: z.string().max(20000).default(''),
  priority: z.enum(PRIORITIES).default('normal'),
  necessity: z.enum(NECESSITIES).nullable().default(null),
  /** offered in the preview, where you can leave it out */
  optional: z.boolean().default(false),
  channel: z.enum(CHANNELS).nullable().default(null),
  scheduled: RelDateSchema.nullable().default(null),
  deadline: RelDateSchema.nullable().default(null),
  start: RelDateSchema.nullable().default(null),
  end: RelDateSchema.nullable().default(null),
  estimateMin: z.number().int().min(0).max(10000).nullable().default(null),
  checklist: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  people: z.array(z.object({ personId: ref, role: z.enum(ROLES) })).max(30).default([]),
  notify: ItemNotifySchema.nullable().default(null),
  /** custom field values, by field id (checked against the field when the project is made) */
  fields: z.record(z.string().max(40), z.unknown()).default({}),
  /** other items (by key) it waits for */
  dependsOn: z.array(itemKey).max(50).default([]),
});
export type TemplateItem = z.infer<typeof TemplateItemSchema>;

export const VariableSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/, 'A variable is lowercase letters, digits and _ (like destination).'),
  label: z.string().trim().min(1).max(60),
  default: z.string().max(200).default(''),
});
export type Variable = z.infer<typeof VariableSchema>;
/** filled in for you: the start date, its month and year, the quarter, the deadline, and a recurring project's period */
export const BUILT_IN_VARIABLES = ['date', 'month', 'year', 'quarter', 'start', 'deadline', 'period_start', 'period_end'] as const;

export const TemplatePayloadSchema = z.object({
  /** the project's name, variables and all ("Monthly finances: {{month}} {{year}}") */
  name: z.string().trim().min(1, 'A template needs the project’s name.').max(200),
  outcome: z.string().max(2000).default(''),
  areaId: ref.nullable().default(null),
  /** the project's deadline, relative to its start */
  deadline: RelDateSchema.nullable().default(null),
  variables: z.array(VariableSchema).max(10).default([]),
  sections: z.array(z.object({ key: itemKey, name: z.string().trim().min(1).max(120) })).max(50).default([]),
  /** the custom fields its project's views show */
  fieldIds: z.array(ref).max(20).default([]),
  items: z.array(TemplateItemSchema).max(300).default([]),
}).superRefine((t, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (t.deadline && t.deadline.from !== 'start') issue('The project’s deadline is set from its start.');
  const sections = new Set(t.sections.map((s) => s.key));
  if (sections.size !== t.sections.length) issue('Two sections share a key.');
  const keys = new Set<string>();
  for (const i of t.items) {
    if (keys.has(i.key)) issue(`Two steps share the key ${i.key}.`);
    keys.add(i.key);
  }
  const byKey = new Map(t.items.map((i) => [i.key, i]));
  const names = new Set([...BUILT_IN_VARIABLES, ...t.variables.map((v) => v.name)]);
  if (names.size !== BUILT_IN_VARIABLES.length + t.variables.length) issue('A variable has the same name as another (or a built-in one).');
  for (const i of t.items) {
    if (i.sectionKey && !sections.has(i.sectionKey)) issue(`“${i.title}” is in a section that isn’t in the template.`);
    if (i.parentKey && !byKey.has(i.parentKey)) issue(`“${i.title}” is under a step that isn’t in the template.`);
    for (const d of i.dependsOn) if (!byKey.has(d)) issue(`“${i.title}” waits for a step that isn’t in the template.`);
    // a subtask chain that loops
    let p = i.parentKey; let depth = 0;
    while (p && depth <= t.items.length) { if (p === i.key) { issue(`“${i.title}” is under itself.`); break; } p = byKey.get(p)?.parentKey ?? null; depth++; }
  }
  if (dependencyLoop(t.items)) issue('Some steps wait for each other in a loop.');
});
export type TemplatePayload = z.infer<typeof TemplatePayloadSchema>;
export type TemplatePayloadInput = z.input<typeof TemplatePayloadSchema>;

/** Do the items' "waits for" links loop? */
export function dependencyLoop(items: Pick<TemplateItem, 'key' | 'dependsOn'>[]): boolean {
  const deps = new Map(items.map((i) => [i.key, i.dependsOn]));
  const state = new Map<string, 1 | 2>();
  const visit = (k: string): boolean => {
    if (state.get(k) === 2) return false;
    if (state.get(k) === 1) return true;
    state.set(k, 1);
    for (const d of deps.get(k) ?? []) if (visit(d)) return true;
    state.set(k, 2);
    return false;
  };
  return items.some((i) => visit(i.key));
}

export interface Template {
  id: Ref; key: string | null; name: string; description: string; kind: 'project';
  payload: TemplatePayload;
  /** goes up by one with each change; a project records the version it came from */
  version: number;
  lastUsedAt: string | null; createdAt: string; updatedAt: string; deletedAt: string | null;
}

/** What you can change for one project in the preview, without changing the template. */
export const ItemOverrideSchema = z.object({
  exclude: z.boolean().optional(),
  title: z.string().trim().min(1).max(500).optional(),
  scheduledDate: TaskFields.shape.scheduledDate.unwrap().optional(),
  deadlineDate: TaskFields.shape.deadlineDate.unwrap().optional(),
  startDate: TaskFields.shape.startDate.unwrap().optional(),
  endDate: TaskFields.shape.endDate.unwrap().optional(),
  people: z.array(z.object({ personId: ref, role: z.enum(ROLES) })).max(30).optional(),
});
export type ItemOverride = z.infer<typeof ItemOverrideSchema>;

export const InstanceInputSchema = z.object({
  /** the project's name (variables filled in), when you change it */
  name: z.string().trim().min(1).max(200).optional(),
  areaId: ref.nullable().optional(),
  start: TaskFields.shape.scheduledDate.unwrap().unwrap(),
  /** the deadline (null: none); omitted, it's the template's, from the start */
  deadline: TaskFields.shape.deadlineDate.unwrap().optional(),
  variables: z.record(z.string().max(31), z.string().max(200)).default({}),
  overrides: z.record(itemKey, ItemOverrideSchema).default({}),
});
export type InstanceInput = z.infer<typeof InstanceInputSchema>;
