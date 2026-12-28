// Today: what needs the owner, each thing with what to do about it, and four numbers that open the list
// they count. The arrows beside the date show an earlier day in the same place. The same order and words
// as the iPhone app (ios/Relay/Features/Manager/TodayScreen.swift).
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { t } from '../../i18n.ts';
import { remakeReason } from '../../format.ts';
import { ActionButton, Badge, Icon, type Tone } from '../../ui/parts.tsx';
import { DemoSection } from '../demo.tsx';
import { type Loaded, LoadFailed, Row, Screen, Section, together, useActions, useLoad, useOwner } from '../kit.tsx';
import { placesOf } from '../model.ts';
import { stepInto, stepOut, useQuery } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { mayLeadSetup, mayReview, type Need, needsYou, ordersToday } from './attention.ts';
import { Review } from './days.tsx';
import { EmptyCard, Note, useZone } from './parts.tsx';
import { useFixes } from './records.tsx';
import type { DailyReview, ExceptionItem, SetupProgress, Today } from './shapes.ts';
import { amount, completedOrders, dash, dateTime, duration, isDay, join, lateOrders, placeOf, serviceDay, stepDay, time } from './words.ts';

const TODAY_SHAPE: Part[] = [{ rows: 1 }, { title: true, rows: 2, icon: true, detail: 1 }, { title: true, rows: 5, detail: 1, end: true }];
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

/** What Today is made of. All of it is there before the page is, so that nothing pushes the numbers down later. */
function useDay(): { load: Loaded<Today>; setup: SetupProgress | null; problems: ExceptionItem[] | null } {
  const owner = useOwner();
  const load = useToday();
  // Someone who does not set up is not told what is left, and the practice kitchen arrives ready.
  const told = owner.canAny(mayLeadSetup) && !owner.state.place?.demo;
  const setup = useLoad<SetupProgress>(told ? '/setup' : null);
  const reviews = owner.canAny(mayReview);
  const problems = useLoad<{ exceptions: ExceptionItem[] }>(reviews ? '/exceptions' : null, { status: 'open' });
  // A list that could not be read again may name one that is solved by now: then they are only counted.
  const open = problems.error ? null : (problems.data?.exceptions ?? null);
  return { load: together(together(load, told ? setup : null), reviews ? problems : null), setup: setup.data, problems: open };
}

/** An earlier day: the one asked for, and the last one that has arrived. */
function useEarlierDay(): { day: string | null; load: Loaded<DailyReview>; shown: DailyReview | null; first: boolean; go: (day: string | null) => void; step: (by: 1 | -1, today: string) => void } {
  const owner = useOwner();
  const [query, setQuery] = useQuery();
  const asked = query.get('day');
  const day = asked && isDay(asked) && owner.can('orders.view') ? asked : null;
  const [opened] = useState(day);
  const load = useLoad<DailyReview>(day ? '/daily-review' : null, { serviceDay: day });
  const [shown, setShown] = useState<DailyReview | null>(null);
  const next = day ? (load.data ?? shown) : null;
  if (next !== shown) setShown(next);
  // Opened by its address, the page waits for that day as it does for everything else.
  const go = (to: string | null) => {
    if (to && !new URLSearchParams(location.search).get('day')) stepInto(`?day=${to}`);
    else if (to || !stepOut()) setQuery({ day: to ?? '' });
  };
  return {
    day,
    load,
    shown: next,
    first: day !== null && day === opened && next === null,
    go,
    // From the address, which already has the last tap: two quick ones go two days.
    step: (by, today) => go(stepDay(new URLSearchParams(location.search).get('day'), by, today)),
  };
}

export function TodayScreen() {
  const runner = useActions();
  const { load, setup, problems } = useDay();
  const earlier = useEarlierDay();
  const also = useMemo(() => [setup, problems], [setup, problems]);
  return (
    <Screen
      title={earlier.day ? t('Earlier day') : t('Today')}
      actions={earlier.day ? <ActionButton title={t('Today')} kind="plain" small onClick={() => earlier.go(null)} testId="day-today" /> : undefined}
      load={together(load, earlier.first ? earlier.load : null)}
      also={also}
      runner={runner}
      waiting={TODAY_SHAPE}
      testId="today"
    >
      {(today) => (
        <>
          <DayRow today={today.serviceDay} asked={earlier.day} step={(by) => earlier.step(by, today.serviceDay)} />
          {earlier.day && earlier.load.error && !earlier.load.data ? (
            <LoadFailed load={earlier.load} />
          ) : earlier.shown ? (
            // Another day is on its way: these are not the numbers of the date above.
            <div className="o-body d-review" inert={earlier.shown.serviceDay !== earlier.day}>
              <Review review={earlier.shown} />
            </div>
          ) : (
            <div className="o-body d-review" inert={earlier.day !== null}>
              <NeedsYou today={today} setup={setup} problems={problems} runner={runner} />
              <DemoSection runner={runner} />
              <Numbers today={today} />
            </div>
          )}
        </>
      )}
    </Screen>
  );
}

