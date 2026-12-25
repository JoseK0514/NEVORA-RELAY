// Today: the owner's day in six numbers, each opening the list it counts, so a number can always
// be checked against what is behind it. A problem appears as a row of its own only while it exists.
import type { ReactNode } from 'react';
import { remakeReason } from '../../format.ts';
import { Badge, type IconName, type Tone } from '../../ui/parts.tsx';
import { DemoSection } from '../demo.tsx';
import { type Loaded, Row, Screen, Section, StockBadge, together, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { EmptyCard, useZone } from './parts.tsx';
import type { SetupProgress, Today } from './shapes.ts';
import { amount, completedOrders, coverageText, dash, duration, join, lateOrders, placeOf, serviceDay, time } from './words.ts';

export const mayLeadSetup = ['config.manage', 'business.manage'];
export const mayReview = ['exceptions.manage', 'expedite.view', 'diagnostics.view'];
export const maySeePos = ['pos.manage', 'diagnostics.view'];

/** What is left to set up, for those who can. Someone else is not told about it, and the demo arrives ready. */
export function useSetupProgress(): Loaded<SetupProgress> | null {
  const owner = useOwner();
  const told = owner.canAny(mayLeadSetup) && !owner.state.place?.demo;
  const load = useLoad<SetupProgress>(told ? '/setup' : null);
  return told ? load : null;
}

const TODAY_SHAPE: Part[] = [{ rows: 1, icon: true, detail: 1 }, { title: true, rows: 6, icon: true, end: true }, { rows: 1, icon: true, detail: 1 }, { rows: 3, icon: true }];
/** The demo starts with its sample orders, and there is nothing to set up. */
const DEMO_SHAPE: Part[] = [{ title: true, rows: 1, icon: true, foot: true }, { title: true, rows: 6, icon: true, end: true }, { rows: 1, icon: true, detail: 1 }, { rows: 3, icon: true }];
const LIST_SHAPE: Part[] = [{ rows: 4, detail: 1, end: true, foot: true }];

export function TodayScreen() {
  const owner = useOwner();
  const load = useLoad<Today>('/today');
  const setup = useSetupProgress();
  const runner = useActions();
  return (
    <Screen title="Today" load={together(load, setup)} also={setup?.data} runner={runner} waiting={owner.state.place?.demo ? DEMO_SHAPE : TODAY_SHAPE} testId="today">
      {(today) => {
        const n = today.numbers;
        return (
          <>
            <DemoSection runner={runner} />
            <Attention today={today} setup={setup?.data ?? null} />
            <Section title={serviceDay(today.serviceDay)} testId="today-numbers">
              <NumberRow to="/today/completed" testId="today-completed" title="Orders completed" value={`${n.ordersCompleted}`} icon="seal" quiet={n.ordersCompleted === 0} />
              <NumberRow
                to="/today/times"
                testId="today-average"
                title="Average time"
                detail="From the kitchen to handoff"
                value={n.averageTicketSeconds === null ? dash : duration(n.averageTicketSeconds)}
                spoken={n.averageTicketSeconds === null ? 'No orders handed off yet' : undefined}
                icon="clock"
                quiet={n.averageTicketSeconds === null}
              />
              <NumberRow
                to="/today/late"
                testId="today-late"
                title="Late orders"
                detail={`Longer than ${today.targetTicketMinutes} min`}
                value={`${n.lateOrders}`}
                icon="alertCircle"
                tone={n.lateOrders > 0 ? 'warning' : 'neutral'}
                quiet={n.lateOrders === 0}
              />
              <NumberRow to="/today/remakes" testId="today-remakes" title="Remakes" value={`${n.remakes}`} icon="again" quiet={n.remakes === 0} />
              <NumberRow
                to="/today/low"
                testId="today-low"
                title="Running low"
                value={`${n.runningLow}`}
                icon="package"
                tone={today.low.some((item) => item.status === 'negative') ? 'critical' : n.runningLow > 0 ? 'warning' : 'neutral'}
                quiet={n.runningLow === 0}
              />
              <NumberRow to="/today/waste" testId="today-wasted" title="Wasted" value={`${n.wasted}`} icon="trash" quiet={n.wasted === 0} />
            </Section>
            {today.coverage.total > 0 && today.coverage.tracked < today.coverage.total && owner.can('recipes.manage') ? (
              <Section>
                <Row
                  to="/setup/recipes"
                  icon="book"
                  title={coverageText(today.coverage)}
                  detail={today.coverage.tracked === 0 ? 'Start with your ten best sellers' : 'Add recipes for your next ten'}
                  testId="today-coverage"
                />
              </Section>
            ) : null}
            <Section>
              {owner.can('orders.view') ? <Row to="/orders" icon="receipt" title="Orders" detail="Search every ticket by number, table or item" testId="tile-orders-today" /> : null}
              <Row to="/overview" icon="grid" title="Right now, station by station" testId="today-right-now" />
              {owner.can('orders.view') ? <Row to="/days" icon="calendar" title="Earlier days" testId="today-earlier" /> : null}
            </Section>
          </>
        );
      }}
    </Screen>
  );
}

/** One of the six numbers. A zero steps back, so the numbers that need reading stand out. */
function NumberRow({ to, title, detail, value, spoken, icon, tone = 'neutral', quiet, testId }: {
  to: string;
  title: string;
  detail?: string;
  value: string;
  spoken?: string;
  icon: IconName;
  tone?: Tone;
  quiet: boolean;
  testId: string;
}) {
  return (
    <Row
      to={to}
      icon={icon}
      tone={tone}
      title={title}
      detail={detail}
      value={
        <span className={quiet ? 'd-number d-number-quiet' : 'd-number'}>
          <span aria-hidden={spoken ? 'true' : undefined} data-testid={`${testId}-value`}>
            {value}
          </span>
          {spoken ? <span className="sr-only">{spoken}</span> : null}
        </span>
      }
      testId={testId}
    />
  );
}

export const recoveryText = 'This location is being recovered. Review open orders and stock.';

/** Rows that exist only while something needs the owner. */
function Attention({ today, setup }: { today: Today; setup: SetupProgress | null }) {
  const owner = useOwner();
  const { inRecovery, needsDecision, openExceptions, pos } = today.attention;
  const posOff = pos === null || pos.status === 'disconnected';
  const rows: ReactNode[] = [];
  if (inRecovery) rows.push(<Row key="recovery" to="/setup/recovery" icon="firstAid" tone="critical" title={recoveryText} testId="today-recovery" />);
  if (setup && !setup.complete) {
    rows.push(
      <Row
        key="setup"
        to="/setup/checklist"
        icon="checklist"
        title={setup.kitchenLive ? 'The kitchen is live. Next: stock' : 'Finish setting up the kitchen'}
        detail={`${setup.completedCount} of ${setup.steps.length} steps done`}
        testId="overview-setup"
      />,
    );
  }
  if (needsDecision > 0) rows.push(<Row key="decisions" to="/kitchen" icon="pencil" tone="warning" title={needsDecision === 1 ? '1 order needs a decision' : `${needsDecision} orders need a decision`} testId="today-decisions" />);
  // The demo has no POS to connect.
  if (!owner.state.place?.demo && (posOff || pos.status === 'degraded')) {
    rows.push(
      <Row
        key="pos"
        to={owner.canAny(maySeePos) ? '/setup/pos' : undefined}
        icon={posOff ? 'unplugged' : 'alert'}
        tone={posOff ? 'critical' : 'warning'}
        title={posOff ? 'POS not connected' : 'The POS connection needs a look'}
        testId="today-pos"
      />,
    );
  }
  if (openExceptions > 0 && owner.canAny(mayReview)) {
    rows.push(<Row key="problems" to="/setup/problems" icon="alertCircle" tone="warning" title={openExceptions === 1 ? '1 problem to review' : `${openExceptions} problems to review`} testId="today-problems" />);
  }
  return rows.length > 0 ? <Section testId="today-attention">{rows}</Section> : null;
}

// MARK: The lists behind the numbers

export type TodayList = 'completed' | 'times' | 'late' | 'remakes' | 'low' | 'waste';

const LISTS: Record<TodayList, { title: string; body: (props: { today: Today }) => ReactNode }> = {
  completed: { title: 'Orders completed', body: Completed },
  times: { title: 'Time per order', body: ({ today }) => <Times today={today} rows={today.tickets} /> },
  late: { title: 'Late orders', body: ({ today }) => <Times today={today} rows={lateOrders(today.tickets)} lateOnly /> },
  remakes: { title: 'Remakes today', body: Remakes },
  low: { title: 'Running low', body: Low },
  waste: { title: 'Wasted today', body: Waste },
};

/** The same answer as Today, so a list and the number it was opened from cannot disagree. */
export function TodayListScreen({ kind }: { kind: TodayList }) {
  const load = useLoad<Today>('/today');
  const { title, body: Body } = LISTS[kind];
  return (
    <Screen title={title} back={{ to: '/today', label: 'Today' }} load={load} waiting={LIST_SHAPE} testId={`today-${kind}`}>
      {(today) => <Body today={today} />}
    </Screen>
  );
}

function Completed({ today }: { today: Today }) {
  const rows = completedOrders(today.tickets);
  if (rows.length === 0) {
    return (
      <EmptyCard title="No orders completed yet" icon="seal">
        An order appears here when it is handed off at the pass.
      </EmptyCard>
    );
  }
  return (
    <Section footer="Orders handed off since the service day began. The time is from reaching the kitchen until handoff.">
      {rows.map((ticket) => (
        <TicketRow key={ticket.runId} ticket={ticket} testId={`completed-${ticket.displayReference}`} />
      ))}
    </Section>
  );
}

function Times({ today, rows, lateOnly = false }: { today: Today; rows: Today['tickets']; lateOnly?: boolean }) {
  const target = today.targetTicketMinutes;
  const average = today.numbers.averageTicketSeconds;
  if (rows.length === 0) {
    return lateOnly ? (
      <EmptyCard title="No late orders" icon="done">
        Every order today has been inside {target} min.
      </EmptyCard>
    ) : (
      <EmptyCard title="No orders yet" icon="clock">
        An order appears here when it reaches the kitchen.
      </EmptyCard>
    );
  }
  return (
    <Section
      title={!lateOnly && average !== null ? `Average ${duration(average)} · target ${target} min` : undefined}
      footer={`Time runs from when the order reaches the kitchen until it is handed off. An order is late after ${target} min. The target is in Setup, under Restaurant settings.`}
    >
      {rows.map((ticket) => (
        <TicketRow key={ticket.runId} ticket={ticket} testId={`time-${ticket.displayReference}`} />
      ))}
    </Section>
  );
}

function TicketRow({ ticket, testId }: { ticket: Today['tickets'][number]; testId: string }) {
  const zone = useZone();
  const owner = useOwner();
  return (
    <Row
      to={owner.can('orders.view') ? `/orders/${ticket.orderId}` : undefined}
      named={`#${ticket.displayReference}`}
      title={<span className="d-ref">#{ticket.displayReference}</span>}
      detail={
        <>
          {placeOf(ticket)}
          {ticket.late || ticket.replacement ? (
            <span className="badges d-badges">
              {ticket.late ? <Badge text="Late" tone="warning" icon="alertCircle" /> : null}
              {ticket.replacement ? <Badge text="Replacement" tone="info" icon="again" /> : null}
            </span>
          ) : null}
        </>
      }
      trailing={<Pair top={duration(ticket.seconds)} bottom={ticket.handedOffAt === null ? 'Still in the kitchen' : time(ticket.openedAt, zone)} tone={ticket.late ? 'warning' : 'neutral'} />}
      testId={testId}
    />
  );
}

/** A figure with a quieter line under it, at the end of a row. */
export function Pair({ top, bottom, tone = 'neutral' }: { top: string; bottom?: string | null; tone?: Tone }) {
  return (
    <span className="d-pair">
      <span className={`d-pair-top tone-${tone}`}>{top}</span>
      {bottom ? <span className="d-pair-bottom">{bottom}</span> : null}
    </span>
  );
}

function Remakes({ today }: { today: Today }) {
  const zone = useZone();
  const owner = useOwner();
  if (today.remakes.length === 0) {
    return (
      <EmptyCard title="No remakes today" icon="done">
        A remake appears here when a cook or the pass reports a mistake.
      </EmptyCard>
    );
  }
  return (
    <Section footer="Each remake used its ingredients a second time. The first one is under Wasted.">
      {today.remakes.map((remake) => (
        <Row
          key={remake.attemptId}
          to={owner.can('orders.view') ? `/orders/${remake.orderId}` : undefined}
          named={`#${remake.displayReference}`}
          title={remake.itemName ?? 'Item'}
          detail={join([remake.reason && remakeReason(remake.reason), `#${remake.displayReference}`, time(remake.at, zone)])}
        />
      ))}
    </Section>
  );
}

function Low({ today }: { today: Today }) {
  const owner = useOwner();
  if (today.low.length === 0) {
    // The count is visible to everyone who sees Today; the stock itself is not.
    return today.numbers.runningLow > 0 ? (
      <EmptyCard title="No access to stock" icon="lock">
        {today.numbers.runningLow === 1 ? '1 ingredient is running low.' : `${today.numbers.runningLow} ingredients are running low.`} Your role doesn’t include the stock list.
      </EmptyCard>
    ) : (
      <EmptyCard title="Nothing is running low" icon="done">
        An ingredient appears here when it reaches its warning level. Set one on the ingredient.
      </EmptyCard>
    );
  }
  return (
    <Section>
      {today.low.map((item) => (
        <Row
          key={item.ingredientId}
          to={owner.can('inventory.view') ? `/inventory/${item.ingredientId}` : undefined}
          named={item.name}
          title={item.name}
          detail={<StockBadge status={item.status} />}
          trailing={<Pair top={`${amount(item.available, item.baseUnit)} available`} bottom={item.lowStockThreshold ? `Warning at ${amount(item.lowStockThreshold, item.baseUnit)}` : null} />}
          testId={`low-${item.name}`}
        />
      ))}
    </Section>
  );
}

function Waste({ today }: { today: Today }) {
  const zone = useZone();
  const owner = useOwner();
  if (today.waste.length === 0) {
    return (
      <EmptyCard title="Nothing wasted today" icon="done">
        Food reported as dropped or made wrong appears here, and so does stock recorded as waste.
      </EmptyCard>
    );
  }
  const target = (item: Today['waste'][number]): string | undefined => {
    if (item.orderId && owner.can('orders.view')) return `/orders/${item.orderId}`;
    if (item.ingredientId && owner.can('inventory.view')) return `/inventory/${item.ingredientId}`;
    return undefined;
  };
  return (
    <Section footer="A dropped or wrongly made item is listed as the item. Stock thrown away before it was used is listed as the ingredient.">
      {today.waste.map((item) => (
        <Row
          key={item.id}
          to={target(item)}
          named={(item.orderId && owner.can('orders.view') ? item.displayReference && `#${item.displayReference}` : item.name) || undefined}
          title={item.name ?? 'Item'}
          detail={join([item.reason && (item.kind === 'prepared' ? remakeReason(item.reason) : item.reason), item.displayReference && `#${item.displayReference}`, item.by, time(item.at, zone)])}
          value={amount(item.quantity, item.unit)}
          testId={`waste-${item.name ?? 'item'}`}
        />
      ))}
    </Section>
  );
}
