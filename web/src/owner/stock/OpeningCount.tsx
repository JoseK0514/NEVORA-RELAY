import { type KeyboardEvent, useState } from 'react';
import { ActionButton } from '../../ui/parts.tsx';
import { Empty, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { display, unitLabel } from '../quantity.ts';
import { toChecklist, useBackToSetup } from '../setup.ts';
import type { InventoryList } from './types.ts';
import { countLines } from './words.ts';

const OPENING_COUNT_SHAPE: Part[] = [{ title: true, rows: 6, detail: 1, end: true }];
/** One list of every ingredient: type what is on the shelf, save once. */
export function OpeningCountScreen() {
  const owner = useOwner();
  const load = useLoad<InventoryList>('/inventory');
  const runner = useActions();
  // What has been typed, by ingredient. A line left empty is not counted.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const back = useBackToSetup(toChecklist);
  /** Return goes to the next line, as in a list on paper; it never saves. */
  const next = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const lines = [...(event.currentTarget.closest('ul')?.querySelectorAll('input') ?? [])];
    lines[lines.indexOf(event.currentTarget) + 1]?.focus();
  };
  return (
    <Screen title="Opening count" back={back} load={load} waiting={OPENING_COUNT_SHAPE} runner={runner} testId="opening-count">
      {({ ingredients }) => {
        if (ingredients.length === 0 || !owner.can('inventory.correct')) {
          const none = ingredients.length === 0;
          return (
            <Section>
              <Empty title={none ? 'No ingredients yet' : 'No access'} icon={none ? 'package' : 'lock'}>
                {none ? 'Ingredients are created while you write recipes. Come back here to count them.' : 'Counting sets what is on hand, so it needs someone who may correct stock. Ask an owner or manager.'}
              </Empty>
            </Section>
          );
        }
        const { counts, invalid } = countLines(ingredients, typed);
        const save = async () => {
          if (!(await runner.run('opening', () => owner.command('inventory.countMany', { opening: true, counts })))) return;
          setTyped({});
          runner.confirm(`${counts.length === 1 ? '1 ingredient counted' : `${counts.length} ingredients counted`}. On hand is now what you typed.`, true);
        };
        return (
          <>
            <Section
              title="What is on the shelf"
              footer={
                invalid.length > 0 ? (
                  <span className="error" role="status" data-testid="opening-invalid">One of the amounts isn’t a number. Use digits, for example 5 or 2.5.</span>
                ) : (
                  'Fill in what you counted and leave the rest empty. On hand becomes the number you type; stock held for open tickets stays held.'
                )
              }
            >
              <ul>
                {ingredients.map((ingredient) => (
                  <li key={ingredient.id} className="s-count-line">
                    <span className="o-words">
                      <span className="o-row-title">{ingredient.name}</span>
                      <span className="o-row-detail s-tabular">Books say {display(ingredient.onHand, ingredient.baseUnit)}</span>
                    </span>
                    <span className="s-count-entry">
                      <input
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        enterKeyHint="next"
                        placeholder="Counted"
                        value={typed[ingredient.id] ?? ''}
                        aria-label={`Counted ${ingredient.name}, in ${unitLabel(ingredient.baseUnit)}`}
                        aria-invalid={invalid.includes(ingredient.id) || undefined}
                        data-testid={`opening-${ingredient.name}`}
                        onKeyDown={next}
                        onChange={(event) => setTyped((t) => ({ ...t, [ingredient.id]: event.target.value }))}
                      />
                      <span className="s-count-unit" aria-hidden="true">{unitLabel(ingredient.baseUnit)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
            <div className="s-save">
              <ActionButton title={counts.length === 1 ? 'Save 1 count' : `Save ${counts.length} counts`} icon="seal" pending={runner.isPending('opening')} disabled={counts.length === 0 || invalid.length > 0} onClick={() => void save()} testId="opening-save" />
            </div>
          </>
        );
      }}
    </Screen>
  );
}
