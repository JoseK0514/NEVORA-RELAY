import { change as changeText, type Line, lateLine, details, modifier, remakeReason, wantedNow, waitsFor } from '../format.ts';
import { t } from '../i18n.ts';
import { lateWarnings, namesAllergy, news, noteWarns, shownNote } from '../kitchen.ts';
import type { Change, Modifier, Portion } from '../types.ts';
import { Badge, Icon, type IconName } from './parts.tsx';

/**
 * A choice or a note, as the POS sent it. One that speaks of an allergy is marked, and nothing is
 * added to it: without a mark, nobody said anything about allergies here, which is not the same as
 * safe. `gone`: the order does not ask for it any more, but this portion was made with it.
 */
function Detail({ icon, text, warns, gone = false }: Line & { icon: IconName; gone?: boolean }) {
  return (
    <span className={warns ? 'prep-detail prep-allergy' : 'prep-detail'}>
      <Icon name={warns ? 'alert' : icon} size={18} />{' '}
      {gone ? (
        <>
          <del aria-hidden="true">{text}</del>
          <span className="sr-only">{t('Removed: %@', text)}</span>
        </>
      ) : (
        <span>{text}</span>
      )}
    </span>
  );
}

interface DetailsProps {
  portion: Portion;
  /** The kind of the change that waits for a decision, when one does. */
  changeKind?: string;
  /** At the pass a changed item is the reader's own decision; at a station it is someone else's. */
  atPass?: boolean;
}

/** What makes this one different, and what became of it since it was started. */
export function DishDetails({ portion, changeKind, atPass = false }: DetailsProps) {
  const note = shownNote(portion);
  const found = news(portion);
  const changing = portion.hasOpenChange;
  const isDropped = (m: Modifier) => changing && found !== null && found.dropped.includes(m);
  return (
    <>
      {portion.modifiers.map((m, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: modifiers have no identity of their own and never reorder
        <Detail icon="modifier" key={index} text={modifier(m)} warns={namesAllergy(m.name)} gone={isDropped(m)} />
      ))}
      {note ? <Detail icon="note" text={note} warns={noteWarns(note)} gone={changing && found !== null && found.droppedNote !== null} /> : null}
      {/* Kept as it was made, or already gone: nobody may take it for one made with the allergy in mind. */}
      {changing ? null : lateWarnings(portion).map((warning) => <Detail icon="alert" key={warning} text={t('Made before this change: %@', warning)} warns />)}
      {portion.isRemake ? <Badge text={portion.remakeReason ? t('Remake · %@', remakeReason(portion.remakeReason)) : t('Remake')} tone="warning" icon="undo" /> : null}
      {changing ? <Badge text={waitsFor(changeKind, atPass)} tone="warning" icon="pencil" /> : null}
      {changing && found ? wantedNow(found).map((line) => <Detail icon="pencil" key={line.text} {...line} />) : null}
    </>
  );
}

/** Whether there is anything to say under the name. */
export const hasDetails = (portion: Portion): boolean => portion.modifiers.length > 0 || shownNote(portion) !== null || portion.isRemake || portion.hasOpenChange || lateWarnings(portion).length > 0;

/**
 * What makes a dish different, wherever one is chosen or decided about: the ordinary words on one
 * line, and under it, as on a ticket, the ones about an allergy.
 */
export function DishWords({ modifiers, note }: { modifiers: Modifier[]; note?: string | null }) {
  const words = details(modifiers, note);
  const ordinary = words.filter((line) => !line.warns).map((line) => line.text);
  return (
    <>
      {ordinary.length > 0 ? <span className="dish-words">{ordinary.join(' · ')}</span> : null}
      {words.filter((line) => line.warns).map((line) => (
        <Detail icon="alert" key={line.text} {...line} />
      ))}
    </>
  );
}

/** What the POS changed after cooking began or after the food left, with what the order asks for now. */
export function ChangeWords({ change, marked = false }: { change: Change; marked?: boolean }) {
  const title = (words: string) => (
    <p className="change-title">
      {marked ? <Icon name="pencil" size={16} /> : null}
      <span>{words}</span>
    </p>
  );
  if (change.lines?.length) {
    return (
      <>
        {title(t('The order changed after this ticket was done.'))}
        <ul className="change-lines">
          {change.lines.map((line) => (
            <li key={`${line.orderLineId} ${line.change}`}>
              <strong>{lateLine(line)}</strong>
              {line.change === 'removed' ? null : <DishWords modifiers={line.modifiers} note={line.note} />}
            </li>
          ))}
        </ul>
      </>
    );
  }
  const now = change.newModifiers ?? [];
  if (change.kind === 'modifier_changed' && change.itemName && (now.length > 0 || (change.newNote ?? '').trim())) {
    return (
      <>
        {title(t('%@ changed after cooking started. Now:', change.itemName))}
        <DishWords modifiers={now} note={change.newNote} />
      </>
    );
  }
  return title(changeText(change));
}
