// What an owner's sign-in leaves in this browser, and for how long. docs/review/web-session-storage.md
// says what that means for hosting.
import type { TokenStore } from '../api.ts';

const TOKEN = 'relay.owner';
const PLACE = 'relay.owner.place';
const ASKED = 'relay.owner.code';

/** What the server answers when it was asked to send a code. */
export interface Challenge {
  challengeId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

/** A code on its way to an address. */
export interface Asked extends Challenge {
  email: string;
  /** When it was asked for, by this browser's clock. */
  at: number;
}

/** One asked for before signing in. It outlives a reload: a phone may drop the page while the mail is read. */
export interface AskedOutside extends Asked {
  to: 'signin' | 'reset';
  remember: boolean;
}

type Stores = { tab: Storage | null; browser: Storage | null };
const stores = (): Stores => {
  // Even naming the storage can be refused.
  const open = (which: () => Storage): Storage | null => {
    try {
      return which();
    } catch {
      return null;
    }
  };
  return { tab: open(() => sessionStorage), browser: open(() => localStorage) };
};

const read = (store: Storage | null, key: string): string | null => {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const write = (store: Storage | null, key: string, value: string | null): void => {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    // Storage is blocked or full: what it was for lasts for this visit only.
  }
};

/**
 * An owner's sign-in, separate from the kitchen pairing on the same browser. It ends with the tab, unless
 * the person asked to stay signed in: only then is it kept in the browser. There is never one in both.
 */
export class OwnerTokens implements TokenStore {
  private readonly stores: () => Stores;
  /** For a browser that stores nothing. */
  private here: string | null = null;
  /** Whether the next sign-in is kept when the tab closes. */
  stay = false;

  constructor(from: () => Stores = stores) {
    this.stores = from;
  }

  get(key: 'device' | 'session'): string | null {
    if (key === 'device') return null;
    const { tab, browser } = this.stores();
    return read(tab, TOKEN) ?? read(browser, TOKEN) ?? (tab === null && browser === null ? this.here : null);
  }

  set(key: 'device' | 'session', value: string | null): void {
    if (key === 'device') return;
    const { tab, browser } = this.stores();
    this.here = value;
    write(tab, TOKEN, this.stay ? null : value);
    write(browser, TOKEN, this.stay ? value : null);
  }
}

export const ownerTokens = new OwnerTokens();

export const rememberedPlace = (): string | null => read(stores().tab, PLACE);
export const rememberPlace = (id: string | null): void => write(stores().tab, PLACE, id);

export const rememberAsked = (asked: AskedOutside | null): void => write(stores().tab, ASKED, asked ? JSON.stringify(asked) : null);

/** The code asked for in this tab, while it can still be used. */
export function recallAsked(now = Date.now()): AskedOutside | null {
  try {
    const asked = JSON.parse(read(stores().tab, ASKED) ?? 'null') as AskedOutside | null;
    return asked && typeof asked.challengeId === 'string' && asked.at + asked.expiresInSeconds * 1000 > now ? asked : null;
  } catch {
    return null;
  }
}

/** What this browser is called in the list of sign-ins, such as “Safari on iPhone”. `null` when it does not say. */
export function browserName(agent: string): string | null {
  const first = (names: readonly (readonly [RegExp, string])[]) => names.find(([pattern]) => pattern.test(agent))?.[1];
  // Most of them also name the ones they are like, so the order decides.
  const browser = first([
    [/\bEdg(e|A|iOS)?\//, 'Edge'],
    [/\b(OPR|Opera)\//, 'Opera'],
    [/\bSamsungBrowser\//, 'Samsung Internet'],
    [/\b(Firefox|FxiOS)\//, 'Firefox'],
    [/(Chrome|CriOS)\//, 'Chrome'],
    [/\bSafari\//, 'Safari'],
  ]);
  const device = first([
    [/\biPhone\b/, 'iPhone'],
    [/\biPad\b/, 'iPad'],
    [/\bAndroid\b/, 'Android'],
    [/\bCrOS\b/, 'Chromebook'],
    [/\bWindows\b/, 'Windows'],
    [/\bMacintosh\b/, 'Mac'],
    [/\bLinux\b/, 'Linux'],
  ]);
  return browser && device ? `${browser} on ${device}` : (browser ?? null);
}
