// Words on screen. Keys are the English strings exactly as the iPad app writes them (%@ for text,
// %lld for a whole number, %1$@ when order matters), so one Spanish table serves both.
import { SPANISH } from '../../scripts/lib/spanish.mjs';
import { WEB_SPANISH } from './spanish-web.ts';

export type Language = 'en' | 'es';

export function pickLanguage(preferred: readonly string[]): Language {
  const first = preferred[0]?.toLowerCase() ?? 'en';
  return first === 'es' || first.startsWith('es-') ? 'es' : 'en';
}

let language: Language = 'en';

export function setLanguage(next: Language): void {
  language = next;
}

export function currentLanguage(): Language {
  return language;
}

/**
 * Fills an Apple-style format string: %@ and %lld in order, or %1$@ / %2$lld by position. `oneStop`
 * keeps "a las 3:27 a.m." at the end of a sentence from ending in two full stops.
 */
export function fill(template: string, args: readonly (string | number)[], oneStop = false): string {
  let next = 0;
  return template.replace(/%(?:(\d+)\$)?(?:@|lld)/g, (whole: string, position: string | undefined, at: number) => {
    const index = position ? Number(position) - 1 : next++;
    const value = args[index];
    if (value === undefined) return whole;
    const text = String(value);
    return oneStop && text.endsWith('.') && template[at + whole.length] === '.' ? text.slice(0, -1) : text;
  });
}

export function translate(lang: Language, key: string, args: readonly (string | number)[] = []): string {
  const template = lang === 'es' ? (SPANISH[key] ?? WEB_SPANISH[key] ?? key) : key;
  return fill(template, args, lang === 'es');
}

export function t(key: string, ...args: (string | number)[]): string {
  return translate(language, key, args);
}

export function locale(): string {
  return language === 'es' ? 'es-US' : 'en-US';
}