/** The day being read, between the arrows to the one before and the one after. Never past today. */
function DayRow({ today, asked, step }: { today: string; asked: string | null; step: (by: 1 | -1) => void }) {
  const owner = useOwner();
  const { place, session } = owner.state;
  const shown = asked ?? today;
  const several = session ? placesOf(session).length > 1 : false;
  const steps = owner.can('orders.view');
  return (
    <section className="d-days" aria-label={t('Day')}>
      {steps ? (
        <button type="button" className="d-step" aria-label={t('Previous day')} onClick={() => step(-1)} data-testid="day-previous">
          <span className="d-flip">
            <Icon name="chevron" />
          </span>
        </button>
      ) : null}
      <p aria-live="polite" data-testid="review-day">
        <strong>{serviceDay(shown)}</strong>
        {several ? <span className="quiet small">{place?.location.name}</span> : null}
      </p>
      {steps ? (
        <button type="button" className="d-step" aria-label={t('Next day')} disabled={asked === null} onClick={() => step(1)} data-testid="day-next">
          <Icon name="chevron" />
        </button>
      ) : null}
    </section>
  );
}

const TEST_IDS: Record<Exclude<Need['key'], 'problem'>, string> = {
  recovery: 'today-recovery',
  setup: 'overview-setup',
  late: 'today-late-now',
  old: 'today-old',
  decisions: 'today-decisions',
  pos: 'today-pos',
  problems: 'today-problems',
  stock: 'today-low',
};

/** Everything that needs someone, most urgent first. The whole row does what its second line says. */
function NeedsYou({ today, setup, problems, runner }: { today: Today; setup: SetupProgress | null; problems: ExceptionItem[] | null; runner: ReturnType<typeof useActions> }) {
  const owner = useOwner();
  const fixes = useFixes(runner);
  const needs = needsYou({ today, setup, problems, demo: owner.state.place?.demo === true, canAny: owner.canAny });
  return (
    <>
      <Section title={t('Needs you')} testId="today-attention">
        {needs.length === 0 ? <Row icon="done" tone="good" title={t('Nothing needs your attention right now.')} testId="today-calm" /> : null}
        {needs.map(({ key, text, action, tone, icon, to, named, problem, fix }) => (
          <Row
            key={problem?.id ?? key}
            icon={icon}
            tone={tone}
            title={text}
            detail={action ? <span className="d-do">{action}</span> : undefined}
            to={to}
            named={named}
            onClick={problem && fix ? () => void fixes.start(problem, fix.kind) : undefined}
            disabled={fixes.busy}
            trailing={problem && fixes.pending(problem) ? <span className="spinner" aria-hidden="true" /> : undefined}
            testId={problem ? `${fix || to !== '/setup/problems' ? 'fix' : 'problem'}-${problem.type}` : TEST_IDS[key as keyof typeof TEST_IDS]}
          />
        ))}
      </Section>
      {fixes.sheet}
    </>
  );
}

function Numbers({ today }: { today: Today }) {
  const owner = useOwner();
  const n = today.numbers;
  // The number is the length of the list behind it.
  const orders = owner.can('orders.view') ? ordersToday(today.tickets) : n.ordersCompleted;
  return (
    <Section title={t('The day so far')} testId="today-numbers">
      {/* The list that can be searched, with every order of the day. Someone who may not see orders gets the ones handed off. */}
      <NumberRow to={owner.can('orders.view') ? `/orders?day=${today.serviceDay}` : '/today/completed'} testId="today-completed" title={t('Orders')} detail={t('%lld handed off', n.ordersCompleted)} value={`${orders}`} quiet={orders === 0} />
      <NumberRow
        to="/today/times"
        testId="today-average"
        title={t('Average time')}
        detail={t('From the kitchen to handoff')}
        value={n.averageTicketSeconds === null ? dash : duration(n.averageTicketSeconds)}
        spoken={n.averageTicketSeconds === null ? t('No orders handed off yet') : undefined}
        quiet={n.averageTicketSeconds === null}
      />
      <NumberRow
        to="/today/late"
        testId="today-late"
        title={t('Late')}
        detail={t('Longer than %lld min', today.targetTicketMinutes)}
        value={`${n.lateOrders}`}
        tone={n.lateOrders > 0 ? 'warning' : 'neutral'}
        quiet={n.lateOrders === 0}
      />
      <NumberRow to="/today/remakes" testId="today-remakes" title={t('Remakes and waste')} detail={t('%lld remade · %lld wasted', n.remakes, n.wasted)} />
      {owner.can('orders.view') ? <Row to="/today/report" title={t('Full report')} testId="today-report" /> : null}
    </Section>
  );
}

