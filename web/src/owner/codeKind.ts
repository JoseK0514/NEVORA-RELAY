// What a code typed at the sign-in page opens: the same rules as ios/Relay/Core/SimpleSetup.swift.
export type CodeKind = 'pairing' | 'invitation' | 'password' | 'recovery' | 'unknown';

const KINDS: readonly string[] = ['pairing', 'invitation', 'password', 'recovery'];

/** A newer server may know a kind that this page has nowhere to send. */
export const toKind = (answer: unknown): CodeKind => (typeof answer === 'string' && KINDS.includes(answer) ? (answer as CodeKind) : 'unknown');

/** As the server reads a code: capitals and digits, whatever stands between them. */
export const cleanCode = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Known from the code itself, with nothing to ask the server. */
export const knownKind = (typed: string): CodeKind | null => (cleanCode(typed).length === 16 ? 'recovery' : null);

/** The six digits of an email belong on the page that asked for them. */
export const isEmailed = (typed: string): boolean => /^\d{6}$/.test(cleanCode(typed));

export const isWhole = (typed: string): boolean => cleanCode(typed).length >= 6;
