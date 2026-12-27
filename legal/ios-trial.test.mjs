import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { iosTrial } from './content.mjs';
import { publicPages } from './html.mjs';
import { legal, problems } from './text.mjs';

test('the approved trial includes exactly three bilingual pages and a support link on each', () => {
  const trial = legal(iosTrial);
  assert.equal(trial.approved, '2026-12-27');
  assert.deepEqual(problems(trial), []);
  const pages = publicPages(trial);
  assert.deepEqual(Object.keys(pages).sort(), ['es/privacy', 'es/support', 'es/terms', 'privacy', 'support', 'terms']);
  for (const [path, html] of Object.entries(pages)) {
    assert.ok(html.includes('href="mailto:support@thevelani.com"'), path);
    assert.ok(html.includes(path.startsWith('es/') ? '30 de diciembre de 2026' : 'December 30, 2026') || path.endsWith('support'), path);
    assert.doesNotMatch(html, /<script|<form|\{\{|class="draft"/i, path);
  }
});

test('the trial and production resources are separate and each matches its own source', () => {
  const read = (file) => JSON.parse(readFileSync(new URL('../ios/' + file, import.meta.url), 'utf8'));
  const production = read('Relay/Resources/Legal.json');
  const trial = read('Config/Trial/Legal.json');
  assert.deepEqual(production, legal());
  assert.deepEqual(trial, legal(iosTrial));
  assert.notDeepEqual(production.pages, trial.pages);
});
