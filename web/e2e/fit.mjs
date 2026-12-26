// Whether everything on a screen fits: measured from what the browser laid out, line of text by
// line of text, so it holds for any language, size and length of name.

/** Runs in the page. `end` says whether the page (or the sheet) is scrolled to its end. Null while it is still moving. */
function look(end) {
  const out = new Set();
  const dialog = [...document.querySelectorAll('dialog[open]')].pop();
  const scope = dialog ?? document.body;
  // Something on its way to its place is measured once it is there, and an end only while it is the end.
  const travels = (move) => move.playState === 'running' && Number.isFinite(move.effect?.getComputedTiming().endTime) && move.effect.getKeyframes().some((at) => 'translate' in at || 'transform' in at || 'scale' in at);
  const scroller = dialog ?? document.scrollingElement;
  if (document.getAnimations().some(travels)) return null;
  if (end ? scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1 : scroller.scrollTop > 0) return null;
  const W = document.documentElement.clientWidth;
  const H = window.innerHeight;
  const short = (words) => `“${words.replace(/\s+/g, ' ').trim().slice(0, 36)}”`;
  const styles = new Map();
  const style = (el) => {
    let st = styles.get(el);
    if (!st) styles.set(el, (st = getComputedStyle(el)));
    return st;
  };
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  /** Words for a screen reader alone are cut to a dot on purpose. */
  const spokenOnly = (el) => {
    for (let n = el; n && n !== scope; n = n.parentElement) if (style(n).clipPath === 'inset(50%)') return true;
    return false;
  };
  /** What stays put while the rest scrolls. A message is on top for a moment and goes by itself: it hides nothing for good. */
  const layers = [...scope.querySelectorAll('*')].filter((el) => ['fixed', 'sticky'].includes(style(el).position) && shown(el) && el.getBoundingClientRect().height > 0);
  const bars = layers.filter((el) => !el.matches('.toast, .slow'));
  const barOf = (el) => layers.find((bar) => bar.contains(el)) ?? null;
  /** Rolled out of sight in a list or a strip that scrolls by itself. */
  const rolledAway = (el, r) => {
    for (let n = el.parentElement; n && n !== dialog && n !== document.body; n = n.parentElement) {
      const st = style(n);
      if (!/auto|scroll/.test(st.overflowX + st.overflowY)) continue;
      const b = n.getBoundingClientRect();
      if (r.right > b.right + 1 || r.left < b.left - 1 || r.bottom > b.bottom + 1 || r.top < b.top - 1) return true;
    }
    return false;
  };
  const meets = (a, b, dx = 1.5, dy = 1.5) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > dx && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > dy;

  // A box to tick gives its room to long words beside it unless it is told not to.
  for (const box of scope.querySelectorAll('.choice input')) {
    const { width, height } = box.getBoundingClientRect();
    if (shown(box) && Math.abs(width - height) > 0.5) out.add(`squeezed to ${Math.round(width)} by ${Math.round(height)}: the box beside ${short(box.closest('.choice').textContent)}`);
  }

  // Every line of text, where it was really drawn.
  const lines = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.textContent.trim() || !el || el.closest('option, script, style') || !shown(el) || spokenOnly(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0);
    const words = node.textContent;
    let box = el;
    while (style(box).display.startsWith('inline') && !/^inline-/.test(style(box).display) && box !== scope) box = box.parentElement;
    const own = box.getBoundingClientRect();
    for (const r of rects) {
      // The box of a line reaches above and below its letters.
      const slack = r.height * 0.22;
      const line = { node, el, words, left: r.left, right: r.right, top: r.top + slack, bottom: r.bottom - slack, bar: barOf(el) };
      if (!rolledAway(el, line)) lines.push(line);
      let across = true;
      let down = true;
      for (let n = el; n && n !== document.body && (across || down); n = n.parentElement) {
        const st = style(n);
        const b = n.getBoundingClientRect();
        const inner = { left: b.left + n.clientLeft, top: b.top + n.clientTop };
        inner.right = inner.left + n.clientWidth;
        inner.bottom = inner.top + n.clientHeight;
        if (st.overflowX !== 'visible' && across && !st.display.match(/^inline$/)) {
          const scrolls = ['auto', 'scroll'].includes(st.overflowX) && n !== dialog;
          if (scrolls) across = false;
          else if (line.left < inner.left - 1 || line.right > inner.right + 1) out.add(`cut off at the side: ${short(words)}`);
        }
        if (st.overflowY !== 'visible' && down && !st.display.match(/^inline$/)) {
          if (['auto', 'scroll'].includes(st.overflowY)) down = false;
          else if (line.top < inner.top - 1 || line.bottom > inner.bottom + 1) out.add(`cut off above or below: ${short(words)}`);
        }
      }
      if (line.left < own.left - 1.5 || line.right > own.right + 1.5) out.add(`runs out of its box: ${short(words)}`);
      if (across && (line.left < -0.5 || line.right > W + 0.5)) out.add(`runs off the screen: ${short(words)}`);
      if (line.top < own.top - r.height * 0.3 || line.bottom > own.bottom + r.height * 0.3) out.add(`taller than its box: ${short(words)}`);
    }
    // A short word goes to the next line in one piece, unless it alone takes most of the screen.
    if (rects.length > 1) {
      for (const word of words.matchAll(/(?<!\S)[^\s/-]{2,14}(?!\S)/gu)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const pieces = [...range.getClientRects()].filter((r) => r.width > 0.5);
        const wide = pieces.reduce((sum, r) => sum + r.width, 0);
        if (new Set(pieces.map((r) => Math.round(r.top))).size > 1 && wide < W * 0.6) out.add(`a short word is broken: “${word[0]}” in ${el.className || el.parentElement.className}`);
      }
    }
    if (style(el).overflowX === 'hidden' && el.scrollWidth > el.clientWidth + 1) out.add(`shortened with dots: ${short(words)}`);
  }

  // What a closed field shows on its one line.
  const ink = document.createElement('canvas').getContext('2d');
  for (const field of scope.querySelectorAll('select, input[placeholder], input[inputmode]')) {
    if (!shown(field)) continue;
    const st = style(field);
    const words = field.matches('select') ? (field.selectedOptions[0]?.textContent ?? '') : field.type === 'password' ? '' : field.value || field.placeholder;
    const drawn = field.matches('input') && !field.value ? getComputedStyle(field, '::placeholder') : st;
    ink.font = `${drawn.fontWeight} ${drawn.fontSize} ${drawn.fontFamily}`;
    const room = field.getBoundingClientRect().width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, side) => sum + parseFloat(st[side]), 0);
    if (ink.measureText(words).width > room + 1) out.add(`does not fit its field: ${short(words)}`);
  }

  // Controls. A switch or a radio button is pressed anywhere on its label.
  const controls = [...scope.querySelectorAll('button, a[href], input, select, textarea, label:has(input[type="radio"], input[type="checkbox"])')]
    .filter((el) => shown(el) && !(el.matches('input') && (el.closest('label:has(input[type="radio"], input[type="checkbox"])') || style(el).opacity === '0')))
    .map((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { el, left, right, top, bottom, bar: barOf(el), words: el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.dataset.testid || el.tagName };
    })
    .filter((control) => !rolledAway(control.el, control));
  for (const [i, a] of controls.entries()) {
    for (const b of controls.slice(i + 1)) {
      if (a.bar === b.bar && !a.el.contains(b.el) && !b.el.contains(a.el) && meets(a, b)) out.add(`controls overlap: ${short(a.words)} and ${short(b.words)}`);
    }
    for (const line of lines) {
      if (a.bar === line.bar && !a.el.contains(line.el) && meets(a, line)) out.add(`a control covers text: ${short(a.words)} on ${short(line.words)}`);
    }
  }
  const byTop = lines.toSorted((a, b) => a.top - b.top);
  for (const [i, a] of byTop.entries()) {
    for (let j = i + 1; j < byTop.length && byTop[j].top < a.bottom; j++) {
      const b = byTop[j];
      if (a.node !== b.node && a.bar === b.bar && meets(a, b)) out.add(`text on text: ${short(a.words)} and ${short(b.words)}`);
    }
  }
  const marks = [...scope.querySelectorAll('svg')].filter((el) => shown(el));
  for (const mark of marks) {
    const r = mark.getBoundingClientRect();
    const bar = barOf(mark);
    if (rolledAway(mark, r)) continue;
    for (const line of lines) if (line.bar === bar && meets(r, line, 2, 2)) out.add(`a symbol touches text: ${short(line.words)}`);
  }

  // Nothing is left behind a bar: at the end of the scroll nothing can be moved out from under
  // it, and before scrolling nothing is under what is at the top.
  for (const bar of bars) {
    const b = bar.getBoundingClientRect();
    const low = b.top + b.height / 2 > H / 2;
    if (b.height > H * 0.8 ? false : low !== end) continue;
    for (const thing of [...lines, ...controls]) {
      if (thing.bar !== bar && !thing.bar?.matches('.toast, .slow') && !(thing.bar && !end) && !thing.el.contains(bar) && meets(b, thing)) out.add(`behind a bar for good: ${short(thing.words)}`);
    }
    // What passes under a bar must not be readable through it. One without a colour of its own may
    // be all button: then that is what is seen.
    const fills = (el) => ['left', 'right', 'top', 'bottom'].every((side) => Math.abs(el.getBoundingClientRect()[side] - b[side]) < 1);
    const surface = bar.matches('.board-top') ? bar.firstElementChild : style(bar).backgroundColor === 'rgba(0, 0, 0, 0)' ? ([...bar.children].find(fills) ?? bar) : bar;
    const alpha = style(surface).backgroundImage.includes('gradient') ? 1 : Number(/^rgba\(.*, ([\d.]+)\)$/.exec(style(surface).backgroundColor)?.[1] ?? 1);
    if (!bar.closest('dialog') && alpha < (style(bar).position === 'fixed' ? 1 : 0.9)) out.add(`text shows through a bar: ${bar.className}`);
  }

  // A message lies over the page for a moment, but never on the words of the tabs or of another bar.
  for (const message of layers.filter((el) => el.matches('.toast, .slow'))) {
    const m = message.getBoundingClientRect();
    for (const line of lines) if (line.bar && line.bar !== message && meets(m, line)) out.add(`a message covers: ${short(line.words)}`);
  }

  if (document.documentElement.scrollWidth > W) out.add(`the page is ${document.documentElement.scrollWidth - W} wider than the screen`);
  if (dialog) {
    const d = dialog.getBoundingClientRect();
    if (d.left < 0 || d.top < 0 || d.right > W + 0.5 || d.bottom > H + 0.5) out.add('the sheet is larger than the screen');
    if (dialog.scrollWidth > dialog.clientWidth) out.add(`the sheet is ${dialog.scrollWidth - dialog.clientWidth} wider than itself`);
  }

  // The numbers of the ingredients end on one line down the screen, and so do their headings.
  const ends = new Map();
  for (const row of document.querySelectorAll('.s-stock')) {
    if (dialog || !shown(row) || style(row).display !== 'grid') continue;
    const cells = row.matches('.s-stock-head') ? [...row.children].slice(1) : row.querySelectorAll('.s-number');
    [...cells].forEach((cell, i) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      ends.set(i, [...(ends.get(i) ?? []), range.getBoundingClientRect().right]);
    });
  }
  for (const [i, column] of ends) if (Math.max(...column) - Math.min(...column) > 1) out.add(`column ${i + 1} of the ingredients does not line up`);
  return [...out];
}

