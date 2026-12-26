#!/usr/bin/env node
// The privacy policy, the terms and support: as a sheet that rises over the page and turns like a
// book, and as public pages of their own.
//
//   npm run build:development && npm run e2e:legal
import { join } from 'node:path';
import { check, eventually, focusOf, id, measure, OWNER, PHONE, run, say, sleep, TABLET, text, watch, WEB } from './lib.mjs';

const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(want)}${JSON.stringify(got) === JSON.stringify(want) ? '' : `, but got ${JSON.stringify(got)}`}`);
const box = (page) => id(page, 'legal').evaluate((d) => { const r = d.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom), at: d.querySelector('.legal-strip').scrollLeft / d.querySelector('.legal-strip').clientWidth }; });
const chosen = (page) => page.locator('[role=tab][aria-selected=true]').getAttribute('data-testid');

await run({ name: 'legal', database: 'relay_test_weblegal' }, async (browser, out) => {
  const open = async (screen, who, url) => {
    const page = await (await browser.newContext(screen)).newPage();
    watch(page, who);
    await page.goto(url);
    return page;
  };
  const look = async (page, name) => {
    await sleep(500);
    await page.screenshot({ path: join(out, `${name}.png`) });
    await measure(page, name);
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(350);
    await page.screenshot({ path: join(out, `${name}-dark.png`) });
    await measure(page, `${name}, dark`);
    await page.emulateMedia({ colorScheme: 'light' });
  };

  for (const [kind, screen] of [['phone', PHONE], ['tablet', TABLET]]) {
    say(`== The sheet on a ${kind}`);
    const page = await open({ ...screen, locale: 'en-US' }, kind, OWNER);
    await id(page, 'legal-terms').waitFor();
    // Its whole way up is recorded: it only ever moves up, and ends at the bottom edge.
    await page.evaluate(() => {
      window.tops = [];
      const each = () => {
        const d = document.querySelector('dialog.legal');
        if (d?.open) window.tops.push(d.getBoundingClientRect().top);
        if (window.tops.length < 600) requestAnimationFrame(each);
      };
      requestAnimationFrame(each);
    });
    await id(page, 'legal-terms').click();
    await id(page, 'legal').waitFor();
    await sleep(700);
    const tops = await page.evaluate(() => window.tops);
    const height = page.viewportSize().height;
    check(tops[0] > height * 0.6 && tops.every((y, i) => i === 0 || y <= tops[i - 1] + 0.5), `it rises from the bottom edge without a jump (${tops.length} frames from ${Math.round(tops[0])} to ${Math.round(tops.at(-1))})`);
    same((await box(page)).bottom, 0, 'and rests on the bottom edge');
    same([await chosen(page), (await box(page)).at], ['legal-tab-terms', 1], 'at the page that was asked for');
    same(await focusOf(page), 'legal-tab-terms', 'with the keyboard on its name');
    same(await page.locator('.legal-page ul').first().evaluate((l) => getComputedStyle(l).listStyleType), 'disc', 'lists have their marks');
    same(await page.locator('.legal-page p').first().evaluate((p) => getComputedStyle(p).textAlign), 'start', 'long text starts at one line');
    await look(page, `legal-${kind}-terms`);

    await id(page, 'legal-tab-support').click();
    await eventually(async () => JSON.stringify([await chosen(page), (await box(page)).at]), JSON.stringify(['legal-tab-support', 2]), 'a tap on a name turns the page');
    check((await text(page, 'legal-page-support')).includes('support@thevelani.com'), 'support says where to write');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await eventually(async () => JSON.stringify([await chosen(page), (await box(page)).at, await focusOf(page)]), JSON.stringify(['legal-tab-privacy', 0, 'legal-tab-privacy']), 'and so do the arrow keys');
    await look(page, `legal-${kind}-privacy`);
    await page.locator('.legal-strip').evaluate((s) => s.scrollTo({ left: s.clientWidth, behavior: 'smooth' }));
    await eventually(async () => JSON.stringify([await chosen(page), (await box(page)).at]), JSON.stringify(['legal-tab-terms', 1]), 'a swipe chooses the name of the page it ends on');
    same(await page.locator('.legal-page:not([inert])').count(), 1, 'only the page in view can be reached');
    await id(page, 'legal-close').click();
    await id(page, 'legal').waitFor({ state: 'detached' });
    same(await focusOf(page), 'legal-terms', 'closed, the keyboard is back on the link');
    await id(page, 'legal-privacy').click();
    await id(page, 'legal').waitFor();
    await page.keyboard.press('Escape');
    await id(page, 'legal').waitFor({ state: 'detached' });
    await id(page, 'go-signup').click();
    await id(page, 'signup-submit').waitFor();
    same(new Set(await page.locator('.legal-links a').evaluateAll((all) => all.map((a) => Math.round(a.getBoundingClientRect().top)))).size, 1, 'the three links are on one line');
    check((await page.locator('.legal-links').innerText()).includes('you accept the terms'), 'making an account says what is accepted');
    await look(page, `legal-${kind}-signup`);
    await page.context().close();
  }

  say('== Without motion, and in Spanish');
  const calm = await open({ ...PHONE, locale: 'es-PR', reducedMotion: 'reduce' }, 'calm', WEB);
  await id(calm, 'legal-privacy').click();
  await id(calm, 'legal').waitFor();
  check((await text(calm, 'legal-page-privacy')).includes('Política de privacidad'), 'a Spanish device reads Spanish');
  await id(calm, 'legal-tab-terms').click();
  same([await chosen(calm), (await box(calm)).at], ['legal-tab-terms', 1], 'without motion the page is there at once');
  await look(calm, 'legal-spanish');

  say('== The public pages');
  const pub = await open({ ...TABLET, locale: 'en-US', javaScriptEnabled: false }, 'public', `${WEB}/privacy`);
  same(await pub.title(), 'Privacy policy · Relay', 'the address opens the page, without a script');
  await pub.getByRole('link', { name: 'Terms' }).click();
  same(await pub.locator('h1').innerText(), 'Terms and conditions', 'its links lead to the others');
  await pub.getByRole('link', { name: 'Español' }).click();
  same([await pub.locator('h1').innerText(), await pub.locator('html').getAttribute('lang')], ['Términos y condiciones', 'es'], 'and to the same page in Spanish');
  await pub.emulateMedia({ media: 'print' });
  same(await pub.locator('article').evaluate((e) => getComputedStyle(e).animationName), 'none', 'printed, the text does not wait for its entrance');
  for (const path of ['privacy', 'terms', 'support', 'es/privacy', 'es/terms', 'es/support'])
    for (const [kind, screen] of [['phone', PHONE], ['tablet', TABLET]]) {
      const page = await open({ ...screen, locale: 'en-US' }, path, `${WEB}/${path}`);
      const facts = await page.evaluate(() => ({ h1: document.querySelectorAll('h1').length, wide: document.documentElement.scrollWidth > innerWidth, broken: [...document.querySelectorAll('a[href^="#"]')].filter((a) => !document.querySelector(a.getAttribute('href'))).length, noindex: !!document.querySelector('meta[name=robots]'), others: performance.getEntriesByType('resource').filter((r) => !r.name.startsWith(location.origin)).length }));
      same(facts, { h1: 1, wide: false, broken: 0, noindex: true, others: 0 }, `/${path} on a ${kind}`);
      if (path.endsWith('privacy')) await page.screenshot({ path: join(out, `public-${path.replace('/', '-')}-${kind}.png`), fullPage: true });
      await page.context().close();
    }
});
