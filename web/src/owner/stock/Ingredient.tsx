import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge } from '../../ui/parts.tsx';
import type { ActionRunner } from '../../model.ts';
import { Bar } from '../../ui/wait.tsx';
import { alreadyKnown, ConfirmSheet, ReasonSheet, Row, Screen, Section, StockBadge, useActions, useLoad, useOwner } from '../kit.tsx';
import { DISCARDED, knownReason } from '../day/words.ts';
import { display, signed } from '../quantity.ts';
import { Link, useOpenedFrom } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { Amount, Remark } from './parts.tsx';
import { ConversionSheet, StockEntrySheet, ThresholdSheet, type StockEntry } from './StockSheets.tsx';
import type { IngredientDetail, InventoryList, Movement, StockCount } from './types.ts';
import { canReverse, countFinalized, countSaved, dateTime, type History, movementTitle, movementTrace, withNewest, withOlder, withOnHand } from './words.ts';

const PAGE = { limit: '100' };

type OpenSheet = { kind: 'entry'; entry: StockEntry } | { kind: 'conversion' } | { kind: 'threshold' } | { kind: 'reverse'; movement: Movement } | { kind: 'discard'; count: StockCount };

const enterCount = (countId: string): OpenSheet => ({ kind: 'entry', entry: { kind: 'count', countId } });

/** What both screens of an ingredient do: read it, open a sheet over it, and say what was saved. */
function useIngredient(ingredientId: string, known?: () => IngredientDetail | null) {
  const owner = useOwner();
  const load = useLoad<IngredientDetail>(`/inventory/${encodeURIComponent(ingredientId)}`, PAGE, undefined, known);
  const runner = useActions();
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  /**
   * A count in three steps (start, enter, finalize), for counting while deliveries and tickets
   * keep moving stock. Starting one is always followed by entering it, so go straight there.
   */
  const startLongCount = async () => {
    let countId: unknown;
    await runner.run('open-count', async () => {
      countId = (await owner.command('inventory.openCount', { ingredientId })).result?.countId;
    });
    if (typeof countId === 'string') setSheet(enterCount(countId));
  };
  return { owner, load, runner, sheet, setSheet, startLongCount };
}

const INGREDIENT_SHAPE: Part[] = [{ as: 'figures' }, { rows: 1, detail: 1 }];
const RECORDS_SHAPE: Part[] = [{ title: true, rows: 1, detail: 1 }, { title: true, rows: 2, end: true }, { title: true, rows: 4, detail: 2, end: true }];

/** What the list of ingredients already said about one of them. A count under way has a part of its own, which only the ingredient's own answer has. */
function fromList(lists: InventoryList[], ingredientId: string): IngredientDetail | null {
  const row = lists.flatMap((list) => list.ingredients).find((i) => i.id === ingredientId);
  return row && !row.openCountId ? { ingredient: row, conversions: [], reservations: [], movements: [], nextBeforeSequence: null, counts: [], usedByRecipes: [] } : null;
}