const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
/** To the end, or to the top. Again until it stays there: a page that has just changed size may still be growing. */
const scrollTo = async (page, end) => {
  for (let last = null, still = 0; still < 2; ) {
    const now = await page.evaluate((end) => {
      const el = [...document.querySelectorAll('dialog[open]')].pop() ?? document.scrollingElement;
      el.scrollTo({ top: end ? el.scrollHeight : 0, behavior: 'instant' });
      return [el.scrollTop, el.scrollHeight, innerWidth, innerHeight].join();
    }, end);
    await settle(page);
    still = now === last ? still + 1 : 0;
    last = now;
  }
};

/** What does not fit at one end of the scroll. A list that arrives meanwhile moves the end, and a ticket may be gliding: then it is measured again. */
async function lookAt(page, end) {
  for (const until = Date.now() + 10_000; Date.now() < until; ) {
    await scrollTo(page, end);
    const found = await page.evaluate(look, end);
    if (found) return found;
  }
  throw new Error('The page did not come to rest.');
}

/** What does not fit on the screen as it is now, at the top and at the end of the scroll. Leaves it where it was. */
export async function misfits(page) {
  const was = await page.evaluate(() => ([...document.querySelectorAll('dialog[open]')].pop() ?? document.scrollingElement).scrollTop);
  const found = [...(await lookAt(page, true)), ...(await lookAt(page, false))];
  await page.evaluate((top) => ([...document.querySelectorAll('dialog[open]')].pop() ?? document.scrollingElement).scrollTo({ top, behavior: 'instant' }), was);
  return [...new Set(found)];
}
