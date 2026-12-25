// Everything before a restaurant is open: signing in, a new owner's account, an invitation, and
// naming the first restaurant.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { role } from '../format.ts';
import { RelayMark } from '../ui/Access.tsx';
import { ActionButton, Banner, EnvironmentBadge, Icon } from '../ui/parts.tsx';
import { ConfirmSheet, ZoneField } from './day/parts.tsx';
import { pinWellFormed } from './day/words.ts';
import { Field } from './kit.tsx';
import type { OwnerModel, OwnerState, Redeemed } from './model.ts';
import { Link, usePath } from './router.tsx';

interface Props {
  model: OwnerModel;
  state: OwnerState;
}

function Frame({ state, title, back = false, children }: { state: OwnerState; title?: string; back?: boolean; children: ReactNode }) {
  useEffect(() => {
    document.title = title ? `${title} · Relay` : 'Relay';
  }, [title]);
  return (
    <main className="access">
      <div className="access-card o-access">
        {back ? (
          <Link to="/" back className="o-back" data-testid="back">
            <Icon name="chevron" size={18} />
            <span>Sign in</span>
          </Link>
        ) : null}
        <h1 className="brand">
          <RelayMark />
          Relay
        </h1>
        {title ? <h2>{title}</h2> : null}
        {children}
      </div>
      {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
    </main>
  );
}

/** One thing being sent at a time, and what the server said when it refused. */
function useSend() {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; code: string | null } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const send = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await work();
    } catch (error) {
      if (alive.current) setRefusal({ message: error instanceof Error ? error.message : String(error), code: error instanceof ApiError ? (error.code ?? null) : null });
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return { busy, refusal, send };
}

function Submit({ title, busy, disabled, testId }: { title: string; busy: boolean; disabled: boolean; testId: string }) {
  return (
    <button type="submit" className="button button-action" disabled={busy || disabled} aria-busy={busy || undefined} data-testid={testId}>
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      <span>{title}</span>
    </button>
  );
}

const Refused = ({ text }: { text?: string }) => <div role="alert">{text ? <Banner tone="critical" text={text} testId="signin-refusal" /> : null}</div>;

const onSubmit = (work: () => void) => (event: FormEvent) => {
  event.preventDefault();
  work();
};

export function SignedOut({ model, state }: Props) {
  const path = usePath();
  switch (state.phase) {
    case 'launching':
      return (
        <Frame state={state}>
          <p className="quiet" role="status">
            <span className="spinner" aria-hidden="true" /> Connecting…
          </p>
        </Frame>
      );
    case 'unreachable':
      return (
        <Frame state={state} title="Can’t reach the server">
          <p className="quiet" data-testid="unreachable">
            Check that this device is connected. Relay keeps trying on its own.
          </p>
          <ActionButton title="Try again" kind="plain" onClick={() => void model.start()} />
        </Frame>
      );
    case 'noRestaurant':
      return <CreateRestaurant model={model} state={state} />;
    default:
      if (path === '/sign-up') return <SignUp model={model} state={state} />;
      if (path === '/invitation') return <Invitation model={model} state={state} />;
      return <SignIn model={model} state={state} />;
  }
}

function SignIn({ model, state }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  return (
    <Frame state={state} title="Sign in">
      {state.notice ? <Banner tone="warning" text={state.notice} testId="access-notice" /> : null}
      <form className="o-form" onSubmit={onSubmit(() => void send(() => model.signIn(email.trim(), password)))} noValidate>
        <Field label="Email">
          {(id) => <input id={id} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="signin-email" />}
        </Field>
        <Field label="Password" hint="For owners and managers. Kitchen staff unlock a paired device with a PIN.">
          {(id, describedBy) => <input id={id} type="password" autoComplete="current-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="signin-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Sign in" busy={busy} disabled={!email || !password} testId="signin-submit" />
      </form>
      <section className="o-more" aria-labelledby="new-here">
        <h2 id="new-here">New here?</h2>
        <Link to="/sign-up" className="o-row o-row-link" data-testid="go-signup">
          <Way icon="storefront" text="Set up a restaurant" />
        </Link>
        <Link to="/invitation" className="o-row o-row-link" data-testid="go-invitation">
          <Way icon="envelope" text="I have an invitation code" />
        </Link>
        <a href="/" className="o-row o-row-link" data-testid="go-pair">
          <Way icon="tablet" text="Pair this device with a kitchen" />
        </a>
      </section>
    </Frame>
  );
}

function Way({ icon, text }: { icon: 'storefront' | 'envelope' | 'tablet'; text: string }) {
  return (
    <>
      <span className="o-icon">
        <Icon name={icon} />
      </span>
      <span className="o-words o-row-title">{text}</span>
      <Icon name="chevron" size={16} />
    </>
  );
}

function SignUp({ model, state }: Props) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = state.meta?.minimumPasswordLength ?? 10;
  const valid = name.trim() !== '' && email.includes('@') && password.length >= least;
  return (
    <Frame state={state} title="Set up a restaurant" back>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.signUp(name.trim(), email.trim(), password)))} noValidate>
        <Field label="Your name">{(id) => <input id={id} autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="signup-name" />}</Field>
        <Field label="Email">
          {(id) => <input id={id} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="signup-email" />}
        </Field>
        <Field label="Password" hint={`Use at least ${least} characters. Next you’ll name the restaurant and its first location.`}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="signup-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Create account" busy={busy} disabled={!valid} testId="signup-submit" />
      </form>
    </Frame>
  );
}