/** The everyday screen: the figures, and the three things people record. */
export function IngredientScreen({ ingredientId }: { ingredientId: string }) {
  const model = useOwner();
  const { owner, load, runner, sheet, setSheet, startLongCount } = useIngredient(ingredientId, () => fromList(alreadyKnown<InventoryList>(model, '/inventory'), ingredientId));
  // Pack sizes and counts are not on the list: a button pressed before they are here goes on once they are.
  const partial = load.data !== null && load.at === null;
  const [asked, setAsked] = useState<'receive' | 'count' | 'spoilage' | null>(null);
  const goOn = useRef<(what: 'receive' | 'count' | 'spoilage') => void>(() => {});
  useEffect(() => {
    if (!asked || partial) return;
    setAsked(null);
    goOn.current(asked);
  }, [asked, partial]);
  const press = (what: 'receive' | 'count' | 'spoilage') => (partial && !load.error ? setAsked(what) : goOn.current(what));
  // Opened from the list, from a portion's stock movements or from a recipe: back goes there.
  const back = useOpenedFrom((path) => !path.startsWith(`/inventory/${ingredientId}`), { to: '/inventory', label: t('Inventory') });
  return (
    <Screen title={load.data?.ingredient.name ?? null} kind={t('Ingredient')} back={back} load={load} waiting={INGREDIENT_SHAPE} runner={runner} testId="ingredient">
      {(detail) => {
        const { ingredient, counts } = detail;
        const unit = ingredient.baseUnit;
        const open = counts.find((c) => c.status === 'open');
        const count = () => {
          if (open) setSheet(enterCount(open.id));
          // Someone who may correct stock counts in one step: what is on the shelf now.
          else if (owner.can('inventory.correct')) setSheet({ kind: 'entry', entry: { kind: 'countNow' } });
          else void startLongCount();
        };
        goOn.current = (what) => (what === 'count' ? count() : setSheet({ kind: 'entry', entry: { kind: what } }));
        return (
          <>
            <Section footer={ingredient.estimated ? t('An estimate until you count.') : undefined}>
              <div className="s-summary">
                <dl className="s-figures">
                  <Figure label={t('On hand')} text={ingredient.onHand} unit={unit} testId="stock-on-hand" />
                  <Figure label={t('Reserved')} text={ingredient.reserved} unit={unit} testId="stock-reserved" />
                  <Figure label={t('Available')} text={ingredient.available} unit={unit} testId="stock-available" />
                </dl>
                {ingredient.status === 'ok' && !ingredient.quarantined ? null : (
                  <div className="badges">
                    <StockBadge status={ingredient.status} />
                    {ingredient.quarantined ? <Badge text={t('Needs recovery review')} tone="critical" /> : null}
                  </div>
                )}
                {ingredient.status === 'negative' ? <Remark icon="belowZero" tone="critical">{t('More was used than recorded as received. Count this ingredient to correct it.')}</Remark> : null}
                {owner.can('inventory.manage') ? (
                  <div className="s-record">
                    <ActionButton title={t('Add stock')} icon="plus" pending={asked === 'receive'} onClick={() => press('receive')} testId="action-receive" />
                    <ActionButton title={t('Count')} icon="numbers" kind="plain" pending={asked === 'count' || runner.isPending('open-count')} onClick={() => press('count')} testId="action-count" />
                    <ActionButton title={t('Waste')} icon="trash" kind="plain" pending={asked === 'spoilage'} onClick={() => press('spoilage')} testId="action-spoilage" />
                  </div>
                ) : null}
                {ingredient.usedToday !== undefined && ingredient.wastedToday !== undefined ? (
                  <p className="s-today" data-testid="stock-today">
                    <span>{t('Used today %@', display(ingredient.usedToday, unit))}</span>{' '}
                    <span>{t('Wasted today %@', display(ingredient.wastedToday, unit))}</span>
                  </p>
                ) : partial ? (
                  <p className="s-today loading" aria-hidden="true">
                    <span>
                      <Bar width="7em" />
                    </span>{' '}
                    <span>
                      <Bar width="8em" />
                    </span>
                  </p>
                ) : null}
              </div>
            </Section>
            {open ? <OpenCount count={open} unit={unit} runner={runner} onSheet={setSheet} /> : null}
            <Section>
              <Row title={t('Details')} detail={t('History, pack sizes, warning level, recipes')} to={`/inventory/${ingredientId}/details`} testId="ingredient-details" />
            </Section>
            <Sheets sheet={sheet} detail={detail} runner={runner} onClose={() => setSheet(null)} />
          </>
        );
      }}
    </Screen>
  );
}

