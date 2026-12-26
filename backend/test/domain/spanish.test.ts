// Every sentence the server writes for a person has Spanish. The sentences are read from the sources, so a new
// refusal without a translation fails here instead of reaching a Spanish screen in English.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerInSpanish, inSpanish, OWN_PARTS, SENTENCES } from '../../src/spanish.ts';

const SRC = new URL('../../src/', import.meta.url).pathname;
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.ts') ? [join(dir, f.name)] : []));

/** The string literals of a source from `start` until its brackets close, with \0 where something is filled in. */
function literals(source: string, start: number): string[] {
  const found: string[] = [];
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i]!;
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      if (--depth <= 0) break;
    } else if (c === '/' && source[i + 1] === '/') i = source.indexOf('\n', i);
    else if (c === "'" || c === '"' || c === '`') {
      let text = '';
      for (i++; source[i] !== c; i++) {
        if (source[i] === '\\') text += source[++i];
        else if (c === '`' && source[i] === '$' && source[i + 1] === '{') {
          let inner = 1;
          const from = i + 2;
          for (i += 2; inner > 0; i++) {
            if (source[i] === '{') inner++;
            if (source[i] === '}') inner--;
          }
          i--;
          // A choice of words inside a sentence: each of them is part of one.
          const choice = /^[^?]*\? '([^']*)' : '([^']*)'$/s.exec(source.slice(from, i));
          text += choice ? `⟦${choice[1]}¦${choice[2]}⟧` : '\0';
        } else text += source[i];
      }
      found.push(text);
    }
  }
  return found;
}

/** A sentence for each choice of words in it. */
const spelledOut = (text: string): string[] => {
  const choice = /⟦([^¦]*)¦([^⟧]*)⟧/.exec(text);
  return choice ? [choice[1]!, choice[2]!].flatMap((word) => spelledOut(text.replace(choice[0], () => word))) : [text];
};
/** Built from a name each time: "… was not found." is checked name by name, and a payload's fault is part of a longer text. */
const BUILT = ['\0 was not found.', 'Invalid \0 payload\0'];
const isSentence = (text: string) =>
  !BUILT.includes(text) && /\p{L}{2}.* |^\p{Lu}\p{Ll}+/u.test(text.replaceAll('\0', '')) && !/^[A-Z_]+$/.test(text) && !/\b(SELECT|INSERT|UPDATE|DELETE|WHERE|FROM)\b/.test(text);
const known = Object.keys(SENTENCES).map(
  (key) =>
    new RegExp(
      `^${key
        .split('%@')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`,
      's',
    ),
);
const has = (text: string) => text in SENTENCES || known.some((pattern) => pattern.test(text.replaceAll('\0', 'x')));

