// Reaching someone: a short draft of a follow-up message, and links that open
// it in your own app (Messages, WhatsApp, email) or start a call. Nothing is
// ever sent from here: a link only opens your app with the text ready, and
// you send it (or don't). Built only from the contact details you keep on the
// person.

import type { Channel, Contact, Person, Task } from '../tasks/model';

export interface AppLink { kind: 'text' | 'whatsapp' | 'email' | 'call'; label: string; href: string }

const digits = (s: string) => s.replace(/[^\d+]/g, '');

/** A first draft: friendly, short, about this one thing (yours to change). */
export function draftMessage(t: Pick<Task, 'title' | 'expectedBy' | 'people'>, name: string | undefined, when?: string): string {
  const first = name?.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first}` : 'Hi';
  const said = when ? ` (we said ${when})` : '';
  const title = t.title.trim().replace(/[.!?]+$/, '');
  // "Ask Sam to book the van", "Remind Sam about the deposit", and, with their name, "Sam to send the mic stand", "Kenji owes me $40"
  const who = [name?.trim(), first].filter((x): x is string => !!x).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const m = /^(?:ask|remind|chase|follow up(?: with)?)\s+\S+\s+(to|about)\s+(.+)$/i.exec(title)
    ?? (who ? new RegExp(`^(?:${who})\\s+(to|will|should|owes me)\\s+(.+)$`, 'i').exec(title) : null);
  if (m) {
    const how = m[1] ?? '', rest = m[2] ?? '';
    if (/^(about|owes me)$/i.test(how)) return `${hi}, just checking in about ${rest}${said}. Any news?`;
    return `${hi}, just checking in: are you still able to ${rest}${said}? Let me know if you need anything from me.`;
  }
  if (t.people.some((p) => p.role === 'waiting_on')) return `${hi}, just checking in on “${title}”${said}. Any news?`;
  return `${hi}, how’s “${title}” going? Let me know if you need anything from me.`;
}

/** Ways to send a draft (or call), from what you keep on them, their preferred way first. */
export function appLinks(p: Pick<Person, 'contacts' | 'preferredChannel'>, text: string, subject = 'Following up'): AppLink[] {
  const body = encodeURIComponent(text);
  const phones = p.contacts.filter((c: Contact) => c.kind === 'phone');
  const emails = p.contacts.filter((c: Contact) => c.kind === 'email');
  const out: AppLink[] = [];
  const phone = phones[0];
  if (phone) {
    const n = digits(phone.value);
    out.push({ kind: 'text', label: 'Open in Messages', href: `sms:${n}?&body=${body}` });
    out.push({ kind: 'whatsapp', label: 'Open in WhatsApp', href: `https://wa.me/${n.replace(/^\+/, '')}?text=${body}` });
  }
  const email = emails[0];
  if (email) out.push({ kind: 'email', label: 'Open in email', href: `mailto:${encodeURIComponent(email.value)}?subject=${encodeURIComponent(subject)}&body=${body}` });
  if (phone) out.push({ kind: 'call', label: `Call ${phone.label || phone.value}`, href: `tel:${digits(phone.value)}` });
  const order: Record<AppLink['kind'], number> = { text: 2, whatsapp: 2, email: 2, call: 3 };
  const pref = preferred(p.preferredChannel);
  if (pref) order[pref] = 0;
  return out.sort((a, b) => order[a.kind] - order[b.kind]);
}

function preferred(c: Channel | null): AppLink['kind'] | null {
  if (c === 'text' || c === 'imessage') return 'text';
  if (c === 'whatsapp') return 'whatsapp';
  if (c === 'email') return 'email';
  if (c === 'call') return 'call';
  return null;
}
