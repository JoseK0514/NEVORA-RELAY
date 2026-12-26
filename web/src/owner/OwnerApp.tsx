// The owner and manager side of RELAY in the browser: sign in, then Today, Kitchen, Inventory
// and Setup, as in the iPad app.
import { useEffect, useRef, useState } from 'react';
// First, so what a group of screens adds in its own file comes after it.
import { t } from '../i18n.ts';
import './owner.css';
import './wait.css';
import type { LiveStore } from '../live.ts';
import { ActionButton, Banner, EnvironmentBadge, Icon, type IconName, useStore } from '../ui/parts.tsx';
import { MessagesHere, useMessages } from '../ui/messages.tsx';
import { useInterrupted, WaitingRoom } from '../ui/wait.tsx';
import { ACCOUNT, accountHome, accountRoutes } from './day/account.tsx';
import { dayRoutes } from './day/routes.tsx';
import { browserZone, time, zoneNote } from './day/words.ts';
import { DemoLabel } from './demo.tsx';
import { Empty, NoticePlace, OwnerContext, Screen } from './kit.tsx';
import { OwnerModel, placesOf } from './model.ts';
import { lastStep, Link, match, navigate, usePath, useTab } from './router.tsx';
import { toSetup } from './setup.ts';
import { SaveRecoveryCode, SignedOut } from './SignIn.tsx';
import { stockRoutes } from './stock/routes.tsx';

const routes = [...dayRoutes, ...stockRoutes];

/** The four tabs of the iPad app, each shown to those who can open something in it. */
const tabsFor = (): { path: string; label: string; icon: IconName; needs: string[] | null }[] => [
  { path: '/today', label: t('Today'), icon: 'sun', needs: ['orders.view', 'kitchen.view'] },
  { path: '/kitchen', label: t('Kitchen'), icon: 'flame', needs: ['kitchen.view', 'expedite.view', 'kitchen.work'] },
  { path: '/inventory', label: t('Inventory'), icon: 'package', needs: ['inventory.view'] },
  { path: '/setup', label: t('Setup'), icon: 'gear', needs: null },
];

/** The demo arrives set up and has no POS, so these have nothing to say there. */
const NOT_IN_DEMO = new Set(['/setup/checklist', '/setup/test-ticket', '/setup/pos', '/setup/simulated-pos']);

/** Addresses that only mean something before signing in. */
const BEFORE = new Set(['/', '/sign-up', '/invitation', '/password-code', '/recovery-code', '/forgot-password', '/email-code', '/new-password', ACCOUNT]);

const screenAt = (path: string, among: typeof routes) => {
  for (const route of among) {
    const params = match(route.path, path);
    if (params) return route.render(params);
  }
  return null;
};

/** Around everything, signed in or not: what confirms an action outlives the screen it was done on. */
export default function OwnerApp() {
  return (
    <MessagesHere>
      <OwnerScreens />
    </MessagesHere>
  );
}

function OwnerScreens() {
  const [model] = useState(() => new OwnerModel());
  const state = useStore(model, model.getState);
  return (
    <>
      <Rooms model={model} />
      {state.openingDemo ? (
        <WaitingRoom
          title={state.openingDemo === 'over' ? t('Starting the demo over') : t('Getting the demo restaurant ready')}
          text={t('A menu, stock on the shelves and two sample orders. This takes a few seconds.')}
          slow={t('This takes longer than usual. It is still being made, so there is nothing to press again.')}
        />
      ) : null}
    </>
  );
}

