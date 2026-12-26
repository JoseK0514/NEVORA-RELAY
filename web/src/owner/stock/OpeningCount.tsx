import { type KeyboardEvent, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { Empty, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { display, unitLabel } from '../quantity.ts';
import { toChecklist, useBackToSetup } from '../setup.ts';
import type { InventoryList } from './types.ts';
import { countLines, LONG_LIST, namesMatching } from './words.ts';

const OPENING_COUNT_SHAPE: Part[] = [{ title: true, rows: 6, detail: 1, end: true }];
/** One list of every ingredient: type what is on the shelf, save once. */
export function OpeningCountScreen() {
  const owner = useOwner();
  const load = useLoad<InventoryList>('/inventory');
  const runner = useActions();
  // What has been typed, by ingredient. A line left empty is not counted.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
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
                invalid.length > 0 ? (
                  <span className="error" role="status" data-testid="opening-invalid">{t('One of the amounts isn’t a number. Use digits, for example 5 or 2.5.')}</span>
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
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        enterKeyHint="next"
                        placeholder={t('Counted')}
                        value={typed[ingredient.id] ?? ''}
                        aria-label={t('Counted %@, in %@', ingredient.name, unitLabel(ingredient.baseUnit))}
                        aria-invalid={invalid.includes(ingredient.id) || undefined}
                        data-testid={`opening-${ingredient.name}`}
                        onKeyDown={next}
                        onChange={(event) => setTyped((all) => ({ ...all, [ingredient.id]: event.target.value }))}
                      />
                      <span className="s-count-unit" aria-hidden="true">{unitLabel(ingredient.baseUnit)}</span>
                    </span>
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
