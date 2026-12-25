import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SPANISH } from '../../scripts/lib/spanish.mjs';
import { fill, pickLanguage, setLanguage, t, translate } from '../src/i18n.ts';
import { WEB_SPANISH } from '../src/spanish-web.ts';

test('Spanish is chosen only when the browser asks for it first', () => {
  assert.equal(pickLanguage(['es-MX', 'en-US']), 'es');
  assert.equal(pickLanguage(['es']), 'es');
  assert.equal(pickLanguage(['en-US', 'es-US']), 'en');
  assert.equal(pickLanguage(['fr-FR']), 'en');
  assert.equal(pickLanguage([]), 'en');
});

test('placeholders are filled the way the iOS strings fill them', () => {
  assert.equal(fill('Start %lld %@', [2, 'Burger']), 'Start 2 Burger');
  assert.equal(fill('%2$@ before %1$@', ['a', 'b']), 'b before a');
  assert.equal(fill('%@ and %@', ['one']), 'one and %@', 'a missing value is left visible, never shown as "undefined"');
  assert.equal(translate('es', 'Start'), 'Empezar');
  assert.equal(translate('en', 'Start'), 'Start');
  assert.equal(translate('es', 'A sentence nobody translated'), 'A sentence nobody translated');
});

// Every sentence the screens can show must have Spanish: found by reading the source, so a new
// button cannot ship in English only.
test('every sentence in the web screens has Spanish', () => {
  const sources = [...readdirSync(new URL('../src/', import.meta.url)), ...readdirSync(new URL('../src/ui/', import.meta.url)).map((f) => `ui/${f}`)].filter((f) => /\.tsx?$/.test(f));
  const literal = /\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\$]|\\.)*)`)/g;
  const dynamic = /\bt\(\s*(?![`'"])[^)]/g;
  const missing: string[] = [];
  let found = 0;
  for (const file of sources) {
    if (file === 'i18n.ts') continue;
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    for (const match of text.matchAll(literal)) {
      const key = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\\(.)/g, '$1');
      found += 1;
      if (!(key in SPANISH) && !(key in WEB_SPANISH)) missing.push(`${file}: ${key}`);
    }
    assert.deepEqual([...text.matchAll(dynamic)].map((m) => `${file}: ${m[0]}`), [], 'every t( ) takes its sentence written out, so this check can see it');
  }
  assert.ok(found > 80, `expected to find the screens' sentences, found ${found}`);
  assert.deepEqual(missing, []);
});

test('the web-only Spanish adds to the shared table and never replaces it', () => {
  for (const key of Object.keys(WEB_SPANISH)) {
    assert.ok(!(key in SPANISH), `"${key}" is already in the shared table`);
    const placeholders = (s: string) => (s.match(/%(?:\d+\$)?(?:@|lld|d)/g) ?? []).sort();
    assert.deepEqual(placeholders(WEB_SPANISH[key]!), placeholders(key), `"${key}" keeps its placeholders`);
  }
});

test('t follows the chosen language', () => {
  setLanguage('es');
  assert.equal(t('Start %lld %@', 2, 'Burger'), translate('es', 'Start %lld %@', [2, 'Burger']));
  setLanguage('en');
  assert.equal(t('Start %lld %@', 2, 'Burger'), 'Start 2 Burger');
});
