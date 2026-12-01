// Custom fields: your own named, typed fields on tasks (Amount, Room, Paid,
// Supplier link). A field's definition is yours to name and type; a value
// lives on its task (task.fields, keyed by the field's id), so it syncs,
// travels through history and Undo, and is backed up with the task.
//
// Every value is checked against its field's type here, on the device and on
// the server alike. Filters, sorting and Board grouping read values through
// the same helpers, so a list, a board and a search agree.

import { z } from 'zod';
import { isRealDate } from './time/civil';
import type { Ref } from './tasks/model';

export const FIELD_TYPES = ['text', 'number', 'currency', 'date', 'checkbox', 'select', 'multi_select', 'url'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  text: 'Text', number: 'Number', currency: 'Money', date: 'Date', checkbox: 'Checkbox', select: 'One choice', multi_select: 'Several choices', url: 'Link',
};

export interface Choice { id: string; label: string; color: string | null; archived?: boolean }
export interface FieldOptions { choices?: Choice[]; currency?: string; decimals?: number }
export interface CustomField {
  id: Ref; key: string | null; name: string; type: FieldType; options: FieldOptions; rank: string; deletedAt: string | null; updatedAt: string;
}
/** text, url, date and a choice's id are strings; number and money are numbers; a checkbox is a boolean; several choices are ids */
export type FieldValue = string | number | boolean | string[];
export type FieldValues = Record<string, FieldValue>;

export const MAX_CHOICES = 50;
export const ChoiceSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{1,12}$/),
  label: z.string().trim().min(1, 'Name the choice.').max(60),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().default(null),
  archived: z.boolean().optional(),
});
export const FieldOptionsSchema = z.object({
  choices: z.array(ChoiceSchema).max(MAX_CHOICES).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a currency code like USD.').optional(),
  decimals: z.number().int().min(0).max(4).optional(),
}).superRefine((o, ctx) => {
  const ids = new Set<string>();
  for (const c of o.choices ?? []) {
    if (ids.has(c.id)) ctx.addIssue({ code: 'custom', message: 'Two choices share an id.' });
    ids.add(c.id);
  }
});
export const FieldNameSchema = z.string().trim().min(1, 'Name the field.').max(60).refine((s) => !/["<>=!~]/.test(s), 'A field name can’t contain quotes or < > = ! ~.');

const MAX_TEXT = 2000;
const MAX_ABS = 1e12;

/** Check a value against its field. Returns the value as it's stored (trimmed, rounded), or why it doesn't fit. */
export function checkValue(f: Pick<CustomField, 'type' | 'options' | 'name'>, v: unknown): { ok: true; value: FieldValue } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  const choices = new Set((f.options.choices ?? []).map((c) => c.id));
  switch (f.type) {
    case 'text': {
      if (typeof v !== 'string' || !v.trim()) return bad(`${f.name} needs some text.`);
      if (v.length > MAX_TEXT) return bad(`${f.name} is too long (${MAX_TEXT} characters at most).`);
      return { ok: true, value: v.trim() };
    }
    case 'number':
    case 'currency': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${f.name} needs a number.`);
      if (Math.abs(v) >= MAX_ABS) return bad(`${f.name} is too large.`);
      const places = f.type === 'currency' ? f.options.decimals ?? 2 : f.options.decimals;
      return { ok: true, value: places === undefined ? v : Number(v.toFixed(places)) };
    }
    case 'date': return typeof v === 'string' && isRealDate(v) ? { ok: true, value: v } : bad(`${f.name} needs a real date.`);
    case 'checkbox': return typeof v === 'boolean' ? { ok: true, value: v } : bad(`${f.name} is ticked or not.`);
    case 'select': return typeof v === 'string' && choices.has(v) ? { ok: true, value: v } : bad(`Pick one of ${f.name}’s choices.`);
    case 'multi_select': {
      if (!Array.isArray(v) || v.length > MAX_CHOICES || !v.every((x) => typeof x === 'string' && choices.has(x))) return bad(`Pick from ${f.name}’s choices.`);
      const set = [...new Set(v as string[])];
      return set.length ? { ok: true, value: set } : bad(`Pick at least one of ${f.name}’s choices, or clear it.`);
    }
    case 'url': {
      if (typeof v !== 'string' || v.length > MAX_TEXT) return bad(`${f.name} needs a link.`);
      const s = v.trim();
      try {
        const u = new URL(s);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return bad(`${f.name} needs a web link (https://…).`);
        return { ok: true, value: s };
      } catch { return bad(`${f.name} needs a web link (https://…).`); }
    }
  }
}

