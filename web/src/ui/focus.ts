// Gives the keyboard back to the control a person used, when a sheet came in between that the control
// did not open itself. By then the control is switched off while its action waits, so the browser has
// nothing to go back to.

let used: HTMLElement | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener(
    'click',
    (event) => {
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>('button, a') : null;
      if (control) used = control;
    },
    { capture: true, passive: true },
  );
}

/** What was pressed last, by hand or by key. */
export const lastUsed = (): HTMLElement | null => used;

/** For this long the action that was asked for may take before its control can be used again. */
const PATIENCE_MS = 10_000;

/** As soon as `control` can be used again it has the keyboard, unless something else has it by then. */
export function giveBack(control: HTMLElement | null, until = Date.now() + PATIENCE_MS): void {
  if (!control?.isConnected || Date.now() > until) return;
  const now = document.activeElement;
  if (now && now !== document.body) return;
  if (control.matches(':enabled')) control.focus({ preventScroll: true });
  else setTimeout(() => giveBack(control, until), 50);
}
