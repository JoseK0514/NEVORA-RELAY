// node legal/build.mjs write   writes what the iPhone and iPad app carries
// node legal/build.mjs check   fails if that is out of date, or if an approved text still has open decisions
import { readFileSync, writeFileSync } from 'node:fs';
import { legal, problems } from './text.mjs';

const APP = new URL('../ios/Relay/Resources/Legal.json', import.meta.url);
const now = `${JSON.stringify(legal(), null, 1)}\n`;
const found = problems();
if (process.argv[2] === 'write') writeFileSync(APP, now);
else if (process.argv[2] === 'check') {
  let there = '';
  try {
    there = readFileSync(APP, 'utf8');
  } catch {}
  if (there !== now) found.push('ios/Relay/Resources/Legal.json is out of date: run node legal/build.mjs write');
} else found.push('Say write or check.');
for (const f of found) console.error(f);
if (found.length === 0) console.log(`Legal texts: 3 pages in 2 languages, ${legal().approved ? `approved on ${legal().approved}` : 'a draft that no release build shows'}`);
process.exitCode = found.length ? 1 : 0;
