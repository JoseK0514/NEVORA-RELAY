// Turns the words in content.mjs into pieces that a screen can show without knowing how they are written.
import { approved, pages, written } from './content.mjs';

const PIECE = /\*\*(.+?)\*\*|\{\{(.+?)\}\}|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;

/** A line as runs: { text } and, where it applies, bold, open (not decided yet) or an address to write to. */
export function runs(line) {
  const out = [];
  let at = 0;
  for (const m of line.matchAll(PIECE)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index) });
    if (m[1]) out.push({ text: m[1], bold: true });
    else if (m[2]) out.push({ text: m[2], open: true });
    else out.push({ text: m[3], mail: m[3] });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}

const blocks = (body) =>
  body.flatMap((b) => {
    if (typeof b === 'string') return [{ kind: 'text', runs: runs(b) }];
    if (b.list) return b.list.map((line) => ({ kind: 'item', runs: runs(line) }));
    return b.steps.map((line, i) => ({ kind: 'step', number: i + 1, runs: runs(line) }));
  });

export const ORDER = ['privacy', 'terms', 'support'];

/** Everything, ready to show: { approved, written, pages: [{ id, en, es }] }. */
export function legal(source = { approved, written, pages }) {
  const { approved: day, written: date, pages: texts } = source;
  const page = (p) => ({ title: p.title, intro: p.intro, sections: p.sections.map(([id, heading, body]) => ({ id, heading, blocks: blocks(body) })) });
  return { approved: day, written: date, pages: ORDER.map((id) => ({ id, en: page(texts[id].en), es: page(texts[id].es) })) };
}

/** What stands in the way of showing this to people. */
export function problems(l = legal()) {
  const found = [];
  for (const p of l.pages) {
    const shape = (x) => x.sections.map((s) => `${s.id}:${s.blocks.map((b) => `${b.kind}${b.runs.filter((r) => r.open).length}`).join()}`).join(' ');
    if (shape(p.en) !== shape(p.es)) found.push(`${p.id}: English and Spanish do not have the same parts`);
    if (!l.approved) continue;
    for (const lang of ['en', 'es'])
      for (const s of p[lang].sections)
        for (const b of s.blocks) for (const r of b.runs) if (r.open) found.push(`${p.id} (${lang}, ${s.heading}) is approved but still open: ${r.text}`);
  }
  if (l.approved && !/^\d{4}-\d\d-\d\d$/.test(l.approved)) found.push('approved is not a day like 2027-01-31');
  return found;
}
