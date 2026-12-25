// A release build must not contain the testing tools or a local address. The same words are looked
// for in the development build first, so this cannot pass because it looks for the wrong thing.
//
//   npm run build && npm run build:development && node e2e/release.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = ['simpos-new-ticket', 'more-simpos', 'send-test-ticket', 'dev/sim'];
const NEVER = ['relay-demo', '127.0.0.1', 'localhost:'];

function read(folder) {
  const files = readdirSync(join(WEB, folder), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  return { names: files.map((f) => f.name), text: files.map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n') };
}

const release = read('dist');
const development = read('dist-development');
const problems = [
  ...TOOLS.filter((word) => !development.text.includes(word)).map((word) => `“${word}” is not in the development build either, so looking for it proves nothing`),
  ...[...TOOLS, ...NEVER].filter((word) => release.text.includes(word)).map((word) => `“${word}” is in the release build`),
  ...release.names.filter((name) => name.endsWith('.map')).map((name) => `${name}: a release build carries no source maps`),
];
for (const problem of problems) console.error(problem);
if (problems.length === 0) console.log(`Passed: ${TOOLS.length * 2 + NEVER.length + 1} checks`);
process.exitCode = problems.length === 0 ? 0 : 1;
