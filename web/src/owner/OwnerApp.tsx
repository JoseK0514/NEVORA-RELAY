// The owner and manager side of RELAY in the browser: sign in, then Today, Kitchen, Inventory
// and Setup, as in the iPad app.
import { useEffect, useRef, useState } from 'react';
// First, so what a group of screens adds in its own file comes after it.
import './owner.css';
import type { Connection, LiveStore } from '../live.ts';
import { ActionButton, Banner, EnvironmentBadge, Icon, type IconName, useStore } from '../ui/parts.tsx';
import { MessagesHere, useMessages } from '../ui/messages.tsx';
import { dayRoutes } from './day/routes.tsx';
import { time } from './day/words.ts';
import { DemoLabel } from './demo.tsx';
import { Empty, OwnerContext, Screen } from './kit.tsx';
import { tabOf } from './match.ts';
import { OwnerModel } from './model.ts';
import { Link, match, navigate, usePath } from './router.tsx';
import { toSetup } from './setup.ts';
import { SignedOut } from './SignIn.tsx';
import { stockRoutes } from './stock/routes.tsx';

const routes = [...dayRoutes, ...stockRoutes];

/** The four tabs of the iPad app, each shown to those who can open something in it. */
const TABS: { path: string; label: string; icon: IconName; needs: string[] | null }[] = [
  { path: '/today', label: 'Today', icon: 'sun', needs: ['orders.view', 'kitchen.view'] },
  { path: '/kitchen', label: 'Kitchen', icon: 'flame', needs: ['kitchen.view', 'expedite.view', 'kitchen.work'] },
  { path: '/inventory', label: 'Inventory', icon: 'package', needs: ['inventory.view'] },
  { path: '/setup', label: 'Setup', icon: 'gear', needs: null },
];

/** The demo arrives set up and has no POS, so these have nothing to say there. */
const NOT_IN_DEMO = new Set(['/setup/checklist', '/setup/test-ticket', '/setup/pos', '/setup/simulated-pos']);

/** Addresses that only mean something before signing in. */
const BEFORE = new Set(['/', '/sign-up', '/invitation']);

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
  const path = usePath();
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
  const tabs = TABS.filter((tab) => tab.needs === null || model.canAny(tab.needs));
  const home = tabs[0]?.path ?? '/setup';
  useEffect(() => {
    if (ready && BEFORE.has(path)) navigate(home, true);
  }, [ready, path, home]);
  // A new screen is announced and read from its title, as a new page would be.
  const main = useRef<HTMLElement>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (ready && shown.current !== null && shown.current !== path) main.current?.querySelector('h1')?.focus({ preventScroll: true });
    shown.current = ready ? path : null;
  }, [ready, path]);

  if (state.phase !== 'ready' || !state.place) return <SignedOut model={model} state={state} />;
  if (BEFORE.has(path)) return null;

  let screen = null;
  for (const route of routes) {
    const params = match(route.path, path);
    if (!params) continue;
    screen = route.render(params);
    break;
  }
  const current = tabOf(path);
  const { demo } = state.place;
  if (demo && NOT_IN_DEMO.has(path)) {
    screen = (
      <Screen title="Not in the demo" back={toSetup}>
        <div className="o-card">
          <Empty title="The demo restaurant is already set up" icon="mask" testId="not-in-demo">
            It has no POS to connect. Send a sample order to see a ticket arrive.
          </Empty>
        </div>
      </Screen>
    );
  }
  return (
    <OwnerContext.Provider value={model}>
      <div className="o-shell">
        <nav className="o-nav" aria-label="Main">
          <p className="o-place">
            <strong>{state.place.businessName}</strong>
            <span>{state.place.location.name}</span>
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
          {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
        </nav>
        {/* A new place starts every screen afresh: nothing of one restaurant shows under another. */}
        <main className="o-main" ref={main} key={`${state.place.location.id} ${path}`}>
          {demo ? <DemoLabel place="top" /> : null}
          {/* The kitchen board says this in its own bar. */}
          {state.live && path !== '/kitchen' ? <Reconnecting live={state.live} timeZone={state.place.location.timezone} numbers={path === '/today' || path === '/overview'} /> : null}
          {screen ?? (
            <Screen title="Not found">
              <Empty title="There is nothing at this address" icon="question">
                <ActionButton title={`Go to ${tabs[0]?.label ?? 'Setup'}`} onClick={() => navigate(home)} />
              </Empty>
            </Screen>
          )}
        </main>
      </div>
    </OwnerContext.Provider>
  );
}

/** Says, while the connection is down, how old what is on screen may be. A blink is not mentioned. */
function Reconnecting({ live, timeZone, numbers }: { live: LiveStore; timeZone: string; numbers: boolean }) {
  const { connection, lastSyncedAt } = useStore(live, live.getState);
  const [shown, setShown] = useState<Connection>('live');
  useEffect(() => {
    if (connection === 'live') {
      setShown('live');
      return;
    }
    const timer = setTimeout(() => setShown(connection), 1500);
    return () => clearTimeout(timer);
  }, [connection]);
  if (shown === 'live') return null;
  const what = numbers ? 'These numbers' : 'This screen';
  const age = lastSyncedAt ? `${numbers ? 'were' : 'was'} last updated at ${time(new Date(lastSyncedAt).toISOString(), timeZone)}.` : 'may be out of date.';
  return (
    <div className="o-notice">
      <Banner tone="warning" text={`Reconnecting. ${what} ${age}`} testId="connection-banner" />
    </div>
  );
}
