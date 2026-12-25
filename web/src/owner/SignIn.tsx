import { useState } from 'react';
import { ActionButton, Banner, EnvironmentBadge } from '../ui/parts.tsx';
import type { OwnerModel, OwnerState } from './model.ts';

/** Everything before a restaurant is open: connecting, signing in, and a first restaurant. */
export function SignedOut({ model, state }: { model: OwnerModel; state: OwnerState }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const signIn = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await model.signIn(email.trim(), password);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="access">
      <div className="access-card">
        <h1 className="brand">Relay</h1>
        {state.phase === 'launching' ? <p className="quiet" role="status">Connecting…</p> : null}
        {state.phase === 'unreachable' ? <Banner tone="warning" text="Can’t reach the server. Trying again on its own." /> : null}
        {state.phase === 'noRestaurant' ? <p>This account has no restaurant yet.</p> : null}
        {state.phase === 'signedOut' ? (
          <form
            className="o-form"
            onSubmit={(event) => {
              event.preventDefault();
              void signIn();
            }}
          >
            {state.notice ? <Banner tone="warning" text={state.notice} /> : null}
            {refusal ? <Banner tone="critical" text={refusal} testId="signin-refusal" /> : null}
            <label className="o-field">
              Email
              <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="signin-email" />
            </label>
            <label className="o-field">
              Password
              <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="signin-password" />
            </label>
            <button type="submit" className="button button-action" disabled={busy || !email || !password} data-testid="signin-submit">
              <span>Sign in</span>
            </button>
          </form>
        ) : (
          <ActionButton title="Try again" kind="plain" onClick={() => void model.start()} />
        )}
      </div>
      {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
    </main>
  );
}