/** The records behind the figures. */
export function IngredientDetailsScreen({ ingredientId }: { ingredientId: string }) {
  const { owner, load, runner, sheet, setSheet, startLongCount } = useIngredient(ingredientId);
  // The way back is called what this screen was opened from, until the ingredient says its name.
  const from = useOpenedFrom((path) => path === `/inventory/${ingredientId}`, { to: `/inventory/${ingredientId}`, label: t('Ingredient') });
  const manage = owner.can('inventory.manage');
  return (
    <Screen title={t('Details')} called={t('%@ details', load.data?.ingredient.name ?? from.label)} back={{ to: `/inventory/${ingredientId}`, label: load.data?.ingredient.name ?? from.label }} load={load} waiting={RECORDS_SHAPE} runner={runner} testId="ingredient-records">
      {(detail) => {
        const { ingredient, counts, conversions, reservations, usedByRecipes } = detail;
        const unit = ingredient.baseUnit;
        const threshold = ingredient.lowStockThreshold;
        const open = counts.find((c) => c.status === 'open');
        const closed = counts.filter((c) => c.status !== 'open');
        return (
          <>
            <Section title={t('Warning level')}>
              <Row
                title={threshold === null ? t('No warning level set') : t('Low-stock warning')}
                detail={threshold === null ? undefined : t('Below %@', display(threshold, unit))}
                testId="warning-level"
                trailing={
                  manage ? (
                    <ActionButton title={threshold === null ? t('Set') : t('Change')} label={threshold === null ? t('Set a low-stock warning') : t('Change low-stock warning')} kind="plain" small onClick={() => setSheet({ kind: 'threshold' })} testId="action-threshold" />
                  ) : undefined
                }
              />
            </Section>

            {open ? <OpenCount count={open} unit={unit} runner={runner} onSheet={setSheet} /> : null}
            {manage && !open ? (
              <Section footer={t('For a long count. Relay keeps the deliveries and tickets that come in meanwhile.')}>
                <div className="s-inset">
                  <ActionButton title={t('Count while stock is moving')} icon="hash" kind="plain" pending={runner.isPending('open-count')} onClick={() => void startLongCount()} testId="action-count-long" />
                </div>
              </Section>
            ) : null}

            {conversions.length > 0 || manage ? (
              <Section title={t('Pack sizes')} testId="pack-sizes">
                {conversions.map((c) => (
                  <Row key={c.id} title={`1 ${c.fromUnit}`} value={display(c.basePerUnit, unit)} />
                ))}
                {manage ? (
                  <div className="s-inset">
                    <ActionButton title={t('Add a pack size')} icon="plus" kind="plain" small onClick={() => setSheet({ kind: 'conversion' })} testId="action-conversion" />
                  </div>
                ) : null}
              </Section>
            ) : null}

            {reservations.length > 0 ? (
              <Section title={t('Reserved for tickets')} testId="reservations">
                {reservations.map((r) => (
                  <Row
                    key={r.id}
                    title={`#${r.orderReference} · ${r.itemName ?? ''} · ${t('portion %lld', r.portionNo)}`}
                    value={display(r.quantity, unit)}
                    to={owner.can('orders.view') ? `/orders/${r.orderId}` : undefined}
                    named={`#${r.orderReference}`}
                  />
                ))}
              </Section>
            ) : null}

            {usedByRecipes.length > 0 ? (
              <Section title={t('Used in')} testId="used-in">
                {usedByRecipes.map((r) => (
                  <Row key={r.id} title={r.name} named={r.name} to={`/recipes/${r.id}`} />
                ))}
              </Section>
            ) : null}

            {closed.length > 0 ? (
              <Section title={t('Past counts')} testId="past-counts">
                {closed.map((count) => (
                  <PastCount key={count.id} count={count} unit={unit} />
                ))}
              </Section>
            ) : null}

            <HistorySection ingredientId={ingredientId} detail={detail} runner={runner} onReverse={(movement) => setSheet({ kind: 'reverse', movement })} />
            <Sheets sheet={sheet} detail={detail} runner={runner} onClose={() => setSheet(null)} />
          </>
        );
      }}
    </Screen>
  );
}

function Figure({ label, text, unit, testId }: { label: string; text: string; unit: string; testId: string }) {
  return (
    <div data-testid={testId}>
      <dt>{label}</dt>
      <dd><Amount text={text} unit={unit} /></dd>
    </div>
  );
}