/** One of the four numbers. A zero steps back, so the numbers that need reading stand out. */
function NumberRow({ to, title, detail, value, spoken, tone = 'neutral', quiet, testId }: {
  to: string;
  title: string;
  detail?: string;
  /** Left out where the line under the title already has the counts. */
  value?: string;
  spoken?: string;
  tone?: Tone;
  quiet?: boolean;
  testId: string;
}) {
  return (
    <Row
      to={to}
      tone={tone}
      title={title}
      detail={detail}
      value={value === undefined ? undefined : (
        <span className={quiet ? 'd-number d-number-quiet' : 'd-number'}>
          <span aria-hidden={spoken ? 'true' : undefined} data-testid={`${testId}-value`}>
            {value}
          </span>
          {spoken ? <span className="sr-only">{spoken}</span> : null}
        </span>
      )}
      testId={testId}
    />
  );
}

/** Tickets of an earlier service day that nobody finished. They are not among today's numbers. */
function Old({ today }: { today: Today }) {
  const owner = useOwner();
  const zone = useZone();
  if (today.oldTickets.length === 0) {
    return (
      <EmptyCard title={t('No old tickets')} icon="done">
        {t('Every ticket from an earlier day is finished or closed.')}
      </EmptyCard>
    );
  }
  return (
    <Section footer={owner.can('exceptions.manage') ? t('Open a ticket to close it.') : t('An owner or manager can close them.')} testId="old-tickets">
      {today.oldTickets.map((ticket) => (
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
    </Section>
  );
}

// MARK: The lists behind the numbers

export type TodayList = 'old' | 'completed' | 'times' | 'late' | 'remakes';

const LISTS: Record<TodayList, { title: () => string; body: (props: { today: Today }) => ReactNode }> = {
  old: { title: () => t('From an earlier day'), body: Old },
  completed: { title: () => t('Orders completed'), body: Completed },
  times: { title: () => t('Average time'), body: ({ today }) => <Times today={today} rows={today.tickets} /> },
  late: { title: () => t('Late orders'), body: ({ today }) => <Times today={today} rows={lateOrders(today.tickets)} lateOnly /> },
  remakes: { title: () => t('Remakes and waste'), body: RemakesAndWaste },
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
        {t('Orders appear here after hand off.')}
      </EmptyCard>
    );
  }
  return (
    <Section>
      {rows.map((ticket) => (
        <TicketRow key={ticket.runId} ticket={ticket} testId={`completed-${ticket.displayReference}`} />
      ))}
    </Section>
  );
}

function Times({ today, rows, lateOnly = false }: { today: Today; rows: Today['tickets']; lateOnly?: boolean }) {
  const owner = useOwner();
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
      footer={owner.can('config.manage') ? t('An order is late after %lld min. Change it under Setup, then Restaurant.', target) : t('An order is late after %lld min.', target)}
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

function RemakesAndWaste({ today }: { today: Today }) {
  return (
    <>
      <Remakes today={today} />
      <Waste today={today} />
    </>
  );
}

function Remakes({ today }: { today: Today }) {
  const zone = useZone();
  const owner = useOwner();
  if (today.remakes.length === 0) {
    return (
      <Section title={t('Remade')}>
        <Note icon="done" title={t('Nothing remade today')} />
      </Section>
    );
  }
  return (
    <Section title={t('Remade')} testId="remade">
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

function Waste({ today }: { today: Today }) {
  const zone = useZone();
  const owner = useOwner();
  if (today.waste.length === 0) {
    return (
      <Section title={t('Wasted')}>
        <Note icon="done" title={t('Nothing wasted today')} />
      </Section>
    );
  }
  const target = (item: Today['waste'][number]): string | undefined => {
    if (item.orderId && owner.can('orders.view')) return `/orders/${item.orderId}`;
    if (item.ingredientId && owner.can('inventory.view')) return `/inventory/${item.ingredientId}`;
    return undefined;
  };
  return (
    <Section title={t('Wasted')} testId="wasted">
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