test('every refusal has Spanish', () => {
  const starts = /\b(?:badRequest|unauthorized|forbidden|conflict|unprocessable|unavailable|RelayError|QuantityError|UnitError|PermanentJobError|refusal)\(/g;
  const missing: string[] = [];
  let seen = 0;
  for (const file of files(SRC)) {
    if (file.includes('/simulator/')) continue;
    const source = readFileSync(file, 'utf8');
    for (const m of source.matchAll(starts))
      for (const text of literals(source, m.index + m[0].length - 1)
        .filter(isSentence)
        .flatMap(spelledOut)) {
        seen++;
        if (!has(text)) missing.push(`${file.slice(SRC.length)}: ${text.replaceAll('\0', '…')}`);
      }
    for (const m of source.matchAll(/\bnotFound\('([^']+)'\)/g)) if (!has(`${m[1]} was not found.`)) missing.push(`${file.slice(SRC.length)}: ${m[1]} was not found.`);
  }
  assert.ok(seen > 150, `the check reads the sources: ${seen} sentences`);
  assert.deepEqual(missing, []);
});

test('every step of Setup, everything that needs attention and an order’s history has Spanish', () => {
  const missing: string[] = [];
  let seen = 0;
  for (const name of ['app/queries/management.ts', 'app/queries/board.ts', 'app/readiness.ts', 'app/kitchen.ts', 'app/stock.ts', 'app/order-apply.ts', 'app/integration.ts']) {
    const source = readFileSync(join(SRC, name), 'utf8');
    for (const m of source.matchAll(/\b(?:title|detail|summary|text):\s*(?!string\b)|const summary = |reasons\.(?:push|unshift)|function movementText/g)) {
      // The value ends at a comma or a semicolon outside brackets.
      let end = m.index + m[0].length;
      if (m[0].startsWith('function')) end = source.indexOf('\n}', end);
      else
        for (let depth = 0, quote = ''; end < source.length; end++) {
          const c = source[end]!;
          if (quote) {
            if (c === '\\') end++;
            else if (c === quote) quote = '';
          } else if (c === "'" || c === '`') quote = c;
          else if ('([{'.includes(c)) depth++;
          else if (')]}'.includes(c) && --depth < 0) break;
          else if (depth === 0 && (c === ',' || c === ';')) break;
        }
      const value = source.slice(m.index + m[0].length, end);
      if (/^\s*[{]/.test(value)) continue;
      for (const text of literals(`(${value})`, 0).filter(isSentence).flatMap(spelledOut)) {
        seen++;
        if (!has(text)) missing.push(`${name}: ${text.replaceAll('\0', '…')}`);
      }
    }
  }
  assert.ok(seen > 60, `the check reads the sources: ${seen} sentences`);
  assert.deepEqual(missing, []);
});

test('what a POS connection cannot do has Spanish', () => {
  for (const file of files(join(SRC, 'adapters')))
    for (const m of readFileSync(file, 'utf8').matchAll(/limitations: \[/g))
      for (const text of literals(readFileSync(file, 'utf8'), m.index + m[0].length - 1)) assert.ok(has(text), text);
});

test('what is filled in stays in its place', () => {
  const count = (s: string) => (s.match(/%(?:\d+\$)?@/g) ?? []).length;
  for (const [english, spanish] of Object.entries(SENTENCES)) {
    assert.ok(count(spanish) <= count(english), english);
    if (count(english) > 1 && count(spanish) > 1 && /\$@/.test(spanish)) assert.equal((spanish.match(/%\d+\$@/g) ?? []).length, count(spanish), `number all of them: ${english}`);
  }
  assert.equal(inSpanish('Too many attempts. Try again in 30 seconds.'), 'Demasiados intentos. Intenta de nuevo en 30 segundos.');
  assert.equal(inSpanish('Ground beef on-hand is below zero (-2). Count or receive stock.'), 'Ground beef está por debajo de cero (-2). Cuéntalo o registra una entrega.');
  assert.equal(inSpanish('Item stopped (thrown away): it fell'), 'Plato detenido (se tiró): it fell');
  assert.equal(inSpanish('Kept as made: fine · replaced by a later change in the POS'), 'Se dejó como estaba: fine · reemplazado por un cambio posterior del punto de venta');
  assert.equal(
    inSpanish('"kg" measures mass but this ingredient is tracked by count. Add an approved ingredient-specific conversion first.'),
    '“kg” mide peso, pero este ingrediente se lleva por unidades. Primero agrega una conversión para este ingrediente.',
  );
  assert.equal(inSpanish('This task is already preparing.'), 'Este trabajo ya está en preparación.');
  assert.equal(inSpanish('Simulated POS connected'), 'Simulated POS: conectado');
  for (const [sentence, own] of Object.entries(OWN_PARTS)) assert.ok(sentence in SENTENCES && own.every((n) => n <= count(sentence)), sentence);
  assert.equal(inSpanish('Something nobody translated'), 'Something nobody translated');
});

test('a restaurant’s name may look like part of the sentence', () => {
  assert.equal(inSpanish('Tea time · Lunch · New York time · day starts at 04:00'), 'Tea time · Lunch · hora de New York · el día empieza a las 04:00');
});

test('names, notes and reasons are never touched', () => {
  assert.equal(inSpanish('A station named “kitchen” already exists.'), 'Ya existe una estación llamada “kitchen”.');
  assert.equal(inSpanish('Kept as made: manager'), 'Se dejó como estaba: manager');
  assert.equal(inSpanish('Replacement sent to the kitchen: ready'), 'Reposición enviada a la cocina: ready');
  const order = { id: 'x', kitchenState: 'ready', summary: '1 × Breakfast items' };
  assert.deepEqual(answerInSpanish({ orders: [order] }), { orders: [order] });
  const answer = {
    name: 'Order handed off',
    note: 'Not connected',
    at: new Date(0),
    steps: [{ key: 'pos_connect', title: 'Connect the POS', detail: 'Not connected', done: false }],
    limitations: ['Sample orders for the demo restaurant only. No POS is connected.'],
    none: null,
  };
  assert.deepEqual(answerInSpanish(answer), {
    ...answer,
    steps: [{ key: 'pos_connect', title: 'Conectar el punto de venta', detail: 'Sin conectar', done: false }],
    limitations: ['Solo órdenes de muestra para el restaurante de prueba. No hay ningún punto de venta conectado.'],
  });
});
