// The owner and manager side of RELAY in the browser: sign in, then Today, Kitchen, Inventory
// and Setup, as in the iPad app.
import { useEffect, useState } from 'react';
import { ActionButton, EnvironmentBadge, Icon, type IconName, useStore } from '../ui/parts.tsx';
import { dayRoutes } from './day/routes.tsx';
import { Empty, OwnerContext, Screen } from './kit.tsx';
import { OwnerModel } from './model.ts';
import { Link, match, navigate, usePath } from './router.tsx';
import { SignedOut } from './SignIn.tsx';
import { stockRoutes } from './stock/routes.tsx';
import './owner.css';

const routes = [...dayRoutes, ...stockRoutes];

/** The four tabs of the iPad app. A screen belongs to the tab its address starts with. */
const TABS: { path: string; label: string; icon: IconName }[] = [
  { path: '/today', label: 'Today', icon: 'clock' },
  { path: '/kitchen', label: 'Kitchen', icon: 'flame' },
  { path: '/inventory', label: 'Inventory', icon: 'note' },
  { path: '/setup', label: 'Setup', icon: 'pencil' },
];

export default function OwnerApp() {
  const [model] = useState(() => new OwnerModel());
  const state = useStore(model, model.getState);
  const path = usePath();
  useEffect(() => {
    void model.start();
    // Coming back to the tab: read again instead of trusting what was left on screen.
    const onVisible = () => {
      if (document.visibilityState === 'visible') model.bump();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [model]);
  useEffect(() => {
    if (state.phase === 'ready' && path === '/') navigate('/today', true);
  }, [state.phase, path]);

  if (state.phase !== 'ready' || !state.place) return <SignedOut model={model} state={state} />;

  let screen = null;
  for (const route of routes) {
    const params = match(route.path, path);
    if (!params) continue;
    screen = route.render(params);
    break;
  }
  return (
    <OwnerContext.Provider value={model}>
      <div className="o-shell">
        <nav className="o-nav" aria-label="Main">
          <p className="o-place">
            <strong>{state.place.businessName}</strong>
            <span>{state.place.location.name}</span>
          </p>
          <ul>
            {TABS.map((tab) => {
              const here = path === tab.path || path.startsWith(`${tab.path}/`);
              return (
                <li key={tab.path}>
                  <Link to={tab.path} aria-current={here ? 'page' : undefined} data-testid={`tab-${tab.path.slice(1)}`}>
                    <Icon name={tab.icon} size={22} />
                    <span>{tab.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
        </nav>
        {/* A new place starts every screen afresh: nothing of one restaurant shows under another. */}
        <main className="o-main" key={`${state.place.location.id} ${path}`}>
          {screen ?? (
            <Screen title="Not found">
              <Empty title="There is nothing at this address">
                <ActionButton title="Go to Today" onClick={() => navigate('/today')} />
              </Empty>
            </Screen>
          )}
        </main>
      </div>
    </OwnerContext.Provider>
  );
}
