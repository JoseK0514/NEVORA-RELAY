// Orders: every ticket, found by number, table or item, and one ticket from the POS to handoff.
import { useEffect, useState } from 'react';
import { t } from '../../i18n.ts';
import type { BoardOrder, Change } from '../../types.ts';
import { remakeReason } from '../../format.ts';
import { noteWarns } from '../../kitchen.ts';
import { offered, REPLACEMENT, tripName } from '../../kitchen.ts';
import { ActionButton, Badge, Icon, useStore } from '../../ui/parts.tsx';
import { DecisionSheet, decisionTitle, ReplacementSheet, type SheetContext } from '../../ui/Sheets.tsx';
import { FormSheet, type Loaded, LoadFailed, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { Bar } from '../../ui/wait.tsx';
import { alreadyKnown, memoryOf } from '../memory.ts';
import { useOpenedFrom, useQuery } from '../router.tsx';
import { type Part, Skeleton } from '../skeleton.tsx';
import { Segments } from '../stock/parts.tsx';
import { movementTitle } from '../stock/words.ts';
import { Choices, EmptyCard, Fact, KitchenStateBadge, Note, useZone } from './parts.tsx';
import type { Attempt, OrderDetail, OrderList, OrderRun } from './shapes.ts';
import { actorName, amount, blockedReason, closedHow, closedTicket, closing, dash, dateTime, dayAwareTime, DISPOSITIONS, dispositionName, duration, join, joinPages, kitchenTime, kitchenWords, knownReason, orderWords, placeOf, remakeName, reservationWords, saleWords, serviceDay, signed, time } from './words.ts';

const states = () =>
  [
    ['all', t('All')],
    ['held', t('Held')],
    ['active', t('In the kitchen')],
    ['ready', t('Ready')],
    ['handed_off', t('Handed off')],
    ['canceled', t('Canceled')],
  ] as const;

const LIST_SHAPE: Part[] = [{ rows: 6, detail: 1, end: true }];
const ORDER_PARTS: Part[] = [{ title: true, rows: 3, detail: 1 }, { title: true, rows: 4 }];
const ORDER_SHAPE: Part[] = [{ as: 'facts', rows: 4 }, ...ORDER_PARTS];
const PORTION_SHAPE: Part[] = [{ as: 'facts', rows: 5 }, { title: true, rows: 3 }];

type Rows = OrderList['orders'];
/** Pages reached with "Show older orders". The first page keeps refreshing on its own. */
interface Older {
  rows: Rows;
  next: string | null;
}

const placedAt = (order: Rows[number]): string => order.placedAt;

export function OrdersScreen() {
  const owner = useOwner();
  const runner = useActions();
  const [query, setQuery] = useQuery();
  const q = query.get('q') ?? '';
  const state = query.get('state') ?? '';
  const day = query.get('day') ?? '';
  const [typed, setTyped] = useState(q);
  useEffect(() => {
    if (typed.trim() === q) return;
    // Wait briefly so typing does not send a request per letter.
    const timer = setTimeout(() => setQuery({ q: typed.trim() }), 250);
    return () => clearTimeout(timer);
  });
  const filter = { q: q || null, state: state || null, serviceDay: day || null, limit: '100' };
  const load = useLoad<OrderList>('/orders', filter);
  const key = `older ${JSON.stringify(filter)}`;
  const [pages, setPages] = useState<{ key: string; older: Older } | null>(null);
  const older = pages?.key === key ? pages.older : ((memoryOf(owner).get(key) as Older | undefined) ?? null);
  const showOlder = (before: string) =>
    runner.run('older', async () => {
      const page = await owner.get<OrderList>('/orders', { ...filter, before });
      // The rows on screen are kept too: as new orders push them off the first page, none goes missing.
      const next = { rows: joinPages(older?.rows ?? load.data?.orders ?? [], true, page.orders, placedAt), next: page.nextBefore };
      memoryOf(owner).set(key, next);
      setPages({ key, older: next });
    });
  // Each new first page takes its place in what was read, so a rush of new orders leaves no gap.
  const list = load.data;
  useEffect(() => {
    if (!list) return;
    setPages((now) => {
      const read = now?.key === key ? now.older : (memoryOf(owner).get(key) as Older | undefined);
      if (!read) return now;
      const next = { ...read, rows: joinPages(list.orders, list.nextBefore !== null, read.rows, placedAt) };
      memoryOf(owner).set(key, next);
      return { key, older: next };
    });
  }, [list, key, owner]);
  const back = day ? { to: '/overview', label: t('Right now') } : { to: '/today', label: t('Today') };
  const from = useOpenedFrom((path) => ['/today', '/overview', '/days'].includes(path), back);

  return (
    <Screen title={t('Orders')} back={from} runner={runner} testId="orders">
      <div className="d-filters">
        <label className="o-search">
          <Icon name="search" size={18} />
          <span className="sr-only">{t('Search orders')}</span>
          <input type="search" placeholder={t('Ticket, table or item')} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="orders-search" />
        </label>
        <Segments label={t('Kitchen state')} value={state || 'all'} onChange={(value) => setQuery({ state: value === 'all' ? '' : value })} options={states().map(([value, label]) => ({ value, label }))} testId="orders-state" />
        {day ? (
          <p className="d-day">
            <span>
              <span className="quiet">{t('Service day')}</span> <strong>{serviceDay(day)}</strong>
            </span>
            <ActionButton title={t('Show every day')} kind="plain" small onClick={() => setQuery({ day: '' })} testId="orders-every-day" />
          </p>
        ) : null}
      </div>
      <OrderResults load={load} older={older} searching={q !== '' || state !== ''} typed={q !== ''} pending={runner.isPending('older')} showOlder={(before) => void showOlder(before)} />
    </Screen>
  );
}

function OrderResults({ load, older, searching, typed, pending, showOlder }: { load: Loaded<OrderList>; older: Older | null; searching: boolean; typed: boolean; pending: boolean; showOlder: (before: string) => void }) {
  const list = load.data;
  if (!list) {
    return load.error ? <LoadFailed load={load} /> : <Skeleton parts={LIST_SHAPE} />;
  }
  if (list.orders.length === 0) {
    return (
      <EmptyCard title={searching ? t('No matching orders') : t('No orders')} icon="receipt" testId="orders-empty">
        {typed ? t('Check the ticket number, table or item name.') : searching ? null : t('Orders appear here when the POS sends them.')}
      </EmptyCard>
    );
  }
  const next = older ? older.next : list.nextBefore;
  return (
    <>
      <Section testId="orders-list">
        {joinPages(list.orders, list.nextBefore !== null, older?.rows ?? [], placedAt).map((order) => (
          <OrderRow key={order.id} order={order} />
        ))}
      </Section>
      {next ? <ActionButton title={t('Show older orders')} kind="plain" pending={pending} onClick={() => showOlder(next)} testId="orders-older" /> : null}
    </>
  );
}

function OrderRow({ order }: { order: Rows[number] }) {
  const zone = useZone();
  const replacements = order.replacements ?? order.runs - 1;
  return (
    <Row
      to={`/orders/${order.id}`}
      named={`#${order.displayReference}`}
      title={
        <>
          <span className="d-ref">#{order.displayReference}</span> <span className="d-aside">{placeOf(order)}</span>
        </>
      }
      detail={
        <>
          {/* "2 × Burger" is not taken apart at the end of a line. */}
          <span className="d-summary">{order.summary.replace(/ × /g, '\u00a0×\u00a0')}</span>
          <span className="badges d-badges">
            <KitchenStateBadge state={order.kitchenState} />
            {replacements > 0 ? <Badge text={replacements === 1 ? t('Replacement sent') : t('%lld replacements sent', replacements)} tone="info" icon="again" /> : null}
            {order.openChanges > 0 ? <Badge text={t('Needs decision')} tone="warning" icon="pencil" /> : null}
            {order.commercialState !== 'open' ? <Badge text={orderWords(order.commercialState)} tone="neutral" /> : null}
          </span>
        </>
      }
      trailing={<span className="d-time">{dayAwareTime(order.placedAt, zone)}</span>}
      testId={`order-${order.displayReference}`}
    />
  );
}

// MARK: One order

interface Deciding {
  order: BoardOrder;
  change: Change;
  decision: string;
}

/** One order from POS ticket to handoff: every run, every portion, and who did what. */
export function OrderDetailScreen({ id }: { id: string }) {
  const owner = useOwner();
  const runner = useActions();
  const zone = useZone();
  const load = useLoad<OrderDetail>(`/orders/${id}`);
  const [deciding, setDeciding] = useState<Deciding | null>(null);
  const [closingRun, setClosingRun] = useState<string | null>(null);
  const back = useOpenedFrom((path) => !path.startsWith('/orders/') && path !== '/', { to: '/orders', label: t('Orders') });
  const live = owner.state.live;
  const order = load.data?.order;
  const closed = load.data && closedTicket(load.data);
  const open = load.data?.runs.find((run) => run.canClose);
  const toClose = load.data?.runs.find((run) => run.id === closingRun);
  // The row that was pressed said this much already.
  const [row] = useState(() => alreadyKnown<OrderList>(owner, '/orders').flatMap((list) => list.orders).find((o) => o.id === id));
  return (
    <Screen title={order ? `#${order.displayReference}` : null} kind={t('Order')} back={back} load={load} known={row ? <OrderFacts order={row} /> : undefined} waiting={row ? ORDER_PARTS : ORDER_SHAPE} runner={runner} testId="order">
      {(detail) => (
        <>
          <OrderFacts order={detail.order} closed={closed} />
          {/* Offered by the server, only once the ticket is late and still open. */}
          {open ? (
            <Section testId="close-ticket-offer">
              <div className="o-row d-wrap">
                <span className="o-icon tone-warning">
                  <Icon name="hourglass" />
                </span>
                <span className="o-words">
                  <span className="o-row-title">{open.seconds === null ? t('Still open') : t('Still open after %@', duration(open.seconds))}</span>
                  <span className="o-row-detail">{t('If nobody will finish it on a kitchen screen, close it here.')}</span>
                </span>
                <ActionButton title={t('Close ticket')} kind="plain" small onClick={() => setClosingRun(open.id)} testId="close-ticket" />
              </div>
            </Section>
          ) : null}
          <Section title={t('Items')} testId="order-items">
            {detail.lines.map((line) => (
              <Line key={line.id} line={line} />
            ))}
          </Section>
          {detail.changes.length > 0 ? (
            <Section title={t('Changes after cooking started')} testId="order-changes">
              {detail.changes.map((change) => (
                <div className="o-row d-stack" key={change.id}>
                  <p className="o-row-title">{change.summary}</p>
                  {change.decisions.length === 0 ? (
                    <>
                      <Badge text={t('Waiting for a decision')} tone="warning" icon="pencil" />
                      <OpenDecision orderId={id} changeId={change.id} decide={setDeciding} />
                    </>
                  ) : null}
                  {change.decisions.map((decision) => (
                    <p className="o-row-detail" key={`${decision.decision} ${decision.reason}`}>
                      {decisionTitle(decision.decision)} · {decision.actor ? actorName(decision.actor) : dash} · {knownReason(decision.reason)}
                    </p>
                  ))}
                </div>
              ))}
            </Section>
          ) : null}
          {detail.runs.map((run) => (
            <Run key={run.id} orderId={id} reference={detail.order.displayReference} run={run} name={tripName(run, detail.runs) ?? t('Original order')} />
          ))}
          {detail.handoffs.length > 0 ? (
            <Section title={t('Handoffs')} testId="order-handoffs">
              {detail.handoffs.map((handoff) => {
                // Counted over the runs, as their headings are.
                const name = tripName(handoff, detail.runs);
                // Closing is not a handoff: nobody at the pass tapped anything.
                const byManager = detail.runs.find((run) => run.generation === handoff.generation)?.closedOutcome;
                const title = byManager ? (name ? t('%@ closed by a manager', name) : t('Closed by a manager')) : name ? t('%@ handed off', name) : t('Handed off');
                return <Row key={handoff.id} icon="seal" title={title} detail={`${time(handoff.committedAt, zone)} · ${handoff.actor ? actorName(handoff.actor) : dash}`} />;
              })}
            </Section>
          ) : null}
          <Section title={t('Timeline')} testId="order-timeline">
            <ol className="d-timeline">
              {detail.timeline.map((entry, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two entries can share a time and a text
                <li key={index}>
                  <span className="d-timeline-at">{time(entry.at, zone)}</span>
                  <span className="o-words">
                    <span>{entry.text}</span>
                    {entry.actor ? <span className="o-row-detail">{actorName(entry.actor)}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          </Section>
          {/* Kept for tracing an order back to the POS; not needed to read the order. The practice kitchen has no POS. */}
          {owner.state.place?.demo ? null : (
            <Section title={t('POS record')} testId="order-pos-record">
              <Fact label={t('POS reference')} value={detail.order.externalOrderId} />
              <Fact label={t('POS revision')} value={`${detail.order.revisionNo}`} />
            </Section>
          )}
          {owner.can('exceptions.manage') && detail.lines.some((line) => line.blockedReason !== null) ? (
            <div className="d-block-action">
              <ActionButton
                title={t('Try this order again')}
                icon="again"
                kind="plain"
                pending={runner.isPending('reprocess')}
                onClick={() => void runner.run('reprocess', () => owner.command('orders.reprocess', { orderId: id }), t('Order checked again with the recipes and stations as they are now'))}
                testId="reprocess"
              />
              <p className="o-foot">{t('Orders go by themselves once the item has a station. Use this only if this one didn’t.')}</p>
            </div>
          ) : null}
          {deciding && live ? <Decide {...deciding} ctx={{ model: owner, live, board: runner, close: () => setDeciding(null) }} /> : null}
          {toClose ? <CloseTicketSheet detail={detail} run={toClose} done={(outcome) => runner.confirm(outcome === 'cooked' ? t('#%@ closed. It was cooked.', detail.order.displayReference) : t('#%@ closed. It was not cooked.', detail.order.displayReference))} onClose={() => setClosingRun(null)} /> : null}
        </>
      )}
    </Screen>
  );
}

/** What an order is. From the list of orders all of it is known but how the sale stands. */
function OrderFacts({ order, closed = null }: { order: Rows[number] | OrderDetail['order']; closed?: ReturnType<typeof closedTicket> }) {
  const zone = useZone();
  return (
    <Section testId="order-facts">
      <div className="d-inset badges">
        {closed ? <Badge text={t('Closed')} tone="info" icon="seal" /> : <KitchenStateBadge state={order.kitchenState} />}
        {'recoveryRequired' in order && order.recoveryRequired ? <Badge text={t('Needs recovery review')} tone="critical" /> : null}
      </div>
      <Fact label={t('Service')} value={placeOf(order)} />
      <Fact label={t('Placed')} value={dateTime(order.placedAt, zone)} />
      <Fact label={t('Sale')} value={'paymentState' in order ? saleWords(order.commercialState, order.paymentState) : <span className="loading" aria-hidden="true"><Bar width="6em" /></span>} />
      {closed ? (
        <>
          <Fact label={t('Closed by')} value={join([closed.by ?? dash, closed.at && dayAwareTime(closed.at, zone)])} testId="closed-by" />
          <Fact label={t('How')} value={closedHow(closed.outcome)} testId="closed-how" />
        </>
      ) : null}
    </Section>
  );
}

type Outcome = 'cooked' | 'not_cooked';

/**
 * Closes a ticket nobody finished on a screen. Both answers say what they do to stock before one is
 * chosen, and none is chosen beforehand: the wrong one would deduct the wrong amount.
 */
function CloseTicketSheet({ detail, run, done, onClose }: { detail: OrderDetail; run: OrderRun; done: (outcome: Outcome) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  const [disposition, setDisposition] = useState<string>('waste');
  const effect = closing(run);
  const asksFood = outcome === 'not_cooked' && effect.started > 0;
  const withoutStation = detail.lines.filter((line) => line.blockedReason !== null).map((line) => line.name);
  const undecided = detail.changes.some((change) => change.decisions.length === 0);
  const submit = async () => {
    if (!outcome) return false;
    const ok = await runner.run('close', () =>
      owner.command('kitchen.closeTicket', { runId: run.id, outcome, ...(asksFood ? { disposition } : {}), expectedOrderVersion: detail.order.version, expectedRunVersion: run.version }),
    );
    if (ok) done(outcome);
    return ok;
  };
  return (
    <FormSheet title={t('Close ticket #%@', detail.order.displayReference)} confirm={t('Close ticket')} disabled={outcome === ''} runner={runner} submit={submit} onClose={onClose} testId="close-ticket-sheet">
      <Choices
        legend={t('Was it cooked?')}
        options={[
          ['cooked', t('It was cooked'), `${effect.cooked} ${t('The order counts as sent out.')}`],
          ['not_cooked', t('It was not cooked'), effect.notCooked],
        ]}
        value={outcome}
        onChange={(next) => setOutcome(next as Outcome)}
        testId="close-outcome"
      />
      <p className="quiet" data-testid="close-kept">
        {effect.kept}
      </p>
      {withoutStation.length > 0 ? <p className="quiet">{withoutStation.length === 1 ? t('%@ never reached the kitchen, so nothing is deducted for it.', withoutStation.join(', ')) : t('%@ never reached the kitchen, so nothing is deducted for them.', withoutStation.join(', '))}</p> : null}
      {undecided ? <p className="quiet">{t('The change waiting for a decision is closed with the ticket.')}</p> : null}
      {asksFood ? <Choices legend={t('What happened to the food that was started?')} options={DISPOSITIONS.map((d) => [d, dispositionName(d)] as const)} value={disposition} onChange={setDisposition} testId="close-food" /> : null}
    </FormSheet>
  );
}

function Line({ line }: { line: OrderDetail['lines'][number] }) {
  const names = (line.modifiers ?? []).flatMap((m) => (m.name ? [m.name] : []));
  return (
    <div className="o-row d-line">
      <span className="d-count">{amount(line.orderedQuantity)}</span>
      <span className="o-words">
        <span className={line.canceled ? 'o-row-title d-struck' : 'o-row-title'}>
          <span className="sr-only">{t('times')} </span>
          {line.name}
        </span>
        {names.length > 0 ? <span className="o-row-detail">{names.join(', ')}</span> : null}
        {line.note ? (
          <span className="o-row-detail">
            {/* An allergy looks here as it does in the kitchen. */}
            <span className={noteWarns(line.note) ? 'tone-critical' : undefined}>
              <Icon name={noteWarns(line.note) ? 'alert' : 'note'} size={16} /> {line.note}
            </span>
          </span>
        ) : null}
        {line.canceled ? (
          <span className="d-badges">
            <Badge text={t('Canceled')} tone="critical" icon="wrong" />
          </span>
        ) : line.releasedQuantity !== line.orderedQuantity ? (
          <span className="d-badges">
            <Badge text={t('%@ released to the kitchen', amount(line.releasedQuantity))} tone="neutral" icon="pause" />
          </span>
        ) : null}
        {line.blockedReason ? (
          <span className="tone-warning small">
            <Icon name="alert" size={16} /> {blockedReason(line.blockedReason)}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** A replacement is not a decision of its own: sending it answers the change. */
const Decide = ({ order, change, decision, ctx }: Deciding & { ctx: SheetContext }) => (decision === REPLACEMENT ? <ReplacementSheet order={order} ctx={ctx} /> : <DecisionSheet {...{ order, change, decision, ctx }} />);

/** The decision buttons, when this person may decide and the live board has the ticket; otherwise where it is decided. */
function OpenDecision({ orderId, changeId, decide }: { orderId: string; changeId: string; decide: (deciding: Deciding) => void }) {
  const owner = useOwner();
  const live = owner.state.live;
  if (!owner.can('kitchen.resolve')) return <p className="o-row-detail">{t('Someone at the pass or a manager decides what happens to this item.')}</p>;
  if (!live) return null;
  return <LiveDecision {...{ live, orderId, changeId, decide }} />;
}

function LiveDecision({ live, orderId, changeId, decide }: { live: NonNullable<ReturnType<typeof useOwner>['state']['live']>; orderId: string; changeId: string; decide: (deciding: Deciding) => void }) {
  const owner = useOwner();
  const { board } = useStore(live, live.getState);
  const order = board?.orders.find((o) => o.id === orderId);
  const change = order?.changes.find((c) => c.id === changeId);
  if (!order || !change) return <p className="o-row-detail">{t('Decide this on the Kitchen tab.')}</p>;
  return (
    <div className="d-buttons">
      {offered(change, owner.can('kitchen.remake')).map((decision) => (
        <ActionButton key={decision} title={decisionTitle(decision)} kind="plain" small onClick={() => decide({ order, change, decision })} testId={`order-decision-${decision}`} />
      ))}
    </div>
  );
}

function Run({ orderId, reference, run, name }: { orderId: string; reference: string; run: OrderRun; name: string }) {
  const took = kitchenTime(run);
  return (
    <Section
      title={`${name} · ${run.closedOutcome ? t('Closed') : kitchenWords(run.state)}`}
      footer={
        run.closedOutcome ? (
          [
            run.closedBy ? t('Closed by %@.', run.closedBy) : t('Closed by a manager.'),
            run.closedOutcome === 'cooked' ? t('It was cooked. How long it took is not known.') : t('It was not cooked. How long it took is not known.'),
          ].join(' ')
        ) : took || run.reason ? (
          <>
            {took ? <span data-testid={`run-time-${run.generation}`}>{took}</span> : null}
            {took && run.reason ? <br /> : null}
            {run.reason ? t('Reason: %@', knownReason(run.reason)) : null}
          </>
        ) : null
      }
      testId={`run-${run.generation}`}
    >
      {run.attempts.map((attempt) => (
        <Row
          key={attempt.id}
          to={`/orders/${orderId}/portions/${attempt.id}`}
          named={`#${reference} · ${attempt.itemName}`}
          title={join([attempt.itemName, t('portion %lld', attempt.portionNo), attempt.attemptNumber > 1 && remakeName(attempt.attemptNumber)])}
          detail={
            <>
              <span className="badges d-badges">
                {run.closedOutcome === 'cooked' && attempt.state === 'handed_off' ? <Badge text={t('Closed as cooked')} tone="neutral" icon="done" /> : <AttemptState state={attempt.state} />}
                {attempt.consumed ? <Badge text={t('Stock used')} tone="info" icon="package" /> : null}
                {attempt.current ? null : <Badge text={t('Replaced')} tone="neutral" icon="undo" />}
              </span>
              {attempt.dispositionRecord ? <span className="d-reason">{join([t('Prepared food: %@', dispositionName(attempt.dispositionRecord.classification)), attempt.dispositionRecord.reason && knownReason(attempt.dispositionRecord.reason)])}</span> : null}
            </>
          }
          testId={`attempt-${run.generation}-${attempt.portionNo}-${attempt.attemptNumber}`}
        />
      ))}
    </Section>
  );
}

function AttemptState({ state }: { state: string }) {
  const text = kitchenWords(state);
  if (state === 'canceled') return <Badge text={text} tone="critical" />;
  if (state === 'ready' || state === 'handed_off') return <Badge text={text} tone="good" />;
  if (state === 'preparing') return <Badge text={text} tone="warning" icon="flame" />;
  return <Badge text={text} tone="neutral" icon="circle" />;
}

// MARK: One portion

/** One preparation: the recipe it was promised, who worked it and the stock it moved. */
export function PortionScreen({ orderId, attemptId }: { orderId: string; attemptId: string }) {
  const load = useLoad<OrderDetail>(`/orders/${orderId}`);
  const attempt = load.data?.runs.flatMap((run) => run.attempts).find((a) => a.id === attemptId);
  // The way back is called what this screen was opened from, until the order says its number.
  const from = useOpenedFrom((path) => path === `/orders/${orderId}`, { to: `/orders/${orderId}`, label: t('Order') });
  const reference = load.data ? `#${load.data.order.displayReference}` : null;
  return (
    <Screen title={attempt ? `${reference} · ${attempt.itemName}` : reference} kind={t('Portion')} back={{ to: `/orders/${orderId}`, label: reference ?? from.label }} load={load} waiting={PORTION_SHAPE} testId="portion">
      {() => (attempt ? <Portion attempt={attempt} /> : <EmptyCard title={t('This portion is not part of the order')} icon="question" />)}
    </Screen>
  );
}

function Portion({ attempt }: { attempt: Attempt }) {
  const owner = useOwner();
  const zone = useZone();
  const recipe = attempt.recipe;
  return (
    <>
      <Section>
        <Fact label={t('State')} value={kitchenWords(attempt.state)} />
        {recipe?.name ? (
          <Fact label={t('Recipe')} value={recipe.versionNumber ? t('%@ · version %lld', recipe.name, recipe.versionNumber) : recipe.name} />
        ) : (
          <Fact label={t('Recipe')} value={t('None · stock not tracked')} tone="warning" />
        )}
        {attempt.remakeReason ? <Fact label={t('Remake reason')} value={remakeReason(attempt.remakeReason)} /> : null}
        {attempt.canceledReason ? <Fact label={t('Stopped because')} value={knownReason(attempt.canceledReason)} /> : null}
        {attempt.dispositionRecord ? <Fact label={t('Prepared food')} value={dispositionName(attempt.dispositionRecord.classification)} /> : null}
      </Section>
      <Section title={t('Stations')}>
        {attempt.tasks.map((task) => (
          <Row
            key={task.id}
            title={`${task.stationLabel} · ${kitchenWords(task.state)}`}
            detail={
              task.startedAt || task.readyAt ? (
                <>
                  {task.startedAt ? t('Started %@ by %@', time(task.startedAt, zone), task.startedBy ?? dash) : null}
                  {task.startedAt && task.readyAt ? <br /> : null}
                  {task.readyAt ? t('Ready %@ by %@', time(task.readyAt, zone), task.readyBy ?? dash) : null}
                </>
              ) : undefined
            }
          />
        ))}
      </Section>
      {attempt.reservations.length > 0 ? (
        <Section title={t('Reserved stock')}>
          {attempt.reservations.map((reservation) => (
            <Fact key={reservation.ingredient} label={reservation.ingredient} value={`${amount(reservation.initialQuantity, reservation.baseUnit)} · ${reservationWords(reservation.state)}`} />
          ))}
        </Section>
      ) : null}
      <Section title={t('Stock movements')}>
        {attempt.movements.length === 0 ? <Note>{t('No stock has moved for this portion.')}</Note> : null}
        {attempt.movements.map((movement) => (
          <Row
              key={movement.id}
              to={owner.can('inventory.view') ? `/inventory/${movement.ingredientId}` : undefined}
              named={movement.ingredient}
              title={movement.ingredient}
              detail={join([movementTitle(movement), movement.actor ? actorName(movement.actor) : dash, time(movement.occurredAt, zone), t('on hand after %@', amount(movement.onHandAfter, movement.baseUnit))])}
              value={signed(movement.quantity, movement.baseUnit)}
              testId={`attempt-movement-${movement.ingredient}`}
            />
        ))}
      </Section>
    </>
  );
}
