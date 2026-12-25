import { useEffect, useState } from 'react';
import { ActionButton, Badge } from '../../ui/parts.tsx';
import type { ActionRunner } from '../../model.ts';
import { ConfirmSheet, ReasonSheet, Row, Screen, Section, StockBadge, useActions, useLoad, useOwner } from '../kit.tsx';
import { display, signed } from '../quantity.ts';
import { Link, useOpenedFrom } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { Amount, Remark } from './parts.tsx';
import { ConversionSheet, StockEntrySheet, ThresholdSheet, type StockEntry } from './StockSheets.tsx';
import type { IngredientDetail, Movement, StockCount } from './types.ts';
import { canReverse, countFinalized, countSaved, dateTime, type History, movementTitle, movementTrace, withNewest, withOlder, withOnHand } from './words.ts';

const PAGE = { limit: '100' };

type OpenSheet = { kind: 'entry'; entry: StockEntry } | { kind: 'conversion' } | { kind: 'threshold' } | { kind: 'reverse'; movement: Movement } | { kind: 'discard'; count: StockCount };

const enterCount = (countId: string): OpenSheet => ({ kind: 'entry', entry: { kind: 'count', countId } });

/** What both screens of an ingredient do: read it, open a sheet over it, and say what was saved. */
function useIngredient(ingredientId: string) {
  const owner = useOwner();
  const load = useLoad<IngredientDetail>(`/inventory/${encodeURIComponent(ingredientId)}`, PAGE);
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

/** The everyday screen: the figures, and the three things people record. */
export function IngredientScreen({ ingredientId }: { ingredientId: string }) {
  const { owner, load, runner, sheet, setSheet, startLongCount } = useIngredient(ingredientId);
  // Opened from the list, from a portion's stock movements or from a recipe: back goes there.
  const back = useOpenedFrom((path) => !path.startsWith(`/inventory/${ingredientId}`), { to: '/inventory', label: 'Inventory' });
  return (
    <Screen title={load.data?.ingredient.name ?? null} kind="Ingredient" back={back} load={load} waiting={INGREDIENT_SHAPE} runner={runner} testId="ingredient">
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
        return (
          <>
            <Section footer={ingredient.estimated ? 'Estimate. Recipe quantities are averages, so the real amount on the shelf can differ until you count.' : undefined}>
              <div className="s-summary">
                <dl className="s-figures">
                  <Figure label="On hand" text={ingredient.onHand} unit={unit} testId="stock-on-hand" />
                  <Figure label="Reserved" text={ingredient.reserved} unit={unit} testId="stock-reserved" />
                  <Figure label="Available" text={ingredient.available} unit={unit} testId="stock-available" />
                </dl>
                <div className="badges">
                  <StockBadge status={ingredient.status} />
                  {ingredient.quarantined ? <Badge text="Needs recovery review" tone="critical" /> : null}
                </div>
                {ingredient.status === 'negative' ? <Remark icon="belowZero" tone="critical">More was used than recorded as received. Count this ingredient to correct it.</Remark> : null}
                {owner.can('inventory.manage') ? (
                  <div className="s-record">
                    <ActionButton title="Add stock" icon="plus" onClick={() => setSheet({ kind: 'entry', entry: { kind: 'receive' } })} testId="action-receive" />
                    <ActionButton title="Count" icon="numbers" kind="plain" pending={runner.isPending('open-count')} onClick={count} testId="action-count" />
                    <ActionButton title="Waste" icon="trash" kind="plain" onClick={() => setSheet({ kind: 'entry', entry: { kind: 'spoilage' } })} testId="action-spoilage" />
                  </div>
                ) : null}
                {ingredient.usedToday !== undefined && ingredient.wastedToday !== undefined ? (
                  <p className="s-today" data-testid="stock-today">
                    <span>Used today {display(ingredient.usedToday, unit)}</span>{' '}
                    <span>Wasted today {display(ingredient.wastedToday, unit)}</span>
                  </p>
                ) : null}
              </div>
            </Section>
            {open ? <OpenCount count={open} unit={unit} runner={runner} onSheet={setSheet} /> : null}
            <Section>
              <Row title="Details" detail="History, reserved for tickets, pack sizes, warning level, recipes" to={`/inventory/${ingredientId}/details`} testId="ingredient-details" />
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
  const from = useOpenedFrom((path) => path === `/inventory/${ingredientId}`, { to: `/inventory/${ingredientId}`, label: 'Ingredient' });
  const manage = owner.can('inventory.manage');
  return (
    <Screen title="Details" called={`${load.data?.ingredient.name ?? from.label} details`} back={{ to: `/inventory/${ingredientId}`, label: load.data?.ingredient.name ?? from.label }} load={load} waiting={RECORDS_SHAPE} runner={runner} testId="ingredient-records">
      {(detail) => {
        const { ingredient, counts, conversions, reservations, usedByRecipes } = detail;
        const unit = ingredient.baseUnit;
        const threshold = ingredient.lowStockThreshold;
        const open = counts.find((c) => c.status === 'open');
        const closed = counts.filter((c) => c.status !== 'open');
        return (
          <>
            <Section title="Warning level">
              <Row
                title={threshold === null ? 'No warning level set' : 'Low-stock warning'}
                detail={threshold === null ? undefined : `Below ${display(threshold, unit)}`}
                testId="warning-level"
                trailing={
                  manage ? (
                    <ActionButton title={threshold === null ? 'Set' : 'Change'} label={threshold === null ? 'Set a low-stock warning' : 'Change low-stock warning'} kind="plain" small onClick={() => setSheet({ kind: 'threshold' })} testId="action-threshold" />
                  ) : undefined
                }
              />
            </Section>

            {open ? <OpenCount count={open} unit={unit} runner={runner} onSheet={setSheet} /> : null}
            {manage && !open ? (
              <Section footer="For a count that takes a while. Deliveries and tickets recorded after you start are kept when the count is finalized.">
                <div className="s-inset">
                  <ActionButton title="Count while stock is moving" icon="hash" kind="plain" pending={runner.isPending('open-count')} onClick={() => void startLongCount()} testId="action-count-long" />
                </div>
              </Section>
            ) : null}

            {conversions.length > 0 || manage ? (
              <Section title="Pack sizes" testId="pack-sizes">
                {conversions.map((c) => (
                  <Row key={c.id} title={`1 ${c.fromUnit}`} value={display(c.basePerUnit, unit)} />
                ))}
                {manage ? (
                  <div className="s-inset">
                    <ActionButton title="Add a pack size" icon="plus" kind="plain" small onClick={() => setSheet({ kind: 'conversion' })} testId="action-conversion" />
                  </div>
                ) : null}
              </Section>
            ) : null}

            {reservations.length > 0 ? (
              <Section title="Reserved for tickets" testId="reservations">
                {reservations.map((r) => (
                  <Row
                    key={r.id}
                    title={`#${r.orderReference} · ${r.itemName ?? ''} · portion ${r.portionNo}`}
                    value={display(r.quantity, unit)}
                    to={owner.can('orders.view') ? `/orders/${r.orderId}` : undefined}
                    named={`#${r.orderReference}`}
                  />
                ))}
              </Section>
            ) : null}

            {usedByRecipes.length > 0 ? (
              <Section title="Used in" testId="used-in">
                {usedByRecipes.map((r) => (
                  <Row key={r.id} title={r.name} named={r.name} to={`/recipes/${r.id}`} />
                ))}
              </Section>
            ) : null}

            {closed.length > 0 ? (
              <Section title="Past counts" testId="past-counts">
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
            if (entry.kind === 'receive') runner.confirm(withOnHand('Stock added', result, unit));
            else if (entry.kind === 'spoilage') runner.confirm(withOnHand('Waste recorded', result, unit));
            else if (entry.kind === 'count') runner.confirm('Counted amount saved. Finalize the count to apply it.');
            else runner.confirm(withOnHand(countSaved(result, unit), result, unit));
          }}
        />
      );
    }
    case 'conversion':
      return <ConversionSheet ingredient={ingredient} onClose={onClose} done={(pack) => runner.confirm(`Pack size saved: 1 ${pack.name} is ${display(pack.amount, ingredient.baseUnit)}`)} />;
    case 'threshold':
      return <ThresholdSheet ingredient={ingredient} onClose={onClose} done={(level) => runner.confirm(level === null ? 'Low-stock warning turned off' : `Low-stock warning set at ${display(level, ingredient.baseUnit)}`)} />;
    case 'reverse': {
      let reversed: Record<string, unknown> | undefined;
      return (
        <ReasonSheet
          title="Reverse this entry?"
          message={`A new entry is added that undoes “${movementTitle(sheet.movement)}”. Both stay in the history.`}
          confirm="Reverse"
          suggestions={['Entered twice', 'Wrong amount', 'Wrong ingredient']}
          submit={async (reason) => {
            reversed = (await owner.command('inventory.correctMovement', { movementId: sheet.movement.id, reason })).result;
          }}
          done={() => runner.confirm(withOnHand('Entry reversed', reversed, ingredient.baseUnit))}
          onClose={onClose}
        />
      );
    }
    case 'discard':
      return (
        <ConfirmSheet
          title="Discard this count?"
          message={`${ingredient.name} stays at ${display(ingredient.onHand, ingredient.baseUnit)} on hand. What was counted is not used, and the count is kept under past counts as discarded.`}
          confirm="Discard count"
          cancel="Keep counting"
          act={() => owner.command('inventory.voidCount', { countId: sheet.count.id, reason: 'Discarded before finalizing' })}
          done={() => runner.confirm('Count discarded. On hand stays as it was.')}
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
    <Section title="Count in progress" testId="count-open" footer="Stock received or used after the count started is kept: finalizing adjusts only the difference found at the moment the count began.">
      <Row title="Expected when the count started" value={display(count.expectedAtCutoff, unit)} testId="count-expected" />
      {counted !== null ? <Row title="Counted" value={display(counted, unit)} testId="count-observed" /> : null}
      {counted !== null && count.timing === 'ambiguous' ? <Remark icon="question" tone="warning">Stock moved during the count and it’s unclear whether it was included.</Remark> : null}
      {owner.can('inventory.manage') ? (
        <div className="s-inset s-inset-row">
          {counted !== null && owner.can('inventory.correct') ? (
            <ActionButton
              title="Finalize count"
              icon="seal"
              pending={runner.isPending('finalize')}
              onClick={() => void finalize()}
              testId="count-finalize"
            />
          ) : null}
          <ActionButton title={counted === null ? 'Enter counted amount' : 'Change counted amount'} icon="pencil" kind={counted === null ? 'action' : 'plain'} onClick={() => onSheet(enterCount(count.id))} testId="count-record" />
          <ActionButton title="Discard this count" kind="plain" onClick={() => onSheet({ kind: 'discard', count })} testId="count-discard" />
        </div>
      ) : null}
    </Section>
  );
}

function PastCount({ count, unit }: { count: StockCount; unit: string }) {
  const zone = useOwner().state.place?.location.timezone;
  const adjusted = count.adjustment === null ? '' : ` · adjusted ${signed(count.adjustment, unit)}`;
  const by = [count.finalizedBy ? `By ${count.finalizedBy}` : null, count.finalizedAt ? dateTime(count.finalizedAt, zone) : null].filter(Boolean).join(' · ');
  return (
    <div className="s-entry">
      <CountBadge status={count.status} />
      <p className="s-tabular">{`Expected ${display(count.expectedAtCutoff, unit)} · counted ${display(count.observedQuantity, unit)}${adjusted}`}</p>
      {count.statusReason ? <p className="quiet small">{count.statusReason}</p> : null}
      {by ? <p className="quiet small">{by}</p> : null}
    </div>
  );
}

function CountBadge({ status }: { status: string }) {
  if (status === 'finalized') return <Badge text="Finalized" tone="good" />;
  if (status === 'needs_recount') return <Badge text="Needs recount" tone="warning" icon="undo" />;
  if (status === 'void') return <Badge text="Discarded" tone="neutral" icon="wrong" />;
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
      title="History"
      testId="history"
      footer={correct ? 'History is never edited. To undo a delivery, spoilage or opening amount, choose “Reverse” on it.' : 'History is never edited. A correction adds a new entry linked to the one it reverses.'}
    >
      {history.movements.length === 0 ? <p className="s-inset quiet">No stock changes recorded yet.</p> : null}
      <ul>
        {history.movements.map((movement) => {
          const words = (
            <>
              <span className="s-entry-head">
                <strong>{movementTitle(movement)}</strong>
                <strong className="s-tabular">{signed(movement.quantity, unit)}</strong>
              </span>
              <span className="quiet">{movementTrace(movement, zone)}</span>
              {movement.reason ? <span className="quiet">Reason: {movement.reason}</span> : null}
              <span className="quiet small s-tabular">On hand after: {display(movement.onHandAfter, unit)}</span>
              {movement.correctedByMovementId ? <span><Badge text="Reversed by a later entry" tone="neutral" icon="undo" /></span> : null}
              {movement.correctsMovementId ? <span><Badge text="Reverses an earlier entry" tone="neutral" icon="undo" /></span> : null}
            </>
          );
          const testId = `movement-${movement.kind}-${movement.sequence}`;
          return (
            <li key={movement.id} className="s-movement">
              {movement.orderId && owner.can('orders.view') ? (
                <Link to={`/orders/${movement.orderId}`} className="s-entry o-row-link" data-testid={testId}>
                  {words}
                </Link>
              ) : (
                <div className="s-entry" data-testid={testId}>
                  {words}
                </div>
              )}
              {correct && canReverse(movement) ? <ActionButton title="Reverse" icon="reverse" kind="plain" small label={`Reverse this entry: ${movementTitle(movement)}, ${signed(movement.quantity, unit)}`} onClick={() => onReverse(movement)} testId={`reverse-${movement.sequence}`} /> : null}
            </li>
          );
        })}
      </ul>
      {history.next !== null ? (
        <div className="s-inset">
          <ActionButton title="Show older entries" kind="plain" pending={runner.isPending('older')} onClick={() => void older()} testId="history-older" />
        </div>
      ) : null}
    </Section>
  );
}
