// Which screen an address belongs to. Kept apart from the router so it can be tested on its own.
export type Params = Record<string, string>;

export function match(pattern: string, path: string): Params | null {
  const want = pattern.split('/');
  const have = path.split('/');
  if (want.length !== have.length) return null;
  const params: Params = {};
  for (const [i, part] of want.entries()) {
    const value = have[i] ?? '';
    if (part.startsWith(':')) {
      if (!value) return null;
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) return null;
  }
  return params;
}

/** The tab a screen belongs to, by the first part of its address. */
const TAB_OF: Record<string, string> = { today: '/today', orders: '/today', overview: '/kitchen', days: '/today', kitchen: '/kitchen', inventory: '/inventory', menu: '/setup', recipes: '/setup', setup: '/setup' };

export function tabOf(path: string): string | null {
  return TAB_OF[path.split('/')[1] ?? ''] ?? null;
}

/** The tab once `path` is opened from a screen of the tab `from`: orders and recipes are read from many lists, and stay in the tab they were opened from. So does Right now, which not everyone opens from the Kitchen tab. */
export function tabAfter(path: string, from: string | null): string | null {
  return (/^\/(orders\/.|overview$|recipes(\/|$))/.test(path) ? from : null) ?? tabOf(path);
}

/** Screens that became part of another. Their old addresses are in bookmarks and in messages already sent. */
const MOVED: Record<string, string> = { '/setup/menu': '/menu', '/setup/categories': '/menu', '/setup/recipes': '/menu?show=without-recipe' };

/** Where an address leads now: itself, for nearly all. */
export function addressNow(address: string): string {
  const [path = '', search] = address.split('?');
  const now = MOVED[path.replace(/(?<=.)\/+$/, '')];
  if (!now) return address;
  return search && !now.includes('?') ? `${now}?${search}` : now;
}
