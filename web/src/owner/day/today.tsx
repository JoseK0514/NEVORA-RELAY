// Today: the owner's day in six numbers, each opening the list it counts, so a number can always
// be checked against what is behind it. A problem appears as a row of its own only while it exists.
import { type ReactNode, useEffect } from 'react';
import { t } from '../../i18n.ts';
import { remakeReason } from '../../format.ts';
import { Badge, type IconName, type Tone } from '../../ui/parts.tsx';
import { DemoSection } from '../demo.tsx';
import { type Loaded, Row, Screen, Section, StockBadge, together, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { mayReview, maySeePos, type Need, needsYou, recoveryText } from './attention.ts';
import { EmptyCard, useZone } from './parts.tsx';
import type { SetupProgress, Today } from './shapes.ts';
import { amount, completedOrders, coverageText, dash, dateTime, duration, join, lateOrders, placeOf, recipesLeft, serviceDay, time } from './words.ts';

export { mayReview, maySeePos, recoveryText };
export const mayLeadSetup = ['config.manage', 'business.manage'];

/** What is left to set up, for those who can. Someone else is not told about it, and the demo arrives ready. */
export function useSetupProgress(): Loaded<SetupProgress> | null {
  const owner = useOwner();
  const told = owner.canAny(mayLeadSetup) && !owner.state.place?.demo;
  const load = useLoad<SetupProgress>(told ? '/setup' : null);
  return told ? load : null;
}

const TODAY_SHAPE: Part[] = [{ rows: 1, icon: true }, { title: true, rows: 6, icon: true, end: true }, { rows: 1, icon: true, detail: 1 }, { rows: 3, icon: true }];
/** The demo starts with its sample orders, and there is nothing to set up. */
const DEMO_SHAPE: Part[] = [{ title: true, rows: 1, icon: true, foot: true }, { rows: 1, icon: true }, { title: true, rows: 6, icon: true, end: true }, { rows: 1, icon: true, detail: 1 }, { rows: 3, icon: true }];
const LIST_SHAPE: Part[] = [{ rows: 4, detail: 1, end: true, foot: true }];

const AGAIN_MS = 15_000;

/**
 * An order becomes late by waiting, which nothing announces. The numbers are read again when the
 * next open order passes the target, so Today never says that all is well when it no longer is.
 */
function useToday(): Loaded<Today> {
  const load = useLoad<Today>('/today');
  const { data, reload } = load;
  useEffect(() => {
    if (!data) return;
    const target = data.targetTicketMinutes * 60;
    const waits = data.tickets.flatMap((t) => (t.handedOffAt === null && !t.closedByManager && !t.late && t.seconds !== null ? [target - t.seconds] : []));
    if (waits.length === 0) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    // New numbers end this and start it over. While a read fails there are none, so it is tried again.
    const readAgain = async () => {
      await reload();
      if (!over) timer = setTimeout(() => void readAgain(), AGAIN_MS);
    };
    timer = setTimeout(() => void readAgain(), Math.max(3, Math.min(...waits) + 2) * 1000);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [data, reload]);
  return load;
}

export function TodayScreen() {
  const owner = useOwner();
  const load = useToday();
  const setup = useSetupProgress();
  const runner = useActions();
  return (
    <Screen title={t('Today')} load={together(load, setup)} also={setup?.data} runner={runner} waiting={owner.state.place?.demo ? DEMO_SHAPE : TODAY_SHAPE} testId="today">
      {(today) => {
        const n = today.numbers;
        return (
          <>
            <DemoSection runner={runner} />
            <Attention today={today} setup={setup?.data ?? null} />
            {today.oldTickets.length > 0 ? <OldTickets today={today} atMost={5} /> : null}
            <Section title={serviceDay(today.serviceDay)} testId="today-numbers">
              <NumberRow to="/today/completed" testId="today-completed" title={t('Orders completed')} value={`${n.ordersCompleted}`} icon="seal" quiet={n.ordersCompleted === 0} />
              <NumberRow
                to="/today/times"
                testId="today-average"
                title={t('Average time')}
                detail={t('From the kitchen to handoff')}
                value={n.averageTicketSeconds === null ? dash : duration(n.averageTicketSeconds)}
                spoken={n.averageTicketSeconds === null ? t('No orders handed off yet') : undefined}
                icon="clock"
                quiet={n.averageTicketSeconds === null}
              />
              <NumberRow
                to="/today/late"
                testId="today-late"
                title={t('Late orders')}
                detail={t('Longer than %lld min', today.targetTicketMinutes)}
                value={`${n.lateOrders}`}
                icon="alertCircle"
                tone={n.lateOrders > 0 ? 'warning' : 'neutral'}
                quiet={n.lateOrders === 0}
              />
              <NumberRow to="/today/remakes" testId="today-remakes" title={t('Remakes')} value={`${n.remakes}`} icon="again" quiet={n.remakes === 0} />
              <NumberRow
                to="/today/low"
                testId="today-low"
                title={t('Running low')}
                value={`${n.runningLow}`}
                icon="package"
                tone={today.low.some((item) => item.status === 'negative') ? 'critical' : n.runningLow > 0 ? 'warning' : 'neutral'}
                quiet={n.runningLow === 0}
              />
              <NumberRow to="/today/waste" testId="today-wasted" title={t('Wasted')} value={`${n.wasted}`} icon="trash" quiet={n.wasted === 0} />
            </Section>
            {today.coverage.total > 0 && today.coverage.tracked < today.coverage.total && owner.can('recipes.manage') ? (
              <Section>
                <Row
                  to="/setup/recipes"
                  icon="book"
                  title={coverageText(today.coverage)}
                  detail={today.coverage.tracked === 0 ? t('Start with your ten best sellers') : recipesLeft(today.coverage.total - today.coverage.tracked)}
                  testId="today-coverage"
                />
              </Section>
            ) : null}
            <Section>
              {owner.can('orders.view') ? <Row to="/orders" icon="receipt" title={t('Orders')} detail={t('Search every ticket by number, table or item')} testId="tile-orders-today" /> : null}
              <Row to="/overview" icon="grid" title={t('Right now, station by station')} testId="today-right-now" />
              {owner.can('orders.view') ? <Row to="/days" icon="calendar" title={t('Earlier days')} testId="today-earlier" /> : null}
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

const TEST_IDS: Record<Need['key'], string> = {
  recovery: 'today-recovery',
  setup: 'overview-setup',
  late: 'today-late-now',
  old: 'today-old',
  decisions: 'today-decisions',
  pos: 'today-pos',
  problems: 'today-problems',
};

/** One sentence that says whether the owner is needed, and for what first. Anything else that needs them is a row under it. */
function Attention({ today, setup }: { today: Today; setup: SetupProgress | null }) {
  const owner = useOwner();
  const [first, ...rest] = needsYou(today, setup, owner.state.place?.demo === true, owner.canAny);
  const row = (need: Need) => <Row key={need.key} to={need.to} icon={need.icon} tone={need.tone} title={need.text} detail={need.detail} testId={TEST_IDS[need.key]} />;
  return (
    <Section testId="today-attention">
      <div className="d-headline" data-testid="today-headline">
        {first ? row(first) : <Row icon="done" tone="good" title={t('Nothing needs you right now')} testId="today-calm" />}
      </div>
      {rest.map(row)}
      {/* The kitchen works without the stock part, so it does not call for attention. */}
      {setup?.kitchenLive && !setup.complete ? (
        <Row to="/setup/checklist" icon="checklist" title={t('The kitchen is live. Next: stock')} detail={t('%lld of %lld steps done', setup.completedCount, setup.steps.length)} testId="overview-setup" />
      ) : null}
    </Section>
  );
}

/** Tickets of an earlier service day that nobody finished. They are not among today's numbers. */
function OldTickets({ today, atMost = Number.POSITIVE_INFINITY }: { today: Today; atMost?: number }) {
  const owner = useOwner();
  const zone = useZone();
  const rows = today.oldTickets.slice(0, atMost);
  const more = today.oldTickets.length > rows.length;
  const closes = owner.can('exceptions.manage');
  return (
    <Section
      title={Number.isFinite(atMost) ? t('Still open from an earlier day') : undefined}
      footer={closes ? t('Not counted in today’s numbers. Open a ticket to close it.') : t('Not counted in today’s numbers. An owner or manager can close them.')}
      testId="old-tickets"
    >
      {rows.map((ticket) => (
        <Row
          key={ticket.runId}
          to={owner.can('orders.view') ? `/orders/${ticket.orderId}` : undefined}
          named={`#${ticket.displayReference}`}
          title={<span className="d-ref">#{ticket.displayReference}</span>}
          detail={placeOf(ticket)}
          trailing={<span className="d-time">{dateTime(ticket.openedAt, zone)}</span>}
          testId={`old-${ticket.displayReference}`}
        />
      ))}
      {more ? <Row to="/today/old" title={t('See all %lld', today.oldTickets.length)} testId="old-all" /> : null}
    </Section>
  );
}

function Old({ today }: { today: Today }) {
  return today.oldTickets.length === 0 ? (
    <EmptyCard title={t('No tickets from earlier days')} icon="done">
      {t('A ticket nobody finished appears here once its day is over.')}
    </EmptyCard>
  ) : (
    <OldTickets today={today} />
  );
}

// MARK: The lists behind the numbers

export type TodayList = 'old' | 'completed' | 'times' | 'late' | 'remakes' | 'low' | 'waste';

const LISTS: Record<TodayList, { title: () => string; body: (props: { today: Today }) => ReactNode }> = {
  old: { title: () => t('Still open from an earlier day'), body: Old },
  completed: { title: () => t('Orders completed'), body: Completed },
  times: { title: () => t('Time per order'), body: ({ today }) => <Times today={today} rows={today.tickets} /> },
  late: { title: () => t('Late orders'), body: ({ today }) => <Times today={today} rows={lateOrders(today.tickets)} lateOnly /> },
  remakes: { title: () => t('Remakes today'), body: Remakes },
  low: { title: () => t('Running low'), body: Low },
  waste: { title: () => t('Wasted today'), body: Waste },
};

/** The same answer as Today, so a list and the number it was opened from cannot disagree. */
export function TodayListScreen({ kind }: { kind: TodayList }) {
  const load = useToday();
  const { title, body: Body } = LISTS[kind];
  return (
    <Screen title={title()} back={{ to: '/today', label: t('Today') }} load={load} waiting={LIST_SHAPE} testId={`today-${kind}`}>
      {(today) => <Body today={today} />}
    </Screen>
  );
}

function Completed({ today }: { today: Today }) {
  const rows = completedOrders(today.tickets);
  if (rows.length === 0) {
    return (
      <EmptyCard title={t('No orders completed yet')} icon="seal">
        {t('An order appears here when it is handed off at the pass.')}
      </EmptyCard>
    );
  }
  return (
    <Section footer={t('Orders handed off since the service day began. The time is from reaching the kitchen until handoff.')}>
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
      <EmptyCard title={t('No late orders')} icon="done">
        {t('Every order today has been inside %lld min.', target)}
      </EmptyCard>
    ) : (
      <EmptyCard title={t('No orders yet')} icon="clock">
        {t('An order appears here when it reaches the kitchen.')}
      </EmptyCard>
    );
  }
  return (
    <Section
      title={!lateOnly && average !== null ? t('Average %@ · target %lld min', duration(average), target) : undefined}
      footer={t('Time runs from when the order reaches the kitchen until it is handed off. An order is late after %lld min. The target is in Setup, under Restaurant settings.', target)}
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
              {ticket.late ? <Badge text={t('Late')} tone="warning" icon="alertCircle" /> : null}
              {ticket.replacement ? <Badge text={t('Replacement')} tone="info" icon="again" /> : null}
            </span>
          ) : null}
        </>
      }
      trailing={
        // Nobody tapped it, so how long it took is not known.
        ticket.closedByManager || ticket.seconds === null ? (
          <Pair top={t('Closed')} bottom={t('By a manager')} />
        ) : (
          <Pair top={duration(ticket.seconds)} bottom={ticket.handedOffAt === null ? t('Still in the kitchen') : time(ticket.openedAt, zone)} tone={ticket.late ? 'warning' : 'neutral'} />
        )
      }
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
      <EmptyCard title={t('No remakes today')} icon="done">
        {t('A remake appears here when a cook or the pass reports a mistake.')}
      </EmptyCard>
    );
  }
  return (
    <Section footer={t('Each remake used its ingredients a second time. The first one is under Wasted.')}>
      {today.remakes.map((remake) => (
        <Row
          key={remake.attemptId}
          to={owner.can('orders.view') ? `/orders/${remake.orderId}` : undefined}
          named={`#${remake.displayReference}`}
          title={remake.itemName ?? t('Item')}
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
      <EmptyCard title={t('No access to stock')} icon="lock">
        {today.numbers.runningLow === 1 ? t('1 ingredient is running low.') : t('%lld ingredients are running low.', today.numbers.runningLow)} {t('Your role doesn’t include the stock list.')}
      </EmptyCard>
    ) : (
      <EmptyCard title={t('Nothing is running low')} icon="done">
        {t('An ingredient appears here when it reaches its warning level. Set one on the ingredient.')}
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
          trailing={<Pair top={t('%@ available', amount(item.available, item.baseUnit))} bottom={item.lowStockThreshold ? t('Warning at %@', amount(item.lowStockThreshold, item.baseUnit)) : null} />}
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
      <EmptyCard title={t('Nothing wasted today')} icon="done">
        {t('Food reported as dropped or made wrong appears here, and so does stock recorded as waste.')}
      </EmptyCard>
    );
  }
  const target = (item: Today['waste'][number]): string | undefined => {
    if (item.orderId && owner.can('orders.view')) return `/orders/${item.orderId}`;
    if (item.ingredientId && owner.can('inventory.view')) return `/inventory/${item.ingredientId}`;
    return undefined;
  };
  return (
    <Section footer={t('A dropped or wrongly made item is listed as the item. Stock thrown away before it was used is listed as the ingredient.')}>
      {today.waste.map((item) => (
        <Row
          key={item.id}
          to={target(item)}
          named={(item.orderId && owner.can('orders.view') ? item.displayReference && `#${item.displayReference}` : item.name) || undefined}
          title={item.name ?? t('Item')}
          detail={join([item.reason && (item.kind === 'prepared' ? remakeReason(item.reason) : item.reason), item.displayReference && `#${item.displayReference}`, item.by, time(item.at, zone)])}
          value={amount(item.quantity, item.unit)}
          testId={`waste-${item.name ?? 'item'}`}
        />
      ))}
    </Section>
  );
}
