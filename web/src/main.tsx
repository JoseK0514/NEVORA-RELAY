import { lazy, StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { currentLanguage, pickLanguage, setLanguage, t } from './i18n.ts';
import { AppModel } from './model.ts';
import { Launching, Pair, PinSheet, Unlock, Unreachable } from './ui/Access.tsx';
import { Board } from './ui/Board.tsx';
import { listenForTouch } from './ui/chime.ts';
import { ActionButton, useStore } from './ui/parts.tsx';
import { PinAsked } from './ui/wait.tsx';
import './styles.css';
import './ui/wait.css';

// Addresses under /owner are the owner's screens; everything else is the paired kitchen screen.
const owner = location.pathname === '/owner' || location.pathname.startsWith('/owner/');

// The kitchen follows the browser's language: Spanish when it is set to Spanish, English otherwise.
// The owner's screens are in English only, and so is the kitchen board inside them.
setLanguage(owner ? 'en' : pickLanguage(navigator.languages?.length ? navigator.languages : [navigator.language]));
document.documentElement.lang = currentLanguage();
const OwnerApp = lazy(() => import('./owner/OwnerApp.tsx'));

const model = new AppModel();
if (!owner) listenForTouch();

function App() {
  const state = useStore(model, model.getState);
  useEffect(() => {
    void model.start();
    // Coming back to the tab: check the board again instead of trusting what was left on screen.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void model.getState().live?.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  switch (state.phase) {
    case 'launching':
      return <Launching />;
    case 'unreachable':
      return <Unreachable state={state} model={model} />;
    case 'unpaired':
      return <Pair state={state} model={model} />;
    case 'locked':
      return <Unlock state={state} model={model} />;
    case 'ready': {
      const { workspace, live, session } = state;
      if (workspace && live && workspace.mode !== 'none') {
        return (
          <>
            <PinAsked.Provider value={state.pinAsked}>
              <Board key={workspace.location.id} model={model} live={live} workspace={workspace} mode={workspace.mode} environment={session?.environment.label ?? state.meta?.environment.label ?? null} lock={() => model.lock()} />
            </PinAsked.Provider>
            {state.pinAsked ? <PinSheet state={state} model={model} /> : null}
          </>
        );
      }
      return (
        <main className="access">
          <div className="access-card">
            <h1 className="brand">Relay</h1>
            <p data-testid="not-kitchen">{t('This screen is for the kitchen and the pass. Use the Relay app for the rest.')}</p>
            <ActionButton title={t('Lock')} icon="lock" kind="plain" onClick={() => void model.lock()} />
          </div>
        </main>
      );
    }
  }
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      {owner ? (
        <Suspense fallback={<Launching />}>
          <OwnerApp />
        </Suspense>
      ) : (
        <App />
      )}
    </StrictMode>,
  );
}
