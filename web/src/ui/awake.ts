import { useEffect } from 'react';

/**
 * Keeps the screen on for as long as a board is open. The browser lets go of it whenever the page is
 * out of sight, so it is asked again when the page is back. One that cannot do this, or a tablet that
 * is short of power, keeps its own time to sleep.
 */
export function useAwake(): void {
  useEffect(() => {
    let open = true;
    let held: WakeLockSentinel | null = null;
    const hold = async () => {
      if (document.visibilityState !== 'visible' || (held && !held.released)) return;
      try {
        const lock = await navigator.wakeLock?.request('screen');
        if (!lock) return;
        if (open && (!held || held.released)) held = lock;
        else await lock.release();
      } catch {
        // Refused, or not possible here.
      }
    };
    void hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      open = false;
      document.removeEventListener('visibilitychange', hold);
      void held?.release().catch(() => {});
    };
  }, []);
}
