// The privacy policy, the terms and support: three quiet links that open one sheet from below. Each
// link is also a real address (/privacy), so it can be opened in a tab of its own or passed on.
import { lazy, type MouseEvent, Suspense, useState } from 'react';
import type { LegalId } from '../../../legal/text.mjs';
import { currentLanguage, t } from '../i18n.ts';

/** Set while building (vite.config.ts): a release build carries the texts only once they are approved. */
declare const __LEGAL__: boolean;
export const LEGAL = __LEGAL__;

const LegalBook = LEGAL ? lazy(() => import('./LegalBook.tsx')) : null;
// Asked for as soon as somebody reaches for a link, so the sheet has its words when it rises.
const fetchBook = () => void import('./LegalBook.tsx');

/** Written out, so that the check for missing Spanish sees them. */
export const pageNames = (): Record<LegalId, string> => ({ privacy: t('Privacy'), terms: t('Terms'), support: t('Support') });

export function LegalLinks({ accepting = false }: { accepting?: boolean }) {
  const [open, setOpen] = useState<LegalId | null>(null);
  if (!LEGAL || !LegalBook) return null;
  const show = (event: MouseEvent, id: LegalId) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    setOpen(id);
  };
  const names = pageNames();
  const spanish = currentLanguage() === 'es';
  return (
    <div className="legal-links">
      {accepting ? <p className="quiet">{t('By creating an account you accept the terms. The privacy policy says what we keep about you.')}</p> : null}
      <nav aria-label={t('About Relay')}>
        {(['privacy', 'terms', 'support'] as const).map((id) => (
          <a key={id} className="link" href={`${spanish ? '/es' : ''}/${id}`} onClick={(event) => show(event, id)} onPointerEnter={fetchBook} onFocus={fetchBook} onTouchStart={fetchBook} data-testid={`legal-${id}`}>
            {names[id]}
          </a>
        ))}
      </nav>
      {open ? (
        <Suspense fallback={null}>
          <LegalBook start={open} onClose={() => setOpen(null)} />
        </Suspense>
      ) : null}
    </div>
  );
}