/** The sheets both screens open. Each one says on the screen below what it saved. */
function Sheets({ sheet, detail, runner, onClose }: { sheet: OpenSheet | null; detail: IngredientDetail; runner: ActionRunner; onClose: () => void }) {
  const owner = useOwner();
  const { ingredient, conversions } = detail;
  switch (sheet?.kind) {
    case 'entry': {
      const { entry } = sheet;
      return (
        <StockEntrySheet
          entry={entry}
          ingredient={ingredient}
          conversions={conversions}
          onClose={onClose}
          done={(result) => {
            const unit = ingredient.baseUnit;
            if (entry.kind === 'receive') runner.confirm(withOnHand(t('Stock added'), result, unit));
            else if (entry.kind === 'spoilage') runner.confirm(withOnHand(t('Waste recorded'), result, unit));
            else if (entry.kind === 'count') runner.confirm(t('Counted amount saved. Finalize the count to apply it.'));
            else runner.confirm(withOnHand(countSaved(result, unit), result, unit));
          }}
        />
      );
    }
    case 'conversion':
      return <ConversionSheet ingredient={ingredient} onClose={onClose} done={(pack) => runner.confirm(t('Pack size saved: 1 %@ is %@', pack.name, display(pack.amount, ingredient.baseUnit)))} />;
    case 'threshold':
      return <ThresholdSheet ingredient={ingredient} onClose={onClose} done={(level) => runner.confirm(level === null ? t('Low-stock warning turned off') : t('Low-stock warning set at %@', display(level, ingredient.baseUnit)))} />;
    case 'reverse': {
      let reversed: Record<string, unknown> | undefined;
      return (
        <ReasonSheet
          title={t('Reverse this entry?')}
          message={t('A new entry is added that undoes “%@”. Both stay in the history.', movementTitle(sheet.movement))}
          confirm={t('Reverse')}
          suggestions={[t('Entered twice'), t('Wrong amount'), t('Wrong ingredient')]}
          submit={async (reason) => {
            reversed = (await owner.command('inventory.correctMovement', { movementId: sheet.movement.id, reason })).result;
          }}
          done={() => runner.confirm(withOnHand(t('Entry reversed'), reversed, ingredient.baseUnit))}
          onClose={onClose}
        />
      );
    }
    case 'discard':
      return (
        <ConfirmSheet
          title={t('Discard this count?')}
          message={t('%@ stays at %@ on hand. Relay doesn’t use what you counted.', ingredient.name, display(ingredient.onHand, ingredient.baseUnit))}
          confirm={t('Discard count')}
          cancel={t('Keep counting')}
          act={() => owner.command('inventory.voidCount', { countId: sheet.count.id, reason: DISCARDED })}
          done={() => runner.confirm(t('Count discarded. On hand stays as it was.'))}
          onClose={onClose}
        />
      );
    default:
      return null;
  }
}

function OpenCount({ count, unit, runner, onSheet }: { count: StockCount; unit: string; runner: ActionRunner; onSheet: (sheet: OpenSheet) => void }) {
  const owner = useOwner();
  const counted = count.observedQuantity;
  const finalize = async () => {
    let result: Record<string, unknown> | undefined;
    const ok = await runner.run('finalize', async () => {
      result = (await owner.command('inventory.finalizeCount', { countId: count.id })).result;
    });
    if (ok) runner.confirm(countFinalized(result, unit));
  };
  return (
    <Section title={t('Count in progress')} testId="count-open" footer={t('Relay keeps what you received or used after the count started.')}>
      <Row title={t('Expected when the count started')} value={display(count.expectedAtCutoff, unit)} testId="count-expected" />
      {counted !== null ? <Row title={t('Counted')} value={display(counted, unit)} testId="count-observed" /> : null}
      {counted !== null && count.timing === 'ambiguous' ? <Remark icon="question" tone="warning">{t('Stock moved during the count and it’s unclear whether it was included.')}</Remark> : null}
      {counted !== null && !owner.can('inventory.correct') ? <Remark icon="info">{t('An owner or manager finalizes this count.')}</Remark> : null}
      {owner.can('inventory.manage') ? (
        <div className="s-inset s-inset-row">
          {counted !== null && owner.can('inventory.correct') ? (
            <ActionButton
              title={t('Finalize count')}
              icon="seal"
              pending={runner.isPending('finalize')}
              onClick={() => void finalize()}
              testId="count-finalize"
            />
          ) : null}
          <ActionButton title={counted === null ? t('Enter counted amount') : t('Change counted amount')} icon="pencil" kind={counted === null ? 'action' : 'plain'} onClick={() => onSheet(enterCount(count.id))} testId="count-record" />
          <ActionButton title={t('Discard this count')} kind="plain" onClick={() => onSheet({ kind: 'discard', count })} testId="count-discard" />
        </div>
      ) : null}
    </Section>
  );
}

