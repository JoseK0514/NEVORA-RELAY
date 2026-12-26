// The public pages: plain HTML that needs no script, no sign-in and nothing from anywhere else.
import { legal } from './text.mjs';

const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const WORDS = {
  en: { privacy: 'Privacy', terms: 'Terms', support: 'Support', other: 'Español', skip: 'Skip to the text', pages: 'Pages', parts: 'On this page', updated: 'Last updated', draft: 'Draft. Not approved and not in effect. The marked parts are still being decided.', open: 'Not decided' },
  es: { privacy: 'Privacidad', terms: 'Términos', support: 'Soporte', other: 'English', skip: 'Ir al texto', pages: 'Páginas', parts: 'En esta página', updated: 'Última actualización', draft: 'Borrador. No está aprobado ni en vigor. Las partes marcadas todavía se están decidiendo.', open: 'Sin decidir' },
};
export const day = (iso, lang) => new Intl.DateTimeFormat(lang === 'es' ? 'es-US' : 'en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const path = (id, lang) => (lang === 'es' ? `/es/${id}` : `/${id}`);

const run = (r, w) => {
  if (r.mail) return `<a href="mailto:${esc(r.mail)}">${esc(r.mail)}</a>`;
  if (r.open) return `<mark><span class="sr">${w.open}: </span>${esc(r.text)}</mark>`;
  return r.bold ? `<strong>${esc(r.text)}</strong>` : esc(r.text);
};
const line = (b, w) => b.runs.map((r) => run(r, w)).join('');

function blocks(list, w) {
  let html = '';
  let open = '';
  for (const b of list) {
    const tag = b.kind === 'item' ? 'ul' : b.kind === 'step' ? 'ol' : '';
    if (tag !== open) html += `${open && `</${open}>`}${tag && `<${tag}>`}`;
    open = tag;
    html += tag ? `<li>${line(b, w)}</li>` : `<p>${line(b, w)}</p>`;
  }
  return html + (open && `</${open}>`);
}

const LOGO = '<svg class="mark" viewBox="0 0 1024 1024" aria-hidden="true"><rect width="1024" height="1024" rx="230" fill="#184A54"/><g fill="#fff"><rect x="232" y="300" width="561" height="121" rx="38"/><rect x="232" y="452" width="561" height="121" rx="38"/></g><rect x="232" y="604" width="329" height="121" rx="38" fill="#FFC457"/></svg>';

const CSS = `
:root{color-scheme:light dark;--bg:#f2f2f7;--page:#fff;--chosen:#fff;--text:#0e0e11;--quiet:#5a5a63;--line:rgb(0 0 0/9%);--accent:#0f5d6c;--tint:rgb(15 93 108/10%);--warn:#8c4a00;--warn-fill:#fdefd9;--shadow:0 0 0 1px rgb(0 0 0/4%),0 1px 1px rgb(0 0 0/3%),0 14px 40px -12px rgb(0 0 0/14%);
font:400 106.25%/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased;scroll-behavior:smooth;scroll-padding-top:6rem}
@media(prefers-color-scheme:dark){:root{--bg:#000;--page:#1c1c1e;--chosen:#3a3a3e;--text:#f5f5f7;--quiet:#a6a6b0;--line:rgb(255 255 255/11%);--accent:#7fd0de;--tint:rgb(127 208 222/14%);--warn:#ffb84d;--warn-fill:#3b2a10;--shadow:inset 0 1px 0 rgb(255 255 255/6%),0 0 0 1px rgb(255 255 255/6%)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);overflow-wrap:break-word}
a{color:var(--accent);text-underline-offset:.18em;text-decoration-thickness:1px}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:8px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:1rem;top:-4rem;padding:.6rem 1rem;background:var(--page);border-radius:12px;z-index:3}.skip:focus{top:1rem}
header{position:sticky;top:0;z-index:2;background:color-mix(in srgb,var(--bg) 92%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
.bar{max-width:64rem;margin:auto;padding:.7rem max(1.25rem,env(safe-area-inset-right)) .7rem max(1.25rem,env(safe-area-inset-left));display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem}
.name{display:flex;align-items:center;gap:.6rem;font-weight:700;letter-spacing:-.01em;margin-right:auto}.mark{width:2rem;height:2rem;flex:none}
nav.tabs{display:flex;gap:.25rem;padding:.25rem;border-radius:16px;background:var(--tint)}
nav.tabs a,.lang{display:flex;align-items:center;min-height:2.6rem;padding:0 .95rem;border-radius:12px;text-decoration:none;font-weight:600;font-size:.94rem}
nav.tabs a[aria-current]{background:var(--chosen);color:var(--text);box-shadow:0 1px 2px rgb(0 0 0/12%)}
.lang{padding:0 .4rem}
main{max-width:64rem;margin:1rem auto 4rem;padding:0 max(1rem,env(safe-area-inset-right)) 0 max(1rem,env(safe-area-inset-left))}
article{background:var(--page);border-radius:28px;box-shadow:var(--shadow);padding:clamp(1.5rem,5vw,4rem)}
.draft{margin:0 0 2rem;max-width:none;padding:.8rem 1rem;border-radius:14px;background:var(--warn-fill);color:var(--warn);font-weight:600;line-height:1.45}article>.draft{max-width:none}
h1{margin:0;font-size:clamp(2rem,1.4rem + 2.6vw,3.1rem);line-height:1.1;letter-spacing:-.03em;text-wrap:balance}
.intro{margin:1rem 0 0;font-size:1.18rem;line-height:1.5;color:var(--quiet);max-width:38em;text-wrap:pretty}.date{margin:1rem 0 0;color:var(--quiet);font-size:.94rem}
.body{display:grid;grid-template-columns:minmax(0,1fr);gap:0 4rem;margin-top:2.5rem}
.parts{display:none}
section{padding:1.75rem 0;border-top:1px solid var(--line)}section:first-child{border-top:0}section:last-child{padding-bottom:0}
h2{margin:0 0 .6rem;font-size:1.32rem;line-height:1.25;letter-spacing:-.02em;text-wrap:balance}
p{margin:0 0 .9rem;max-width:38em;text-wrap:pretty}ul,ol{margin:0 0 .9rem;padding:0 0 0 1.35rem;max-width:36.6em}li{margin:0 0 .6rem;padding-left:.2rem}li::marker{color:var(--accent);font-weight:700}
section a{display:inline-block;padding-block:3px;margin-block:-3px}section>:last-child,li:last-child{margin-bottom:0}
mark{background:var(--warn-fill);color:var(--warn);padding:.08em .25em;border-radius:6px;font-weight:600;-webkit-box-decoration-break:clone;box-decoration-break:clone}
footer{max-width:64rem;margin:0 auto;padding:0 1.25rem 3rem;color:var(--quiet);font-size:.88rem}
@media(min-width:60em){.body{grid-template-columns:13rem minmax(0,1fr)}.parts{display:block;position:sticky;top:6rem;align-self:start;max-height:calc(100dvh - 8rem);overflow:auto;padding-top:1.75rem;font-size:.92rem}.parts ul{list-style:none;padding:0;margin:0}.parts li{margin:0;padding:0}.parts a{display:block;padding:.38rem 0;color:var(--quiet);text-decoration:none;line-height:1.35}.parts a:hover{color:var(--accent)}}
@media(max-width:36em){nav.tabs{order:3;width:100%}nav.tabs a{flex:1;justify-content:center;padding:0 .4rem}main{margin-top:.5rem;padding-inline:.5rem}article{border-radius:24px}header{position:static}:root{scroll-padding-top:1rem}}
@media(prefers-reduced-motion:reduce){:root{scroll-behavior:auto}}
@media(prefers-reduced-motion:no-preference){@keyframes rise{from{opacity:0;transform:translateY(40px)}}article{animation:rise 420ms cubic-bezier(.2,0,0,1) backwards}}
@media print{article{animation:none!important}:root{--bg:#fff;font-size:11pt}header,.parts,.skip{display:none}article{box-shadow:none;padding:0}.body{display:block}section{break-inside:avoid}}
`;

/** Every public page: its address without the slash in front, and its HTML. */
export function publicPages(l = legal()) {
  const out = {};
  for (const page of l.pages)
    for (const lang of ['en', 'es']) {
      const p = page[lang];
      const w = WORDS[lang];
      const other = lang === 'en' ? 'es' : 'en';
      out[path(page.id, lang).slice(1)] = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="description" content="${esc(p.intro)}">
${l.approved ? '' : '<meta name="robots" content="noindex">\n'}<link rel="icon" type="image/svg+xml" href="/logo.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" hreflang="en" href="${path(page.id, 'en')}">
<link rel="alternate" hreflang="es" href="${path(page.id, 'es')}">
<title>${esc(p.title)} · Relay</title>
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#text">${w.skip}</a>
<header><div class="bar">
<span class="name">${LOGO}Relay</span>
<nav class="tabs" aria-label="${w.pages}">${l.pages.map((x) => `<a href="${path(x.id, lang)}"${x.id === page.id ? ' aria-current="page"' : ''}>${w[x.id]}</a>`).join('')}</nav>
<a class="lang" href="${path(page.id, other)}" lang="${other}" hreflang="${other}">${w.other}</a>
</div></header>
<main id="text"><article>
${l.approved ? '' : `<p class="draft">${w.draft}</p>\n`}<h1>${esc(p.title)}</h1>
<p class="intro">${esc(p.intro)}</p>
<p class="date">${w.updated}: <time datetime="${l.approved ?? l.written}">${day(l.approved ?? l.written, lang)}</time></p>
<div class="body">
<nav class="parts" aria-label="${w.parts}"><ul>${p.sections.map((s) => `<li><a href="#${s.id}">${esc(s.heading)}</a></li>`).join('')}</ul></nav>
<div>${p.sections.map((s) => `<section id="${s.id}" aria-labelledby="${s.id}-h"><h2 id="${s.id}-h">${esc(s.heading)}</h2>${blocks(s.blocks, w)}</section>`).join('\n')}</div>
</div>
</article></main>
<footer>© ${(l.approved ?? l.written).slice(0, 4)} VELANI LLC</footer>
</body>
</html>
`;
    }
  return out;
}
