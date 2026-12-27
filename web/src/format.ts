import { locale, t } from './i18n.ts';
import { lateWarnings, namesAllergy, type News, noteWarns } from './kitchen.ts';
import type { Change, LateLine, Modifier, Portion } from './types.ts';

/** Counts drop trailing zeros ("2", "0.25"). */
export function quantity(text: string): string {
  const value = Number(text);
  if (!Number.isFinite(value)) return text;
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: 3 }).format(value);
}

export function clock(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit', timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(date);
  }
}

export function elapsed(sinceIso: string, now: number): { text: string; minutes: number } {
  const seconds = Math.max(0, Math.floor((now - new Date(sinceIso).getTime()) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (seconds < 60) return { text: t('%lld sec', seconds), minutes };
  if (minutes < 60) return { text: t('%lld min', minutes), minutes };
  return { text: t('%lld hr %lld min', Math.floor(minutes / 60), minutes % 60), minutes };
}

export function humanize(value: string): string {
  const words = value.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function serviceType(value: string): string {
  switch (value) {
    case 'dine_in':
      return t('Dine in');
    case 'takeout':
      return t('Takeout');
    case 'delivery':
      return t('Delivery');
    default:
      return humanize(value);
  }
}

export function role(value: string): string {
  switch (value) {
    case 'owner':
      return t('Owner');
    case 'manager':
      return t('Manager');
    case 'kitchen':
      return t('Kitchen');
    case 'expediter':
      return t('Expediter');
    case 'support':
      return t('Support');
    default:
      return humanize(value);
  }
}

/** The item as the kitchen names it: "Burger", "Burger (Large)", "Brisket · 0.25". */
export function displayName(portion: Portion): string {
  let text = portion.itemName;
  if (portion.variationName) text += ` (${portion.variationName})`;
  if (portion.quantity !== '1') text += ` · ${quantity(portion.quantity)}`;
  return text;
}

export function modifier(m: Modifier): string {
  return m.quantity === '1' ? m.name : `${m.name} × ${quantity(m.quantity)}`;
}

/** A remake reason as shown on a ticket. Reasons someone typed are shown as typed. */
export function remakeReason(reason: string): string {
  if (reason === 'Dropped') return t('Dropped');
  if (reason === 'Made wrong') return t('Made wrong');
  if (reason === 'Guest change') return t('Guest change');
  return reason;
}

export function counted(count: number | string, name: string): string {
  return `${count} ${name}`;
}

/** Everything that tells one preparation from another, in one line: "Burger · No onion". */
export function oneLine(portion: Portion): string {
  const parts = [displayName(portion), ...portion.modifiers.map(modifier)];
  const note = (portion.note ?? '').trim();
  if (note) parts.push(note);
  return parts.join(' · ');
}

/** A row of what is still to make. An allergy that came after the start belongs to it too. */
export const toMake = (portion: Portion): string => [oneLine(portion), ...lateWarnings(portion)].join(' · ');

/** What a portion with an open change waits for, in a few words. */
export function waitsFor(kind: string | undefined, atPass: boolean): string {
  switch (kind) {
    case 'line_canceled':
      return atPass ? t('Canceled · needs a decision') : t('Canceled · waiting for the pass');
    case 'quantity_reduced':
      return atPass ? t('Fewer wanted · needs a decision') : t('Fewer wanted · waiting for the pass');
    default:
      return atPass ? t('Changed · needs a decision') : t('Changed · waiting for the pass');
  }
}

export interface Line {
  text: string;
  warns: boolean;
}

/** What makes a dish different: each choice, then the note. */
export function details(modifiers: Modifier[], note: string | null | undefined): Line[] {
  const text = (note ?? '').trim();
  return [...modifiers.map((m) => ({ text: modifier(m), warns: namesAllergy(m.name) })), ...(text ? [{ text, warns: noteWarns(text) }] : [])];
}

/** The item, the choices and the note the order asks for now, each as its own line. */
export function wantedNow(news: News): Line[] {
  const lines = [...(news.item ? [{ text: news.item, warns: false }] : []), ...details(news.wanted, news.note)];
  return lines.map((line) => ({ ...line, text: t('Now: %@', line.text) }));
}

/** One line of an order that changed after its food left the kitchen. */
export function lateLine(line: LateLine): string {
  const now = counted(quantity(line.quantity), line.itemName);
  switch (line.change) {
    case 'added':
      return t('Added: %@', now);
    case 'removed':
      return t('Canceled: %@', line.itemName);
    case 'more':
    case 'fewer':
      return t('%@ wanted, %@ made', now, quantity(line.leftKitchen));
    default:
      return t('Changed: %@', now);
  }
}

/** A change the POS made after cooking began or after the food left, from the facts the server sends. */
export function change(c: Change): string {
  if (c.lines?.length) {
    const each = c.lines.map((line) => [lateLine(line), ...(line.change === 'removed' ? [] : details(line.modifiers, line.note).map((d) => d.text))].join(' · '));
    return `${t('The order changed after this ticket was done.')} ${each.join('. ')}.`;
  }
  const item = c.itemName;
  if (!item) return c.summary;
  switch (c.kind) {
    case 'modifier_changed': {
      const parts = (c.newModifiers ?? []).map(modifier);
      if (c.newNote) parts.push(`“${c.newNote}”`);
      if (parts.length === 0) return t('%@ changed after cooking started. It now has no modifiers.', item);
      return t('%@ changed after cooking started. Now: %@.', item, parts.join(', '));
    }
    case 'line_canceled':
      return t('%@ was canceled in the POS after cooking started.', item);
    case 'quantity_reduced':
      return t('Fewer %@ are wanted, and this one is already cooking.', item);
    default:
      return c.summary;
  }
}

export function disposition(value: string): string {
  switch (value) {
    case 'waste':
      return t('Waste');
    case 'comped':
      return t('Comped to guest');
    case 'staff_meal':
      return t('Staff meal');
    case 'served_anyway':
      return t('Served anyway');
    default:
      return humanize(value);
  }
}
