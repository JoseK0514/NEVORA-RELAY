// What is happening right now: the live kitchen board, and the overview station by station.
import { type ReactNode, useEffect } from 'react';
import { t } from '../../i18n.ts';
import type { LiveStore } from '../../live.ts';
import type { Workspace } from '../../model.ts';
import { Board } from '../../ui/Board.tsx';
import { Elapsed, ServerClock, TicketTarget, type Tone, useStore } from '../../ui/parts.tsx';
import { SampleOrderButton } from '../demo.tsx';
import { Empty, Feedback, LinkButton, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { useOpenedFrom } from '../router.tsx';
import { toMore } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import { mayReadNow, mayUseKitchen } from './attention.ts';
import type { Overview } from './shapes.ts';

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
        <div className="o-actions">
          {owner.canAny(mayReadNow) ? <LinkButton to="/overview" title={t('Right now')} icon="grid" small testId="kitchen-now" /> : null}
          <SampleOrderButton runner={runner} />
        </div>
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

const NOW_SHAPE: Part[] = [{ title: true, rows: 5, end: true }, { title: true, rows: 3, detail: 1 }];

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

/** The kitchen in numbers: how many tickets are at each point, and what waits at each station. */
function RightNow() {
  const owner = useOwner();
  const load = useLoad<Overview>('/overview');
  const kitchen = owner.canAny(mayUseKitchen) ? '/kitchen' : undefined;
  // Someone without the Kitchen tab opens this from More.
  const back = useOpenedFrom((path) => path === '/kitchen' || path === '/setup/more', kitchen ? { to: kitchen, label: t('Kitchen') } : toMore);
  return (
    <Screen title={t('Right now')} back={back} load={load} waiting={NOW_SHAPE} testId="overview">
      {({ kitchen: tickets, stations }) => (
        <TicketTarget value={owner.state.place?.location.targetTicketMinutes ?? 10}>
          <Section title={t('Tickets right now')}>
            {/* There with a zero too: coming and going, it would move the rows under a finger. */}
            <Count to={kitchen} title={t('Waiting for a decision')} count={tickets.needsDecision} tone={tickets.needsDecision > 0 ? 'warning' : 'neutral'} testId="tile-decisions" />
            <Count to={kitchen} title={t('Ready to hand off')} count={tickets.ready} tone={tickets.ready > 0 ? 'good' : 'neutral'} testId="tile-ready" />
            <Count to={kitchen} title={t('In the kitchen')} count={tickets.cooking} testId="tile-cooking" />
            <Count to={kitchen} title={t('Held')} count={tickets.held} testId="tile-held" />
            {tickets.oldestOpenAt ? <Row title={t('Oldest open ticket')} trailing={<Elapsed since={tickets.oldestOpenAt} />} /> : null}
          </Section>
          {stations.length > 0 ? (
            <Section title={t('Portions at each station')} testId="overview-stations">
              {stations.map((station) => (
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
        </TicketTarget>
      )}
    </Screen>
  );
}