/** Accepting an invitation sets the person's own password and PIN. The code is handed over by whoever invited them. */
function Invitation({ model, state }: Props) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [accepted, setAccepted] = useState<Redeemed | null>(null);
  const pinField = useRef<HTMLInputElement>(null);
  const { busy, refusal, send } = useSend();
  const least = state.meta?.minimumPasswordLength ?? 10;
  const pinOk = pin === '' || pinWellFormed(pin);
  const valid = code.trim() !== '' && password.length >= least && pinOk;
  useEffect(() => {
    // The role is only known to the server; when it says this role needs a PIN, go straight to it.
    if (refusal?.code === 'PIN_REQUIRED') pinField.current?.focus();
  }, [refusal]);
  if (accepted) {
    return (
      <Frame state={state} title="Invitation" back>
        <p className="o-good" role="status" data-testid="invitation-accepted">
          <Icon name="done" /> Invitation accepted
        </p>
        <p>
          {accepted.displayName}, you’re set up as {role(accepted.role)}. Your work happens on a kitchen device: open Relay there, choose your name and enter your PIN.
        </p>
      </Frame>
    );
  }
  const redeem = async () => {
    const answer = await model.redeem(code.trim(), password, pin || null);
    if (!answer.token) setAccepted(answer);
  };
  return (
    <Frame state={state} title="Invitation" back>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(redeem))} noValidate>
        <Field label="Invitation code" hint="Ask the person who invited you for the code. It works once and expires.">
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} aria-describedby={describedBy} value={code} onChange={(e) => setCode(e.target.value)} data-testid="invite-code" />
          )}
        </Field>
        <Field label="Choose a password" hint={`At least ${least} characters.`}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="invite-password" />}
        </Field>
        <Field label="Choose a PIN (4 to 8 digits)" hint="The PIN unlocks shared kitchen devices as you: kitchen and pass staff must choose one." error={pinOk || pin.length < 4 ? null : 'A PIN is 4 to 8 digits.'}>
          {(id, describedBy) => <input ref={pinField} id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} value={pin} onChange={(e) => setPin(e.target.value)} data-testid="invite-pin" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Accept invitation" busy={busy} disabled={!valid} testId="invite-submit" />
      </form>
    </Frame>
  );
}

/** A new owner names the business and its first location. */
function CreateRestaurant({ model, state }: Props) {
  const [businessName, setBusinessName] = useState('');
  const [locationName, setLocationName] = useState('');
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [cutoff, setCutoff] = useState('04:00');
  const [leaving, setLeaving] = useState(false);
  const { busy, refusal, send } = useSend();
  const valid = businessName.trim() !== '' && locationName.trim() !== '' && /^\d{2}:\d{2}/.test(cutoff);
  const create = () => model.createRestaurant({ businessName: businessName.trim(), locationName: locationName.trim(), timezone, serviceDayCutoff: cutoff.slice(0, 5) });
  return (
    <Frame state={state} title="Your restaurant">
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(create))} noValidate>
        <Field label="Business name">{(id) => <input id={id} autoComplete="organization" maxLength={80} value={businessName} onChange={(e) => setBusinessName(e.target.value)} data-testid="business-name" />}</Field>
        <Field label="First location">
          {(id) => <input id={id} autoComplete="off" maxLength={80} placeholder="e.g. Main kitchen" value={locationName} onChange={(e) => setLocationName(e.target.value)} data-testid="location-name" />}
        </Field>
        <ZoneField value={timezone} onChange={setTimezone} />
        <Field label="Service day starts at" hint="Orders placed after midnight but before this time count toward the previous day. You can change both later.">
          {(id, describedBy) => <input id={id} type="time" aria-describedby={describedBy} value={cutoff} onChange={(e) => setCutoff(e.target.value)} data-testid="cutoff" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Create restaurant" busy={busy} disabled={!valid} testId="create-restaurant" />
      </form>
      {/* Nothing typed is kept after signing out, so ask first once there is something to lose. */}
      <button type="button" className="link" onClick={() => (businessName || locationName ? setLeaving(true) : void model.signOut())} data-testid="sign-out">
        Sign out
      </button>
      {leaving ? (
        <ConfirmSheet title="Sign out without creating the restaurant?" message="What you typed here isn’t saved." confirm="Sign out" cancel="Keep editing" act={() => void model.signOut()} onClose={() => setLeaving(false)} />
      ) : null}
    </Frame>
  );
}
