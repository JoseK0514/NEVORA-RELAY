import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { type LegalBlock, type LegalId, type LegalRun, type LegalText, legal } from '../../../legal/text.mjs';
import { currentLanguage, locale, t } from '../i18n.ts';
import { pageNames } from './Legal.tsx';
import { Icon, Sheet } from './parts.tsx';
import './legal.css';

const texts = legal();
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function Run({ run }: { run: LegalRun }) {
  // An address inside a sentence is too small for a finger: the button at the end of the page writes to it.
  if (run.mail) return <strong>{run.mail}</strong>;
  if (run.open) return <mark>{run.text}</mark>;
  return run.bold ? <strong>{run.text}</strong> : run.text;
}

const words = (block: LegalBlock) => block.runs.map((run, i) => <Run key={i} run={run} />);

/** Lines of one list belong in one list, also for somebody who hears the page. */
function Blocks({ blocks }: { blocks: LegalBlock[] }) {
  const groups: LegalBlock[][] = [];
  for (const block of blocks) {
    const last = groups.at(-1);
    if (last && block.kind !== 'text' && last[0]?.kind === block.kind) last.push(block);
    else groups.push([block]);
  }
  return groups.map((group, i) => {
    const kind = group[0]?.kind;
    if (kind === 'text') return <p key={i}>{group.map(words)}</p>;
    const List = kind === 'step' ? 'ol' : 'ul';
    return (
      <List key={i}>
        {group.map((block, n) => (
          <li key={n}>{words(block)}</li>
        ))}
      </List>
    );
  });
}

function Page({ id, text, current }: { id: LegalId; text: LegalText; current: boolean }) {
  const day = new Intl.DateTimeFormat(locale(), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${texts.approved ?? texts.written}T00:00:00Z`));
  const mail = text.sections.flatMap((s) => s.blocks).flatMap((b) => b.runs).find((r) => r.mail)?.mail;
  return (
    // Reachable with the keyboard, because it scrolls.
    <div role="tabpanel" id={`legal-panel-${id}`} aria-labelledby={`legal-tab-${id}`} tabIndex={current ? 0 : -1} inert={!current} className="legal-page" data-testid={`legal-page-${id}`}>
      <article>
        {texts.approved ? null : <p className="legal-draft">{t('Draft. Not approved and not in effect. The marked parts are still being decided.')}</p>}
        <h3 className="legal-title">{text.title}</h3>
        <p className="legal-intro">{text.intro}</p>
        <p className="quiet">{t('Last updated: %@', day)}</p>
        {text.sections.map((section) => (
          <section key={section.id}>
            <h4>{section.heading}</h4>
            <Blocks blocks={section.blocks} />
          </section>
        ))}
        {mail ? (
          <a className="button button-plain legal-write" href={`mailto:${mail}`} data-testid={`legal-write-${id}`}>
            <Icon name="envelope" size={18} />
            <span>{t('Write to %@', mail)}</span>
          </a>
        ) : null}
      </article>
    </div>
  );
}

export default function LegalBook({ start, onClose }: { start: LegalId; onClose: () => void }) {
  const [page, setPage] = useState<LegalId>(start);
  const strip = useRef<HTMLDivElement>(null);
  /** Where a tap on a name is going, so that the pages it passes on the way are not chosen. */
  const going = useRef<number | null>(null);
  const names = pageNames();
  const ids = texts.pages.map((p) => p.id);

  useLayoutEffect(() => {
    const box = strip.current;
    if (!box) return;
    const place = () => box.scrollTo({ left: ids.indexOf(start) * box.clientWidth, behavior: 'instant' });
    place();
    // The sheet is open by now, and has put the keyboard on the first name.
    document.getElementById(`legal-tab-${start}`)?.focus({ preventScroll: true });
    // The page stays the page when the window or a phone turns.
    let width = box.clientWidth;
    const watch = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      const at = Math.round(box.scrollLeft / Math.max(1, width));
      width = box.clientWidth;
      box.scrollTo({ left: at * width, behavior: 'instant' });
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  const turn = (id: LegalId) => {
    const box = strip.current;
    if (!box || id === page) return;
    const to = ids.indexOf(id);
    going.current = to;
    setPage(id);
    box.scrollTo({ left: to * box.clientWidth, behavior: calm() ? 'instant' : 'smooth' });
  };
  const swiped = () => {
    const box = strip.current;
    if (!box) return;
    const at = box.scrollLeft / box.clientWidth;
    if (going.current !== null) {
      if (Math.abs(at - going.current) < 0.02) going.current = null;
      return;
    }
    const id = ids[Math.round(at)];
    if (id && id !== page) setPage(id);
  };
  const keys = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : step ? (ids.indexOf(page) + step + ids.length) % ids.length : null;
    const id = next === null ? undefined : ids[next];
    if (!id) return;
    event.preventDefault();
    turn(id);
    document.getElementById(`legal-tab-${id}`)?.focus();
  };

  return (
    <Sheet title={t('About Relay')} className="legal" onClose={onClose} testId="legal">
      <div className="legal-bar">
        <div role="tablist" aria-label={t('Page')} className="legal-tabs" onKeyDown={keys}>
          {ids.map((id) => (
            <button key={id} type="button" role="tab" id={`legal-tab-${id}`} aria-selected={id === page} aria-controls={`legal-panel-${id}`} tabIndex={id === page ? 0 : -1} onClick={() => turn(id)} data-testid={`legal-tab-${id}`}>
              {names[id]}
            </button>
          ))}
        </div>
        <button type="button" className="legal-close" aria-label={t('Close')} onClick={onClose} data-testid="legal-close">
          <Icon name="close" size={18} />
        </button>
      </div>
      <div
        className="legal-strip"
        ref={strip}
        onScroll={swiped}
        // A finger takes over from a turn that is still on its way.
        onPointerDown={() => {
          going.current = null;
        }}
      >
        {texts.pages.map((p) => (
          <Page key={p.id} id={p.id} text={p[currentLanguage()]} current={p.id === page} />
        ))}
      </div>
    </Sheet>
  );
}
