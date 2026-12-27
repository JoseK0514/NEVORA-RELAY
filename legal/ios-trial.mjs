// Produce only the six approved trial pages and their matching iOS resource.
// The production content and the ordinary web build keep their own approval.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { iosTrial } from './content.mjs';
import { publicPages } from './html.mjs';
import { legal, problems } from './text.mjs';

const trial = legal(iosTrial);
const errors = problems(trial);
if (!trial.approved || errors.length) throw new Error(errors.join('\n') || 'The trial notices need approval.');
const app = new URL('../ios/Config/Trial/Legal.json', import.meta.url);
const content = JSON.stringify(trial, null, 1) + '\n';
if (process.argv[2] === 'write') {
  mkdirSync(new URL('.', app), { recursive: true });
  writeFileSync(app, content);
} else if (process.argv[2] === 'check') {
  if (readFileSync(app, 'utf8') !== content) throw new Error('Regenerate the trial file with node legal/ios-trial.mjs write');
} else if (process.argv[2] === 'pages' && process.argv[3]) {
  const dir = process.argv[3];
  mkdirSync(dir);
  mkdirSync(join(dir, 'es'));
  for (const [path, html] of Object.entries(publicPages(trial))) {
    if (!/^(es\/)?(privacy|terms|support)$/.test(path)) throw new Error('Unexpected trial route');
    writeFileSync(join(dir, path + '.html'), html);
  }
  for (const asset of ['logo.svg', 'apple-touch-icon.png']) {
    copyFileSync(new URL('../web/public/' + asset, import.meta.url), join(dir, asset));
  }
  writeFileSync(join(dir, 'vercel.json'), JSON.stringify({
    cleanUrls: true,
    headers: [{ source: '/(.*)', headers: [
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" },
    ] }],
  }, null, 2));
} else throw new Error('Use write, check, or pages with a new output directory.');
