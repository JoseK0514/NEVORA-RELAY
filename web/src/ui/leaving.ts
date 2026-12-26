// A sheet leaves with a short fade, and nobody waits for it. The real dialog closes at once, so the
// keyboard and the screen reader are back on the screen below straight away; what fades is a still
// picture of it, which cannot be pressed, focused or read out.

import { endInTime } from './motion.ts';

const LEAVE_MS = 160;
const LEAVE_REDUCED_MS = 120;
const LEAVE_DOWN_MS = 240;
const SCROLLS = '.legal-strip, .legal-page';
const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

/** Counts the sheets opened, to tell one that closes from one whose place another sheet takes. */
let opened = 0;
let changing = false;

/** The last tap, and whether a sheet opened or closed since: another one there, right after it, was meant for what it covered or uncovered. */
let last: { x: number; y: number; at: number; moved: boolean } | null = null;
/** No longer than between two taps of a double tap. */
const AGAIN_MS = 400;
/** How far apart two taps of one hurried finger land. */
const SAME_SPOT = 32;

// The second tap of a double tap would reach whatever has just come to its place: a choice in a sheet
// that opened, which may send at once, or the screen under one that closed.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'click',
    (event) => {
      // A key, or a screen reader: that names a control and does not hit a place.
      if (event.detail === 0) return;
      const at = performance.now();
      const again = last?.moved === true && at - last.at < AGAIN_MS && Math.hypot(event.clientX - last.x, event.clientY - last.y) <= SAME_SPOT;
      last = { x: event.clientX, y: event.clientY, at, moved: again };
      if (!again) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true },
  );
}

/** Opens the sheet. One that takes the place of another keeps the dimmed screen behind it as it is. */
export function openSheet(dialog: HTMLDialogElement): void {
  opened += 1;
  dialog.classList.toggle('sheet-next', changing);
  dialog.showModal();
  if (last) last.moved = true;
}

/** Closes the sheet and lets a picture of it fade out. Call it while the dialog is still in the page. */
export function closeSheet(dialog: HTMLDialogElement): void {
  const picture = dialog.open ? pictureOf(dialog) : null;
  const before = opened;
  dialog.close();
  changing = true;
  // By then React has finished: the dialog is gone, and any sheet that takes its place is open.
  queueMicrotask(() => {
    changing = false;
    if (dialog.isConnected || opened !== before) return;
    if (last) last.moved = true;
    if (picture) fade(picture);
  });
}

interface Picture {
  element: HTMLElement;
  scrolled: number;
  /** The same for the parts of a sheet that scroll by themselves. */
  within: [left: number, top: number][];
  opacity: number;
  dim: number;
}

/** What the sheet looks like now, also half way through its entrance. */
function pictureOf(dialog: HTMLDialogElement): Picture | null {
  if (typeof HTMLElement.prototype.showPopover !== 'function') return null;
  const now = getComputedStyle(dialog);
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = dialog;
  const element = document.createElement('div');
  element.className = `${dialog.className} sheet-leaving`;
  element.append(...[...dialog.childNodes].map((node) => node.cloneNode(true)));
  element.setAttribute('aria-hidden', 'true');
  element.inert = true;
  element.popover = 'manual';
  Object.assign(element.style, { left: `${offsetLeft}px`, top: `${offsetTop}px`, width: `${offsetWidth}px`, height: `${offsetHeight}px` });
  // Nothing in the picture may be found by its name or its number: those belong to the real page.
  for (const part of element.querySelectorAll('*')) for (const name of ['id', 'data-testid', 'name', 'role', 'for', 'autofocus']) part.removeAttribute(name);
  // A code that is shown once is gone the moment its sheet closes: its picture holds dots.
  for (const secret of element.querySelectorAll('[data-secret]')) secret.textContent = '•'.repeat(secret.textContent.length);
  // What was typed is not part of the markup. A secret stays one: only its length is drawn.
  const typed = dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
  element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select').forEach((field, index) => {
    const from = typed[index];
    if (!from) return;
    field.value = from.type === 'password' ? '0'.repeat(from.value.length) : from.value;
    if (field instanceof HTMLInputElement && from instanceof HTMLInputElement) field.checked = from.checked;
  });
  const dim = Number.parseFloat(getComputedStyle(dialog, '::backdrop').opacity);
  return { element, scrolled: dialog.scrollTop, within: [...dialog.querySelectorAll(SCROLLS)].map((part) => [part.scrollLeft, part.scrollTop]), opacity: Number(now.opacity), dim: Number.isNaN(dim) ? 1 : dim };
}

function fade({ element, scrolled, within, opacity, dim }: Picture): void {
  document.body.append(element);
  element.showPopover();
  element.scrollTop = scrolled;
  within.forEach(([left, top], index) => element.querySelectorAll(SCROLLS)[index]?.scrollTo({ left, top, behavior: 'instant' }));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const timing: KeyframeAnimationOptions = { duration: reduced ? LEAVE_REDUCED_MS : LEAVE_MS, easing: EASE_IN, fill: 'forwards' };
  // The one that rises from the bottom edge goes back there.
  const down = !reduced && element.classList.contains('legal');
  if (down) timing.duration = LEAVE_DOWN_MS;
  const away = reduced ? { opacity: 0 } : down ? { opacity: 1, translate: '0 100%', scale: '1' } : { opacity: 0, translate: '0 8px', scale: '0.99' };
  const from = reduced ? { opacity } : { opacity, translate: '0 0', scale: '1' };
  element.animate([{ opacity: dim }, { opacity: 0 }], { ...timing, pseudoElement: '::backdrop' });
  const leaving = endInTime(element.animate([from, away], timing), Number(timing.duration));
  const remove = () => element.remove();
  leaving.finished.then(remove, remove);
}
