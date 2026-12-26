// Finds English on a page that should be in Spanish: every sentence of Relay's own that has Spanish,
// the kitchen's, the owner's and the server's, and the small words no Spanish sentence has.
import { SPANISH } from '../../scripts/lib/spanish.mjs';
import { SENTENCES } from '../../backend/src/spanish.ts';
import { WEB_SPANISH } from '../src/spanish-web.ts';

const HOLE = /%(?:\d+\$)?(?:@|lld)/;
const HOLES = new RegExp(HOLE, 'g');
const plain = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const letters = (sentence) => sentence.replace(HOLES, ' ').match(/\p{L}+/gu) ?? [];

/** Sentences of three words and more are found inside others; shorter ones only by themselves ("Main" is also a place). */
const sentences = Object.entries({ ...SENTENCES, ...SPANISH, ...WEB_SPANISH })
  .filter(([english, spanish]) => letters(english).length > 0 && english !== spanish)
  .map(([english]) => {
    const said = english.split(HOLE).map(plain).join('.{0,200}?');
    return { english, found: letters(english).length > 2 ? new RegExp(`(?<!\\p{L})${said}(?!\\p{L})`, 'su') : new RegExp(`^${said}$`, 'su') };
  });
const WORDS = /(?<!\p{L})(the|and|of|your|you|with|this|that|is|are|was|were|has|have|from|for|not|by|at|on|in|to|it|or|an|be|ago|after|before|until|every|all)(?!\p{L})/iu;

/** Everything said on the page, on screen and for a screen reader. */
const said = () => {
  const out = [document.title];
  const top = [...document.querySelectorAll('dialog[open]')].pop() ?? document.body;
  const all = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
  // A sentence may have bold words or a link in it, so what is read is the whole of its line as well.
  for (let node = all.nextNode(); node; node = all.nextNode()) if (node.textContent.trim() && !node.parentElement.closest('script, style')) out.push(node.textContent, node.parentElement.textContent);
  for (const el of [top, ...top.querySelectorAll('*')]) {
    for (const name of ['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'placeholder', 'title', 'alt']) if (el.getAttribute(name)) out.push(el.getAttribute(name));
  }
  return [...new Set(out.map((text) => text.replace(/\s+/g, ' ').trim()))].filter((text) => /\p{L}{2}/u.test(text));
};

/** What on the page is English, leaving out `typed`: names, notes and reasons as people wrote them. */
export async function englishOn(page, typed) {
  const written = [...typed].sort((a, b) => b.length - a.length);
  const found = new Map();
  for (const text of await page.evaluate(said)) {
    const own = written.reduce((rest, name) => rest.replaceAll(name, '~'), text.replace(/\S+@\S+/g, '~'));
    if (text.length > 600 || !/\p{L}{2}/u.test(own)) continue;
    const known = sentences.find((sentence) => sentence.found.test(own))?.english ?? own.match(WORDS)?.[0];
    if (known) found.set(text, known);
  }
  return [...found].map(([text, known]) => `“${text.slice(0, 140)}”${known === text ? '' : ` (${known})`}`);
}
