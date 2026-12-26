// A release build must not contain the testing tools or a local address. The same words are looked
// for in the development build first, so this cannot pass because it looks for the wrong thing.
//
//   npm run build && npm run build:development && node e2e/release.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { legal } from '../../legal/text.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = ['simpos-new-ticket', 'more-simpos', 'send-test-ticket', 'dev/sim'];
/** The privacy policy, the terms and support: a draft is never in a release build, an approved text always is. */
const LEGAL = ['1654 Calle Tulipan', 'support@thevelani.com'];
const NEVER = ['relay-demo', '127.0.0.1', 'localhost:'];

function read(folder) {
  const files = readdirSync(join(WEB, folder), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  return { names: files.map((f) => f.name), text: files.map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n') };
}

const release = read('dist');
const development = read('dist-development');
const { approved } = legal();
const problems = [
  ...LEGAL.filter((word) => !development.text.includes(word)).map((word) => `“${word}” is not in the development build either, so looking for it proves nothing`),
  ...LEGAL.filter((word) => release.text.includes(word) !== (approved !== null)).map((word) => `“${word}” is ${approved ? 'missing from' : 'a draft and still in'} the release build`),
  ...TOOLS.filter((word) => !development.text.includes(word)).map((word) => `“${word}” is not in the development build either, so looking for it proves nothing`),
  ...[...TOOLS, ...NEVER].filter((word) => release.text.includes(word)).map((word) => `“${word}” is in the release build`),
  ...release.names.filter((name) => name.endsWith('.map')).map((name) => `${name}: a release build carries no source maps`),
];
for (const problem of problems) console.error(problem);
if (problems.length === 0) console.log(`Passed: ${TOOLS.length * 2 + LEGAL.length * 2 + NEVER.length + 1} checks`);
process.exitCode = problems.length === 0 ? 0 : 1;