/** What is open: signing in, or a restaurant with its tabs. */
function Rooms({ model }: { model: OwnerModel }) {
  const state = useStore(model, model.getState);
  const [notices, setNotices] = useState<HTMLElement | null>(null);
  const path = usePath();
  const current = useTab();
  const messages = useMessages();
  const signedOut = state.phase === 'signedOut';
  // What was said to one person is not left on screen for the next.
  useEffect(() => {
    if (signedOut) messages?.clear();
  }, [signedOut, messages]);
  useEffect(() => {
    void model.start();
    // Coming back to the tab: read again instead of trusting what was left on screen.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void model.resume();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [model]);
  const ready = state.phase === 'ready' && state.place !== null;
  const tabs = tabsFor().filter((tab) => tab.needs === null || model.canAny(tab.needs));
  const home = tabs[0]?.path ?? '/setup';
  useEffect(() => {
    if (ready && BEFORE.has(path)) navigate(path === ACCOUNT ? '/setup' : home, { replace: true });
  }, [ready, path, home]);
  // What was open belongs to a restaurant that is no longer there: start at the beginning of the next.
  const { moves } = state;
  const moved = useRef(moves);
  useEffect(() => {
    if (moved.current === moves) return;
    moved.current = moves;
    navigate('/', { replace: true });
  }, [moves]);
  // Someone without a restaurant still has an account to look after.
  const alone = state.phase === 'noRestaurant' ? screenAt(path, [accountHome, ...accountRoutes]) : null;
  const inside = ready || alone !== null;
  // A new screen is announced and read from its title, as a new page would be.
  const main = useRef<HTMLElement>(null);
  const shown = useRef<string | null>(null);
  const saving = state.recoveryCode !== null;
  useEffect(() => {
    // The code to save covers what is behind it; that is a new screen once it goes.
    if (saving) {
      shown.current = '';
      return;
    }
    if (inside && shown.current !== null && shown.current !== path) main.current?.querySelector('h1')?.focus({ preventScroll: true });
    shown.current = inside ? path : null;
  }, [inside, path, saving]);

  if (state.recoveryCode) return <SaveRecoveryCode model={model} state={state} code={state.recoveryCode} />;
  if (alone) {
    return (
      <OwnerContext.Provider value={model}>
        <main className="o-main o-alone" ref={main} key={path} data-step={lastStep()}>
          <NoticePlace.Provider value={notices}>{alone}</NoticePlace.Provider>
          <div className="o-notices" ref={setNotices} />
          {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
        </main>
      </OwnerContext.Provider>
    );
  }
  if (state.phase !== 'ready' || !state.place) return <SignedOut model={model} state={state} />;
  if (BEFORE.has(path)) return null;

  let screen = screenAt(path, routes);
  const { demo } = state.place;
  const several = state.session !== null && placesOf(state.session).length > 1;
  // Every time on every screen is the restaurant's own: said once, to someone whose clock shows another.
  const otherClock = zoneNote(state.place.location.timezone, browserZone());
  if (demo && NOT_IN_DEMO.has(path)) {
    screen = (
      <Screen title={t('Not in the demo')} back={toSetup}>
        <div className="o-card">
          <Empty title={t('The demo restaurant is already set up')} icon="mask" testId="not-in-demo">
            {t('It has no POS to connect. Send a sample order to see a ticket arrive.')}
          </Empty>
        </div>
      </Screen>
    );
  }
  return (
    <OwnerContext.Provider value={model}>
      <div className="o-shell">
        <nav className="o-nav" aria-label={t('Main')}>
          <p className="o-place">
            <strong>{state.place.businessName}</strong>
            <span>{state.place.location.name}</span>
            {otherClock ? <span className="o-clock" data-testid="zone-note">{otherClock}</span> : null}
          </p>
          {demo ? <DemoLabel place="nav" /> : null}
          <ul>
            {tabs.map((tab) => (
              <li key={tab.path}>
                <Link to={tab.path} aria-current={current === tab.path ? 'page' : undefined} data-testid={`tab-${tab.path.slice(1)}`}>
                  <Icon name={tab.icon} size={22} />
                  <span>{tab.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="o-notices" ref={setNotices}>
            {state.live ? <Reconnecting live={state.live} timeZone={state.place.location.timezone} path={path} /> : null}
          </div>
          {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
        </nav>
        {/* A new place starts every screen afresh: nothing of one restaurant shows under another. */}
        <main className="o-main" ref={main} key={`${state.place.location.id} ${path}`} data-step={lastStep()}>
          {demo ? <DemoLabel place="top" /> : null}
          {/* On a phone the tabs have no room for it, and with two locations each screen says whose it is. */}
          {!demo && several ? (
            <p className="o-here" data-testid="place-note">
              <Icon name="place" size={16} /> {state.place.location.name === state.place.businessName ? state.place.businessName : `${state.place.businessName} · ${state.place.location.name}`}
            </p>
          ) : null}
          {otherClock ? (
            <p className="o-here">
              <Icon name="clock" size={16} /> {otherClock}
            </p>
          ) : null}
          <NoticePlace.Provider value={notices}>
            {screen ?? (
              <Screen title={t('Not found')}>
                <Empty title={t('There is nothing at this address')} icon="question">
                  <ActionButton title={t('Go to %@', tabs[0]?.label ?? t('Setup'))} onClick={() => navigate(home)} />
                </Empty>
              </Screen>
            )}
          </NoticePlace.Provider>
        </main>
      </div>
    </OwnerContext.Provider>
  );
}

/** Says, while the connection is down, how old what is on screen may be. A blink is not mentioned. */
function Reconnecting({ live, timeZone, path }: { live: LiveStore; timeZone: string; path: string }) {
  const { lastSyncedAt } = useStore(live, live.getState);
  if (!useInterrupted(live)) return null;
  const at = lastSyncedAt ? time(new Date(lastSyncedAt).toISOString(), timeZone) : null;
  let text: string;
  if (path === '/kitchen') text = at ? t('Reconnecting. These tickets were last updated at %@.', at) : t('Reconnecting. These tickets may be out of date.');
  else if (path === '/today' || path === '/overview') text = at ? t('Reconnecting. These numbers were last updated at %@.', at) : t('Reconnecting. These numbers may be out of date.');
  else text = at ? t('Reconnecting. This screen was last updated at %@.', at) : t('Reconnecting. This screen may be out of date.');
  return (
    <div className="connection">
      <Banner tone="warning" text={text} testId="connection-banner" />
    </div>
  );
}
