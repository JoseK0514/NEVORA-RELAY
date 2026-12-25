import { locale, t } from './i18n.ts';
import type { Change, Modifier, Portion } from './types.ts';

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

export function counted(count: number, name: string): string {
  return `${count} ${name}`;
}

/** Everything that tells one preparation from another, in one line: "Burger · No onion". */
export function oneLine(portion: Portion): string {
  const parts = [displayName(portion), ...portion.modifiers.map(modifier)];
  const note = (portion.note ?? '').trim();
  if (note) parts.push(note);
  return parts.join(' · ');
}

/** A change the POS made after cooking began, from the facts the server sends. */
export function change(c: Change): string {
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
