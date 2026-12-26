import { Fragment, type ReactNode } from 'react';
import { t } from '../i18n.ts';

/** A whole sentence with something other than plain text in it: a name in bold, a link. %@ stands where each goes. */
export function tx(key: string, ...parts: ReactNode[]): ReactNode {
  // The marks cannot be typed, so nothing in a sentence is taken for one.
  const text = t(key, ...parts.map((_, i) => `\u0001${i}\u0001`));
  return text.split('\u0001').map((piece, i) => <Fragment key={i}>{i % 2 ? parts[Number(piece)] : piece}</Fragment>);
}
