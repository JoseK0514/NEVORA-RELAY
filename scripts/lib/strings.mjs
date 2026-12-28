#!/usr/bin/env node
// Builds and checks the Spanish string catalog for the app.
//
//   node scripts/lib/strings.mjs write             rebuild ios/Relay/Resources/Localizable.xcstrings from spanish.mjs
//   node scripts/lib/strings.mjs check             the catalog matches the table, every translation keeps its
//                                                  placeholders, and every string in the sources of the app has one
//   node scripts/lib/strings.mjs check <folder>    the same, and also against the keys the Swift compiler
//                                                  extracted during a build (the .stringsdata files under <folder>)
//   node scripts/lib/strings.mjs list <folder>     every key the compiler extracted, by source, as JSON
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPANISH, REQUIRED_SOURCES } from './spanish.mjs';

/** On the testing tools that only a debug build has. */
const TESTING_TOOLS = new Set([
  'Simulated POS',
  'Sends synthetic tickets through the same intake path a real POS would use. Not part of release builds.',
  'Sends one synthetic ticket from the Simulated POS through the same intake path a real POS uses. Not part of release builds.',
]);

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const catalogPath = join(root, 'ios/Relay/Resources/Localizable.xcstrings');
const sourceRoot = join(root, 'ios/Relay');

function catalog() {
  const strings = {};
  for (const key of Object.keys(SPANISH).sort()) {
    strings[key] = { localizations: { es: { stringUnit: { state: 'translated', value: SPANISH[key] } } } };
  }
  // The same layout Xcode writes, so opening the catalog in Xcode does not rewrite every line.
  return `${JSON.stringify({ sourceLanguage: 'en', strings, version: '1.0' }, null, 2).replace(/": /g, '" : ')}\n`;
}

const placeholders = (text) => (text.match(/%(?:\d+\$)?(?:lld|@|d)/g) ?? []).map((p) => p.replace(/\d+\$/, '')).sort().join(' ');

function swiftFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? swiftFiles(path) : name.endsWith('.swift') ? [path] : [];
  });
}

