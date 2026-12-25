// Everything before a restaurant is open: signing in, a new owner's account, an invitation, and
// naming the first restaurant.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { role } from '../format.ts';
import { Launching } from '../ui/Access.tsx';
import { RelayMark } from '../ui/mark.tsx';
import { useMessages } from '../ui/messages.tsx';
import { Banner, EnvironmentBadge, Icon } from '../ui/parts.tsx';
import { Retry, SlowNote } from '../ui/wait.tsx';
import { CodeToKeep } from './day/parts.tsx';
import { pinWellFormed } from './day/words.ts';
import { OpenDemoRow } from './demo.tsx';
import { ConfirmSheet, Field } from './kit.tsx';
import type { OwnerModel, OwnerState, Redeemed } from './model.ts';
import { RestaurantFields, useRestaurantForm } from './restaurant.tsx';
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
    <>
      <button type="submit" className="button button-action" disabled={busy || disabled} aria-busy={busy || undefined} data-testid={testId}>
        {busy ? <span className="spinner" aria-hidden="true" /> : null}
        <span>{title}</span>
      </button>
      <SlowNote on={busy} />
    </>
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
      return <Launching />;
    case 'unreachable':
      return (
        <Frame state={state} title="Can’t reach the server">
          <p className="quiet" data-testid="unreachable">
            Check that this device is connected. Relay keeps trying on its own.
          </p>
          <Retry again={() => model.start(true)} />
        </Frame>
      );
    case 'noRestaurant':
      return <CreateRestaurant model={model} state={state} />;
    default:
      if (path === '/sign-up') return <SignUp model={model} state={state} />;
      if (path === '/invitation') return <Invitation model={model} state={state} />;
      if (path === '/recovery-code') return <RecoveryCode model={model} state={state} />;
      if (path === '/password-code') return <PasswordCode model={model} state={state} />;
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
        <p className="o-forgot">
          <span>Forgot your password?</span>
          <Link to="/recovery-code" className="link" data-testid="go-recovery-code">
            I’m the owner
          </Link>
          <Link to="/password-code" className="link" data-testid="go-password-code">
            I have a password code
          </Link>
        </p>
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

/** The code comes from the owner, in person. It chooses a new password and signs in with it. */
function PasswordCode({ model, state }: Props) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = state.meta?.minimumPasswordLength ?? 10;
  const valid = code.trim().length >= 6 && password.length >= least;
  return (
    <Frame state={state} title="Forgot your password?" back>
      <p className="quiet">Ask the owner of your restaurant for a password code. They create it in Relay, under Team, and give it to you in person.</p>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.resetPassword(code.trim(), password)))} noValidate>
        <Field label="Password code" hint="It works once, for one hour.">
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40} aria-describedby={describedBy} value={code} onChange={(e) => setCode(e.target.value)} data-testid="reset-code" />
          )}
        </Field>
        <Field label="New password" hint={`At least ${least} characters. You’ll be signed out everywhere else.`}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="reset-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Save and sign in" busy={busy} disabled={!valid} testId="reset-submit" />
      </form>
    </Frame>
  );
}

/** An owner has nobody to ask for a code, and uses the one they saved when they made the account. */
function RecoveryCode({ model, state }: Props) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = state.meta?.minimumPasswordLength ?? 10;
  const valid = email.includes('@') && code.trim().length >= 6 && password.length >= least;
  return (
    <Frame state={state} title="Use your recovery code" back>
      <p className="quiet">It’s the code you saved when you created your account, or the last one you made under Setup.</p>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.recover(email.trim(), code.trim(), password)))} noValidate>
        <Field label="Email">
          {(id) => <input id={id} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="recover-email" />}
        </Field>
        <Field label="Recovery code" hint="It works once. You’ll get a new one to save.">
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40} aria-describedby={describedBy} value={code} onChange={(e) => setCode(e.target.value)} data-testid="recover-code" />
          )}
        </Field>
        <Field label="New password" hint={`At least ${least} characters. You’ll be signed out everywhere else.`}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="recover-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title="Save and sign in" busy={busy} disabled={!valid} testId="recover-submit" />
      </form>
    </Frame>
  );
}

/** Shown once, right after the account is made or the last code was used. Only its button goes on. */
export function SaveRecoveryCode({ model, state, code }: Props & { code: string }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, []);
  return (
    <Frame state={state}>
      <h2 ref={title} tabIndex={-1} data-testid="save-recovery-code">
        Save your recovery code
      </h2>
      <p className="quiet">If you forget your password, this code gets you back in. Nobody can look it up for you, so write it down and keep it somewhere safe, away from this device.</p>
      <CodeToKeep code={code} />
      <p className="quiet small">It’s shown only now. You can make a new one under Setup.</p>
      <button type="button" className="button button-action" onClick={() => model.codeSaved()} data-testid="recovery-saved">
        <span>I saved it</span>
      </button>
    </Frame>
  );
}

/** Accepting an invitation sets the person's own password and PIN. The code is handed over by whoever invited them. */
function Invitation({ model, state }: Props) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [forgot, setForgot] = useState(false);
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
    const answer = await model.redeem(code.trim(), password, pin || null, forgot);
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
        <Field label="Password" hint={forgot ? `Choose a new one of at least ${least} characters.` : `Choose one of at least ${least} characters. If you already use Relay, enter the password you have.`}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="invite-password" />}
        </Field>
        <label className="choice">
          <input type="checkbox" checked={forgot} onChange={(e) => setForgot(e.target.checked)} data-testid="invite-forgot" />
          <span>I worked here before and forgot my password</span>
        </label>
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
  const form = useRestaurantForm();
  const [leaving, setLeaving] = useState(false);
  const { busy, refusal, send } = useSend();
  const demo = useSend();
  const messages = useMessages();
  const create = async () => {
    await model.createRestaurant(form.names);
    messages?.show(`${form.names.businessName} is ready to set up`, true);
  };
  return (
    <Frame state={state} title="Your restaurant">
      <form className="o-form" onSubmit={onSubmit(() => form.valid && void send(create))} noValidate>
        <RestaurantFields form={form} />
        <Refused text={refusal?.message} />
        <Submit title="Create restaurant" busy={busy} disabled={!form.valid || demo.busy} testId="create-restaurant" />
      </form>
      <section className="o-more" aria-labelledby="look-first">
        <h2 id="look-first">Want to look around first?</h2>
        <OpenDemoRow exists={false} pending={demo.busy} disabled={busy} open={() => void demo.send(() => model.openDemo())} />
        <Refused text={demo.refusal?.message} />
      </section>
      {/* Nothing typed is kept after signing out, so ask first once there is something to lose. */}
      <button type="button" className="link" onClick={() => (form.started ? setLeaving(true) : void model.signOut())} data-testid="sign-out">
        Sign out
      </button>
      {leaving ? (
        <ConfirmSheet title="Sign out without creating the restaurant?" message="What you typed here isn’t saved." confirm="Sign out" cancel="Keep editing" act={() => model.signOut()} onClose={() => setLeaving(false)} />
      ) : null}
    </Frame>
  );
}
