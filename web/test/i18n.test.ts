import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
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
  assert.equal(translate('es', 'Last updated at %@.', ['3:27 a.m.']), 'Última actualización: 3:27 a.m.', 'one full stop at the end, not two');
  assert.equal(translate('en', 'Last updated at %@.', ['3:27 AM']), 'Last updated at 3:27 AM.');
  assert.equal(translate('es', 'A sentence nobody translated'), 'A sentence nobody translated');
});

// The rest reads the source itself: the kitchen's screens, the shared parts and the owner's side.
const FOLDERS = ['', 'ui/', 'owner/', 'owner/day/', 'owner/stock/'];
const SOURCES = FOLDERS.flatMap((folder) => readdirSync(new URL(`../src/${folder}`, import.meta.url)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${folder}${f}`)).filter((f) => f !== 'i18n.ts');
const parsed = SOURCES.map((file) => {
  const source = ts.createSourceFile(file, readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return { file, source };
});
/** t( ) and tx( ), which is the same with bold words or links in it. */
const translating = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^tx?$/.test(node.expression.text);
const walk = (node: ts.Node, look: (node: ts.Node) => boolean | void) => {
  if (look(node) !== false) ts.forEachChild(node, (child) => walk(child, look));
};
const where = (file: string, node: ts.Node) => `${file}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

// Every sentence the screens can show must have Spanish, so a new button cannot ship in English only.
test('every sentence in the web screens has Spanish', () => {
  const missing: string[] = [];
  const hidden: string[] = [];
  const keys = new Set<string>();
  for (const { file, source } of parsed) {
    walk(source, (node) => {
      if (!translating(node)) return;
      const key = node.arguments[0];
      if (key && ts.isStringLiteralLike(key)) {
        keys.add(key.text);
        if (!(key.text in SPANISH) && !(key.text in WEB_SPANISH)) missing.push(`${where(file, node)}: ${key.text}`);
      } else if (file !== 'ui/words.tsx') hidden.push(`${where(file, node)}: ${node.getText()}`);
    });
  }
  assert.deepEqual(hidden, [], 'every t( ) takes its sentence written out, so this check can see it');
  assert.ok(keys.size > 1300, `expected to find the screens' sentences, found ${keys.size}`);
  assert.deepEqual(missing, []);
  assert.deepEqual(Object.keys(WEB_SPANISH).filter((key) => !keys.has(key)), [], 'the web-only table has nothing that no screen says');
});

test('no sentence is chosen before the language is known', () => {
  const early: string[] = [];
  for (const { file, source } of parsed) {
    walk(source, (node) => {
      if (ts.isFunctionLike(node)) return false;
      if (translating(node)) early.push(`${where(file, node)}: ${node.getText()}`);
    });
  }
  assert.deepEqual(early, [], 't( ) runs inside a function, never while the file is read');
});

// Written beside t( ), not through it: what is a name, or is compared or sent and never shown as it is.
const NOT_SAID = new Set([
  'useOwner is only available inside the owner screens.',
  'Samsung Internet',
  // Sent to the server, or written by it, and translated where they are shown (day/words.ts).
  'Reviewed after restore', 'Discarded before finalizing', 'Closed by a manager: it was cooked.', 'Closed by a manager: it was not cooked.', 'Opening count', 'Start undone',
  'Start undone: the count already included this', 'Quantity reduced in the POS before cooking started.', 'Removed in the POS before cooking started.', 'The recipe was added.',
  'Removed from the order.', 'Item is now routed.', 'Queued again after the cause was fixed.', 'Balance returned to zero or above.', 'The POS connection is delivering orders again.',
  'Stock moved during the count and its timing could not be confirmed. Count again.', 'An earlier entry for this ingredient was corrected during the count. Count again.',
]);

/** The name of a browser on a computer, which is translated where it is shown, and a key to remember a list by. */
const NOT_TEMPLATES = /^`(\$\{browser\} on|older )/;

test('nothing on the owner’s side is said without t( )', () => {
  const bare: string[] = [];
  const said = new Set(['label', 'title', 'placeholder', 'aria-label', 'alt', 'hint', 'detail', 'text', 'confirm', 'cancel', 'message', 'empty', 'called', 'spoken']);
  for (const { file, source } of parsed) {
    // The simulator is a testing tool: in English here and on the iPhone, and in no release build.
    if (!file.startsWith('owner/') || file === 'owner/day/simpos.tsx') continue;
    walk(source, (node) => {
      if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return false;
      if (translating(node)) {
        for (const part of node.arguments.slice(1)) walk(part, look);
        return false;
      }
      return look(node);
    });
    function look(node: ts.Node): boolean | void {
      if (translating(node) || (ts.isJsxAttribute(node) && node.name.getText() === 'className')) return false;
      if (ts.isJsxText(node) && /\p{L}/u.test(node.text) && node.text.trim() !== 'Relay') bare.push(`${where(file, node)}: ${node.text.trim()}`);
      if (ts.isStringLiteralLike(node)) {
        const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText() : '';
        const sentence = /^\p{Lu}\S* \S/u.test(node.text) || /\p{L}[.…’?!]$/u.test(node.text);
        // The key of a sentence with bold words in it, handed to tx( ) by the part it belongs to.
        const key = node.text in SPANISH || node.text in WEB_SPANISH;
        if (((said.has(attribute) && /\p{L}/u.test(node.text)) || sentence) && !NOT_SAID.has(node.text) && !key) bare.push(`${where(file, node)}: ${node.text}`);
      }
      if (ts.isTemplateExpression(node)) {
        const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('\0');
        if (/(^|[\0 ])\p{L}{2,}[ \0]\p{L}|\p{L}{2,} \0|\0 \p{L}{2,}/u.test(text.replace(/\0\.\0/g, '\0')) && !NOT_TEMPLATES.test(node.getText())) bare.push(`${where(file, node)}: ${node.getText()}`);
      }
    }
  }
  assert.deepEqual(bare, []);
});

test('the web-only Spanish adds to the shared table and never replaces it', () => {
  for (const key of Object.keys(WEB_SPANISH)) {
    assert.ok(!(key in SPANISH), `"${key}" is already in the shared table`);
    const placeholders = (s: string) => (s.match(/%(?:\d+\$)?(?:@|lld|d)/g) ?? []);
    // Spanish may put them in another order, and then says which is which: %1$@ is the first of the English.
    const byPlace = placeholders(WEB_SPANISH[key]!).map((one, i) => ({ place: Number(one.match(/%(\d+)\$/)?.[1] ?? i + 1), kind: one.replace(/\d+\$/, '') })).sort((a, b) => a.place - b.place);
    assert.deepEqual(byPlace.map((one) => one.kind), placeholders(key), `"${key}" keeps its placeholders`);
    assert.deepEqual(byPlace.map((one) => one.place), byPlace.map((_, i) => i + 1), `"${key}" uses each of them once`);
  }
});

test('t follows the chosen language', () => {
  setLanguage('es');
  assert.equal(t('Start %lld %@', 2, 'Burger'), translate('es', 'Start %lld %@', [2, 'Burger']));
  setLanguage('en');
  assert.equal(t('Start %lld %@', 2, 'Burger'), 'Start 2 Burger');
});
