#!/usr/bin/env node
// The owner's and the manager's side in Spanish (relay_test_webspanish): every screen, every sheet,
// the pages before signing in, the demo and what is there only for a moment. Nothing on them is in
// English but what people typed, and nothing is cut off on a tablet, a phone or a small phone, with
// the browser's text at 100% and at 200%.
//
//   npm run build:development && npm run e2e:spanish
import { englishOn } from './english.mjs';
import { prepare, rounds, SHAPES, twice } from './layout.e2e.mjs';
import { check, run, say } from './lib.mjs';

/** What people wrote in this restaurant: names, notes and reasons stay as they were typed. These read like Relay's own words. */
const TYPED = ['Demo restaurant', 'Main', 'Grill', 'Fryer', 'Pickup', 'Brisket by weight', 'Add cheese', 'Wilted at open', 'Sauce on the side, please', 'Port of Spain', 'Isle of Man'];

await run({ name: 'spanish', database: 'relay_test_webspanish' }, async (browser, out) => {
  const large = await twice(browser);
  try {
    say('== A kitchen in the middle of its day');
    const now = await prepare();
    const misfits = [];
    const english = new Map();
    let looked = 0;
    const go = rounds({ 'text 100%': browser, 'text 200%': large }, now, out, {
      language: 'es-MX',
      // The simulator is a testing tool: in English on purpose, and in no release build.
      only: (name) => !name.startsWith('/setup/simulated-pos'),
      shapes: { tablet: SHAPES['tablet upright'], phone: SHAPES.phone, 'small phone': SHAPES['small phone'] },
      shots: process.env.RELAY_SHOTS === '1',
      misfit: (where, what) => {
        misfits.push(`${where}: ${what}`);
        say(`  misfit  ${where}: ${what}`);
      },
      look: async (page, where) => {
        looked += 1;
        if ((await page.evaluate(() => document.documentElement.lang)) !== 'es') english.set(`${where}: the page says it is not in Spanish`, where);
        for (const what of await englishOn(page, TYPED)) {
          if (!english.has(what)) say(`  English  ${where}: ${what}`);
          english.set(what, where);
        }
      },
    });
    const queue = [
      () => go.owner('text 100%', false),
      () => go.owner('text 200%', false),
      () => go.manager('text 100%'),
      () => go.beginnings('text 100%').then(() => go.beginnings('text 200%')),
      () => go.moments('text 100%'),
      () => go.demo('text 100%'),
    ];
    await Promise.all([0, 1, 2].map(async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await next();
    }));
    check(english.size === 0, `on ${looked} screens and sizes everything is in Spanish but what people typed${english.size ? `: ${english.size} are not` : ''}`);
    check(misfits.length === 0, `on ${go.looked()} of them nothing is cut off, shortened, on top of something else, behind a bar or wider than the screen${misfits.length ? `: ${misfits.length} do not fit` : ''}`);
  } finally {
    await large.close();
  }
});