function PastCount({ count, unit }: { count: StockCount; unit: string }) {
  const zone = useOwner().state.place?.location.timezone;
  const by = [count.finalizedBy ? t('By %@', count.finalizedBy) : null, count.finalizedAt ? dateTime(count.finalizedAt, zone) : null].filter(Boolean).join(' · ');
  return (
    <div className="s-entry">
      {count.status === 'finalized' ? null : <CountBadge status={count.status} />}
      <p className="s-tabular">{[t('Expected %@', display(count.expectedAtCutoff, unit)), t('counted %@', display(count.observedQuantity, unit)), ...(count.adjustment === null ? [] : [t('adjusted %@', signed(count.adjustment, unit))])].join(' · ')}</p>
      {count.statusReason ? <p className="quiet small">{knownReason(count.statusReason)}</p> : null}
      {by ? <p className="quiet small">{by}</p> : null}
    </div>
  );
}

function CountBadge({ status }: { status: string }) {
  if (status === 'needs_recount') return <Badge text={t('Needs recount')} tone="warning" icon="undo" />;
  if (status === 'void') return <Badge text={t('Discarded')} tone="neutral" icon="wrong" />;
  return <Badge text={status} tone="neutral" />;
}

function HistorySection({ ingredientId, detail, runner, onReverse }: { ingredientId: string; detail: IngredientDetail; runner: ActionRunner; onReverse: (movement: Movement) => void }) {
  const owner = useOwner();
  const unit = detail.ingredient.baseUnit;
  const zone = owner.state.place?.location.timezone;
  const correct = owner.can('inventory.correct');
  const [history, setHistory] = useState<History>(() => ({ movements: detail.movements, next: detail.nextBeforeSequence }));
  useEffect(() => setHistory((held) => withNewest(held, detail)), [detail]);
  const older = async () => {
    await runner.run('older', async () => {
      const page = await owner.get<IngredientDetail>(`/inventory/${encodeURIComponent(ingredientId)}`, { ...PAGE, beforeSequence: String(history.next) });
      setHistory((held) => withOlder(held, page));
    });
  };
  return (
    <Section
      title={t('History')}
      testId="history"
      footer={correct ? t('To undo an entry, choose “Reverse” on it.') : t('History is never edited. A correction adds a new entry linked to the one it reverses.')}
    >
      {history.movements.length === 0 ? <p className="s-inset quiet">{t('No stock changes recorded yet.')}</p> : null}
      <ul>
        {history.movements.map((movement) => {
          const words = (
            <>
              <span className="s-entry-head">
                <strong>{movementTitle(movement)}</strong>
                <strong className="s-tabular">{signed(movement.quantity, unit)}</strong>
              </span>
              <span className="quiet">{movementTrace(movement, zone)}</span>
              {movement.reason ? <span className="quiet">{t('Reason: %@', knownReason(movement.reason))}</span> : null}
              <span className="quiet small s-tabular">{t('On hand after: %@', display(movement.onHandAfter, unit))}</span>
              {movement.correctedByMovementId ? <span><Badge text={t('Reversed by a later entry')} tone="neutral" icon="undo" /></span> : null}
              {movement.correctsMovementId ? <span><Badge text={t('Reverses an earlier entry')} tone="neutral" icon="undo" /></span> : null}
            </>
          );
          const testId = `movement-${movement.kind}-${movement.sequence}`;
          return (
            <li key={movement.id} className="s-movement">
              {movement.orderId && owner.can('orders.view') ? (
                <Link to={`/orders/${movement.orderId}`} named={movement.orderReference ? `#${movement.orderReference}` : undefined} className="s-entry o-row-link" data-testid={testId}>
                  {words}
                </Link>
              ) : (
                <div className="s-entry" data-testid={testId}>
                  {words}
                </div>
              )}
              {correct && canReverse(movement) ? <ActionButton title={t('Reverse')} icon="reverse" kind="plain" small label={t('Reverse this entry: %@, %@', movementTitle(movement), signed(movement.quantity, unit))} onClick={() => onReverse(movement)} testId={`reverse-${movement.sequence}`} /> : null}
            </li>
          );
        })}
      </ul>
      {history.next !== null ? (
        <div className="s-inset">
          <ActionButton title={t('Show older entries')} kind="plain" pending={runner.isPending('older')} onClick={() => void older()} testId="history-older" />
        </div>
      ) : null}
    </Section>
  );
}
