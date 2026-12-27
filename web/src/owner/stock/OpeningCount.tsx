import { type KeyboardEvent, useId, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { Empty, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { display, isUnfinished, unitLabel } from '../quantity.ts';
import { toChecklist, useBackToSetup } from '../setup.ts';
import type { InventoryList } from './types.ts';
import { countLines, LONG_LIST, namesMatching, notANumber } from './words.ts';

const OPENING_COUNT_SHAPE: Part[] = [{ title: true, rows: 6, detail: 1, end: true }];
/** One list of every ingredient: type what is on the shelf, save once. */
export function OpeningCountScreen() {
  const owner = useOwner();
  const load = useLoad<InventoryList>('/inventory');
  const runner = useActions();
  // What has been typed, by ingredient. A line left empty is not counted.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  /** The ingredient whose amount is being typed: "2." on the way to "2.5" is left alone until then. */
  const [counting, setCounting] = useState<string | null>(null);
  const problem = useId();
  const back = useBackToSetup(toChecklist);
  /** Return goes to the next line, as in a list on paper; it never saves. */
  const next = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const lines = [...(event.currentTarget.closest('ul')?.querySelectorAll('input') ?? [])];
    lines[lines.indexOf(event.currentTarget) + 1]?.focus();
  };
  return (
    <Screen title={t('Opening count')} back={back} load={load} waiting={OPENING_COUNT_SHAPE} runner={runner} testId="opening-count">
      {({ ingredients }) => {
        if (ingredients.length === 0 || !owner.can('inventory.correct')) {
          const none = ingredients.length === 0;
          return (
            <Section>
              <Empty title={none ? t('No ingredients yet') : t('No access')} icon={none ? 'package' : 'lock'}>
                {none ? t('Ingredients are created while you write recipes. Come back here to count them.') : t('Counting sets what is on hand, so it needs someone who may correct stock. Ask an owner or manager.')}
              </Empty>
            </Section>
          );
        }
        const { counts, invalid } = countLines(ingredients, typed);
        // What was typed is counted whether or not the search shows its line, and one that is wrong is always shown.
        const found = new Set(namesMatching(ingredients, (i) => i.name, search));
        const lines = ingredients.filter((i) => found.has(i) || invalid.includes(i.id));
        const isMarked = (id: string) => invalid.includes(id) && (counting !== id || !isUnfinished(typed[id] ?? ''));
        const wrong = ingredients.filter((i) => invalid.includes(i.id));
        const save = async () => {
          if (!(await runner.run('opening', () => owner.command('inventory.countMany', { opening: true, counts })))) return;
          setTyped({});
          setSearch('');
          runner.confirm(counts.length === 1 ? t('1 ingredient counted. On hand is now what you typed.') : t('%lld ingredients counted. On hand is now what you typed.', counts.length), true);
        };
        return (
          <>
            {ingredients.length > LONG_LIST ? (
              <label className="o-search">
                <span className="sr-only">{t('Search ingredients')}</span>
                <Icon name="search" size={18} />
                <input type="search" placeholder={t('Ingredient')} autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} data-testid="opening-search" />
              </label>
            ) : null}
            <Section
              title={t('What is on the shelf')}
              footer={
                wrong[0] ? (
                  <span className="s-count-wrong">
                    <span className="error" role="status" data-testid="opening-invalid">{t('Not a number: %@', wrong.map((i) => i.name).join(', '))}</span>
                    {/* The field keeps the focus until the tap is over: a line marked meanwhile would move the button from under it. */}
                    <button type="button" className="button button-plain button-small" onMouseDown={(event) => event.preventDefault()} onClick={() => document.getElementById(`${problem}-${wrong[0]?.id}`)?.focus()} data-testid="opening-go">
                      {t('Go to %@', wrong[0].name)}
                    </button>
                  </span>
                ) : (
                  t('Fill in what you counted and leave the rest empty. On hand becomes the number you type; stock held for open tickets stays held.')
                )
              }
            >
              {lines.length === 0 ? <Empty title={t('No results for “%@”', search.trim())}>{t('Check the spelling or try a new search.')}</Empty> : null}
              <ul>
                {lines.map((ingredient) => (
                  <li key={ingredient.id} className="s-count-line">
                    <span className="o-words">
                      <span className="o-row-title">{ingredient.name}</span>
                      <span className="o-row-detail s-tabular">{t('Books say %@', display(ingredient.onHand, ingredient.baseUnit))}</span>
                    </span>
                    <span className="s-count-entry">
                      <input
                        id={`${problem}-${ingredient.id}`}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        enterKeyHint="next"
                        placeholder={t('Counted')}
                        value={typed[ingredient.id] ?? ''}
                        aria-label={t('Counted %@, in %@', ingredient.name, unitLabel(ingredient.baseUnit))}
                        aria-invalid={isMarked(ingredient.id) || undefined}
                        aria-describedby={isMarked(ingredient.id) ? `${problem}-${ingredient.id}-words` : undefined}
                        data-testid={`opening-${ingredient.name}`}
                        onKeyDown={next}
                        onFocus={() => setCounting(ingredient.id)}
                        onBlur={() => setCounting(null)}
                        onChange={(event) => setTyped((all) => ({ ...all, [ingredient.id]: event.target.value }))}
                      />
                      <span className="s-count-unit" aria-hidden="true">{unitLabel(ingredient.baseUnit)}</span>
                    </span>
                    {isMarked(ingredient.id) ? (
                      <p className="error s-count-problem" id={`${problem}-${ingredient.id}-words`} data-testid={`opening-problem-${ingredient.name}`}>
                        {notANumber()}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Section>
            <div className="s-save">
              <ActionButton title={counts.length === 1 ? t('Save 1 count') : t('Save %lld counts', counts.length)} icon="seal" pending={runner.isPending('opening')} disabled={counts.length === 0 || invalid.length > 0} onClick={() => void save()} testId="opening-save" />
            </div>
          </>
        );
      }}
    </Screen>
  );
}
