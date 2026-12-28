// What is happening right now: the live kitchen board, and the overview station by station.
import { type ReactNode, useEffect } from 'react';
import { t } from '../../i18n.ts';
import type { LiveStore } from '../../live.ts';
import type { Workspace } from '../../model.ts';
import { Board } from '../../ui/Board.tsx';
import { Elapsed, ServerClock, TicketTarget, type Tone, useStore } from '../../ui/parts.tsx';
import { SampleOrderButton } from '../demo.tsx';
import { Empty, Feedback, Row, Screen, Section, together, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { IntegrationBadge, Note, useUnits, useZone } from './parts.tsx';
import { plainSummary } from './problems.ts';
import type { Overview } from './shapes.ts';
import { mayReview, maySeePos, recoveryText, useSetupProgress } from './today.tsx';
import { dateTime, providerName, serviceDay } from './words.ts';

const mayUseKitchen = ['kitchen.view', 'expedite.view', 'kitchen.work'];

/** The pass's board, for the owner: the same tickets and the same actions as the kitchen's own screens. */
export function KitchenScreen() {
  const owner = useOwner();
  const { place, live, session } = owner.state;
  const runner = useActions();
  useEffect(() => {
    document.title = t('Kitchen · Relay');
  }, []);
  if (!place || !live) return null;
  if (!owner.canAny(mayUseKitchen)) {
    return (
      <Screen title={t('Kitchen')}>
        <div className="o-card">
          <Empty title={t('No kitchen access')} icon="lock">
            {t('Your role doesn’t include the kitchen board.')}
          </Empty>
        </div>
      </Screen>
    );
  }
  const workspace: Workspace = {
    businessName: place.businessName,
    role: place.role,
    location: place.location,
    userName: session?.user.displayName ?? '',
    mode: 'expediter',
    can: owner.can,
  };
  return (
    <div className="d-kitchen" data-testid="kitchen">
      <header className="o-title">
        <h1 tabIndex={-1}>{t('Kitchen')}</h1>
        <SampleOrderButton runner={runner} />
      </header>
      <Board model={owner} live={live} workspace={workspace} mode="expediter" />
      <Feedback runner={runner} />
    </div>
  );
}

/** A count that leads somewhere. One that is not zero is the thing to read; zeros step back. */
function Count({ to, title, count, tone = 'neutral', testId }: { to?: string; title: string; count: number; tone?: Tone; testId?: string }) {
  return <Row to={to} tone={tone} title={title} value={<span className={count === 0 ? 'd-number d-number-quiet' : 'd-number'}>{count}</span>} testId={testId} />;
}

/** What is under it counts by the server's clock, as the kitchen's screens do. */
function OnServerClock({ live, children }: { live: LiveStore; children: ReactNode }) {
  const { serverClockOffset } = useStore(live, live.getState);
  return <ServerClock value={serverClockOffset}>{children}</ServerClock>;
}

const NOW_SHAPE: Part[] = [{ title: true, rows: 3, end: true }, { title: true, rows: 3, detail: 1 }, { title: true, rows: 2, end: true }];

export function OverviewScreen() {
  const { live } = useOwner().state;
  return live ? (
    <OnServerClock live={live}>
      <RightNow />
    </OnServerClock>
  ) : (
    <RightNow />
  );
}

function RightNow() {
  const owner = useOwner();
  const unitOf = useUnits();
  const zone = useZone();
  const load = useLoad<Overview>('/overview');
  const setupLoad = useSetupProgress();
  const setup = setupLoad?.data;
  const kitchen = owner.canAny(mayUseKitchen) ? '/kitchen' : undefined;
  return (
    <Screen title={t('Right now')} back={{ to: '/today', label: t('Today') }} load={together(load, setupLoad)} also={setup} waiting={NOW_SHAPE} testId="overview">
      {(now) => (
        <TicketTarget value={owner.state.place?.location.targetTicketMinutes ?? 10}>
          {now.authority.status === 'recovery' ? (
            <Section>
              <Row to="/setup/recovery" icon="firstAid" tone="critical" title={recoveryText()} />
            </Section>
          ) : null}
          {setup && !setup.complete ? (
            <Section>
              <Row to="/setup/checklist" icon="checklist" title={t('Finish setting up')} detail={t('%lld of %lld steps done', setup.completedCount, setup.steps.length)} testId="overview-setup" />
            </Section>
          ) : null}
          {/* What needs someone now, most urgent first. */}
          <Section title={t('Tickets right now')}>
            {now.kitchen.needsDecision > 0 ? <Count to={kitchen} title={t('Waiting for a decision')} count={now.kitchen.needsDecision} tone="warning" testId="tile-decisions" /> : null}
            <Count to={kitchen} title={t('Ready to hand off')} count={now.kitchen.ready} tone={now.kitchen.ready > 0 ? 'good' : 'neutral'} testId="tile-ready" />
            <Count to={kitchen} title={t('In the kitchen')} count={now.kitchen.cooking} testId="tile-cooking" />
            <Count to={kitchen} title={t('Held')} count={now.kitchen.held} testId="tile-held" />
            {now.kitchen.oldestOpenAt ? <Row title={t('Oldest open ticket')} trailing={<Elapsed since={now.kitchen.oldestOpenAt} />} /> : null}
          </Section>
          {now.stations.length > 0 ? (
            <Section title={t('Portions at each station')} testId="overview-stations">
              {now.stations.map((station) => (
                <Row
                  key={station.id}
                  title={station.label}
                  detail={
                    [station.queued > 0 ? t('%lld to start', station.queued) : null, station.preparing > 0 ? t('%lld started', station.preparing) : null].filter(Boolean).join(' · ') || t('Nothing waiting')
                  }
                  trailing={station.oldestAt && station.queued + station.preparing > 0 ? <Elapsed since={station.oldestAt} /> : undefined}
                  testId={`station-${station.label}`}
                />
              ))}
            </Section>
          ) : null}
          {owner.can('orders.view') ? (
            <Section title={t('Today · %@', serviceDay(now.serviceDay))}>
              <Count to={`/orders?day=${now.serviceDay}`} title={t('Orders')} count={now.kitchen.ordersToday} testId="overview-orders" />
              <Count to={`/orders?day=${now.serviceDay}&state=handed_off`} title={t('Handed off')} count={now.kitchen.handedOffToday} testId="overview-handed-off" />
            </Section>
          ) : null}
          {owner.can('inventory.view') ? (
            <Section title={t('Stock')}>
              {/* Only what needs a look; a row of zeros says nothing. */}
              {now.inventory.negative + now.inventory.low + now.inventory.incompleteCoverage === 0 ? <Row icon="done" title={t('No stock warnings')} /> : null}
              {now.inventory.negative > 0 ? <Count to="/inventory?show=attention" title={t('Below zero')} count={now.inventory.negative} tone="critical" testId="tile-negative" /> : null}
              {now.inventory.low > 0 ? <Count to="/inventory?show=attention" title={t('Running low')} count={now.inventory.low} tone="warning" testId="tile-low" /> : null}
              {now.inventory.incompleteCoverage > 0 ? <Count to="/inventory" title={t('Menu items without stock tracking')} count={now.inventory.incompleteCoverage} tone="warning" testId="tile-coverage" /> : null}
            </Section>
          ) : null}
          <Section title={t('Exceptions')}>
            {now.exceptions.open === 0 ? <Row icon="done" title={t('No open exceptions')} /> : null}
            {now.exceptions.latest.map((item) => (
              <Row key={item.id} to={owner.canAny(mayReview) ? '/setup/problems' : undefined} title={plainSummary(item, unitOf)} detail={dateTime(item.createdAt, zone)} />
            ))}
            {now.exceptions.open > now.exceptions.latest.length && owner.canAny(mayReview) ? <Row to="/setup/problems" title={t('See all %lld', now.exceptions.open)} /> : null}
          </Section>
          {owner.state.place?.demo ? null : (
            <Section title={t('POS')}>
              {now.integration ? (
                <Row
                  to={owner.canAny(maySeePos) ? '/setup/pos' : undefined}
                  title={providerName(now.integration.displayName)}
                  detail={
                    <>
                      <span className="d-badges">
                        <IntegrationBadge status={now.integration.status} />
                      </span>
                      {now.integration.lastAppliedAt ? <span className="d-reason">{t('Last ticket received %@', dateTime(now.integration.lastAppliedAt, zone))}</span> : null}
                    </>
                  }
                />
              ) : (
                <Note icon="unplugged" title={t('No POS connected')} />
              )}
            </Section>
          )}
        </TicketTarget>
      )}
    </Screen>
  );
}
