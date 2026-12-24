// Time zone names a location may use.

/**
 * True for any name the platform can keep time in: the IANA zones and their accepted aliases
 * such as "UTC" and "GMT", which devices report as their own zone.
 */
export function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{1,63}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