/// String literals that reach the screen in a Swift source, with each interpolation as a wildcard:
/// which placeholder an interpolation becomes depends on its type, which only the compiler knows.
function literals(path) {
  const source = readFileSync(path, 'utf8');
  const starts = /(?:String\(localized:\s*|Text\(|Label\(|Button\(|Section\(|\.navigationTitle\(|ContentUnavailableView\(|TextField\(|SecureField\(|Toggle\(|Picker\(|\.accessibilityLabel\(|\.accessibilityHint\(|\.accessibilityValue\(|LabeledContent\(|DisclosureGroup\(|NavigationLink\(|\? |: )"/g;
  const found = [];
  for (let m = starts.exec(source); m; m = starts.exec(source)) {
    let i = m.index + m[0].length;
    let text = '';
    let ok = true;
    while (i < source.length && source[i] !== '"') {
      if (source[i] === '\n') { ok = false; break; }
      if (source[i] === '\\' && source[i + 1] === '(') {
        let depth = 1;
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === '(') depth += 1;
          if (source[i] === ')') depth -= 1;
          i += 1;
        }
        text += '\u0000';
      } else if (source[i] === '\\') {
        text += source[i + 1];
        i += 2;
      } else {
        text += source[i];
        i += 1;
      }
    }
    const before = source.slice(Math.max(0, m.index - 40), m.index + m[0].length);
    if (!ok || /verbatim:\s*"$|systemImage:\s*"$|accessibilityIdentifier\("$/.test(before)) continue;
    if (/^[\s\u0000·×,.:()#-]*$/.test(text)) continue; // nothing but placeholders and punctuation
    const lineStart = source.lastIndexOf('\n', m.index) + 1;
    const wholeLine = source.slice(lineStart, source.indexOf('\n', m.index));
    if (/^\s*\/\//.test(wholeLine)) continue; // a comment
    // A ternary's branches count only on a line that is a ternary, and only when they hold words.
    if (/^[?:] "$/.test(m[0]) && (!/ \? /.test(wholeLine) || !/[a-z] [a-z]|^[A-Z][a-z]+$/.test(text))) continue;
    found.push({ text, line: source.slice(0, m.index).split('\n').length });
  }
  return found;
}

const asPattern = (text) => new RegExp(`^${text.split('\u0000').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '%%')).join('%(?:lld|@)')}$`);

function extractedKeys(folder, sources = REQUIRED_SOURCES) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else if (name.endsWith('.stringsdata')) files.push(path);
    }
  };
  walk(folder);
  const keys = new Map();
  const collect = (value, file) => {
    if (Array.isArray(value)) for (const item of value) collect(item, file);
    else if (value && typeof value === 'object') {
      if (typeof value.key === 'string') keys.set(value.key, file);
      for (const item of Object.values(value)) collect(item, file);
    }
  };
  const wanted = files.filter((file) => !sources || sources.includes(`${basename(file, '.stringsdata')}.swift`));
  for (const file of wanted) collect(JSON.parse(readFileSync(file, 'utf8')), basename(file));
  return { keys, files: wanted.length, all: files.length };
}

const [command, folder] = process.argv.slice(2);
if (command === 'write') {
  writeFileSync(catalogPath, catalog());
  console.log(`Wrote ${Object.keys(SPANISH).length} Spanish strings to ios/Relay/Resources/Localizable.xcstrings`);
} else if (command === 'list' && folder) {
  const bySource = {};
  for (const [key, file] of extractedKeys(folder, null).keys) (bySource[basename(file, '.stringsdata')] ??= []).push(key);
  console.log(JSON.stringify(bySource, null, 2));
} else if (command === 'check') {
  const problems = [];
  if (!existsSync(catalogPath) || readFileSync(catalogPath, 'utf8') !== catalog()) {
    problems.push('ios/Relay/Resources/Localizable.xcstrings is not what scripts/lib/spanish.mjs builds. Run: node scripts/lib/strings.mjs write');
  }
  for (const [key, value] of Object.entries(SPANISH)) {
    if (/\b(demo|sample|synthetic|simulat\w*)\b/i.test(key) && !TESTING_TOOLS.has(key)) problems.push(`Nobody using the app reads about demos or samples: “${key}”`);
    if (!value.trim()) problems.push(`No Spanish for: ${key}`);
    if (placeholders(key) !== placeholders(value)) problems.push(`Placeholders differ: “${key}” → “${value}”`);
    const positional = (value.match(/%\d+\$/g) ?? []).length;
    const total = (value.match(/%(?:\d+\$)?(?:lld|@|d)/g) ?? []).length;
    if (total > 1 && positional !== total) problems.push(`Number every placeholder (%1$@, %2$lld) when there is more than one: “${value}”`);
  }
  const keys = Object.keys(SPANISH);
  let checked = 0;
  for (const path of swiftFiles(sourceRoot).filter((file) => REQUIRED_SOURCES.includes(basename(file)))) {
    for (const { text, line } of literals(path)) {
      checked += 1;
      const pattern = asPattern(text);
      if (!keys.some((key) => pattern.test(key))) problems.push(`${basename(path)}:${line} has no Spanish: “${text.replaceAll('\u0000', '…')}”`);
    }
  }
  let compiled = '';
  if (folder) {
    const { keys: extracted, files, all } = extractedKeys(folder);
    if (files === 0) problems.push(`No extracted strings found under ${folder} for the sources of the app (${all} .stringsdata files in all).`);
    for (const [key, file] of extracted) {
      // A number alone ("%lld") has letters only in its placeholder.
      if (/\p{L}{2}/u.test(key.replace(/%(\d+\$)?(@|l{0,2}[diuxf]|\.\d+l?f)/g, '')) && !(key in SPANISH)) problems.push(`${file}: the compiler extracted a string with no Spanish: “${key}”`);
    }
    compiled = `, ${extracted.size} keys extracted by the compiler from ${files} sources`;
  }
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} problem(s) with the Spanish strings.`);
    process.exit(1);
  }
  console.log(`Spanish strings: ${keys.length} in the catalog, ${checked} literals found in ${REQUIRED_SOURCES.length} sources${compiled}. All translated.`);
} else {
  console.error('Usage: node scripts/lib/strings.mjs write | check [build folder] | list <build folder>');
  process.exit(2);
}