/** A value checked against a changed definition: kept if it still fits (a choice removed leaves no value behind). */
export const stillFits = (f: Pick<CustomField, 'type' | 'options' | 'name'>, v: FieldValue) => checkValue(f, v).ok;

const choiceLabel = (f: Pick<CustomField, 'options'>, id: string) => f.options.choices?.find((c) => c.id === id)?.label ?? 'Removed choice';

/** A value in words ("$1,250.00", "Kitchen, Bath", "Yes"). */
export function formatValue(f: Pick<CustomField, 'type' | 'options'>, v: FieldValue | undefined, locale?: string): string {
  if (v === undefined) return '';
  switch (f.type) {
    case 'currency': {
      const currency = f.options.currency ?? 'USD';
      const places = f.options.decimals ?? 2;
      try { return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: places, maximumFractionDigits: places }).format(v as number); }
      catch { return `${currency} ${(v as number).toFixed(places)}`; }
    }
    case 'number': return new Intl.NumberFormat(locale, { maximumFractionDigits: f.options.decimals ?? 6 }).format(v as number);
    case 'checkbox': return v ? 'Yes' : 'No';
    case 'select': return choiceLabel(f, v as string);
    case 'multi_select': return (v as string[]).map((id) => choiceLabel(f, id)).join(', ');
    case 'url': { try { const u = new URL(v as string); return `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`; } catch { return String(v); } }
    default: return String(v);
  }
}

/** Order two values of a field (empty last, whichever way you sort). */
export function compareValues(f: Pick<CustomField, 'type' | 'options'>, a: FieldValue | undefined, b: FieldValue | undefined): number {
  if (a === undefined || b === undefined) return a === undefined ? (b === undefined ? 0 : 1) : -1;
  switch (f.type) {
    case 'number': case 'currency': return (a as number) - (b as number);
    case 'checkbox': return Number(b) - Number(a);
    case 'select': {
      const order = (f.options.choices ?? []).map((c) => c.id);
      return order.indexOf(a as string) - order.indexOf(b as string);
    }
    case 'multi_select': return formatValue(f, a).localeCompare(formatValue(f, b));
    default: return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
  }
}

export type FieldOp = '=' | '!=' | '>' | '>=' | '<' | '<=' | '~';

/** Does a value match `field:Name<op><operand>`? With no operator: does it have a value at all. */
export function valueMatches(f: Pick<CustomField, 'type' | 'options'>, v: FieldValue | undefined, op: FieldOp | undefined, operand: string | undefined): boolean {
  if (!op || operand === undefined) return v !== undefined;
  const o = operand.trim().toLowerCase();
  if (v === undefined) return op === '!=' ? true : o === 'none' && op === '=';
  if (o === 'none') return op === '!=';
  const num = Number(o.replace(/[$,£€\s]/g, ''));
  switch (f.type) {
    case 'number': case 'currency': {
      if (Number.isNaN(num)) return false;
      const x = v as number;
      return op === '=' ? x === num : op === '!=' ? x !== num : op === '>' ? x > num : op === '>=' ? x >= num : op === '<' ? x < num : op === '<=' ? x <= num : String(x).includes(o);
    }
    case 'date': {
      const x = v as string;
      return op === '=' ? x === o : op === '!=' ? x !== o : op === '>' ? x > o : op === '>=' ? x >= o : op === '<' ? x < o : op === '<=' ? x <= o : x.includes(o);
    }
    case 'checkbox': {
      const want = ['yes', 'true', 'y', '1', 'on', 'ticked'].includes(o);
      return op === '!=' ? v !== want : v === want;
    }
    case 'select': case 'multi_select': {
      const labels = (Array.isArray(v) ? v : [v as string]).map((id) => choiceLabel(f, id).toLowerCase());
      const hit = labels.some((l) => (op === '~' ? l.includes(o) : l === o));
      return op === '!=' ? !hit : hit;
    }
    default: {
      const x = String(v).toLowerCase();
      return op === '=' ? x === o : op === '!=' ? x !== o : op === '~' ? x.includes(o) : op === '>' ? x > o : op === '>=' ? x >= o : op === '<' ? x < o : x <= o;
    }
  }
}

/** A short id for a new choice. */
export function choiceId(existing: Iterable<string>): string {
  const have = new Set(existing);
  for (let i = 1; ; i++) { const id = `c${i.toString(36)}`; if (!have.has(id)) return id; }
}
