// Everything before a restaurant is open: signing in, a new owner's account, an invitation, and
// naming the first restaurant.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { ApiError } from '../api.ts';
import { role } from '../format.ts';
import { Launching } from '../ui/Access.tsx';
import { LegalLinks } from '../ui/Legal.tsx';
import { RelayMark } from '../ui/mark.tsx';
import { useMessages } from '../ui/messages.tsx';
import { Banner, EnvironmentBadge, Icon, type IconName } from '../ui/parts.tsx';
import { tx } from '../ui/words.tsx';
import { Retry, SlowNote } from '../ui/wait.tsx';
import { CodeField, CodeStep, complete, Resend } from './code.tsx';
import { Choices, CodeToKeep } from './day/parts.tsx';
import { pinWellFormed } from './day/words.ts';
import { OpenDemoRow } from './demo.tsx';
import { ConfirmSheet, Field } from './kit.tsx';
import type { OwnerModel, OwnerState, Redeemed } from './model.ts';
import { RestaurantFields, useRestaurantForm } from './restaurant.tsx';
import { Link, navigate, usePath } from './router.tsx';
import { type AskedOutside, recallAsked, rememberAsked } from './session.ts';

interface Props {
  model: OwnerModel;
  state: OwnerState;
}

const toSignIn = {
  to: '/',
  get label() {
    return t('Sign in');
  },
};
const toWaysIn = {
  to: '/forgot-password',
  get label() {
    return t('Ways back in');
  },
};

/** Who asked for which code, and what an invitation still needs: kept while one goes from page to page here. */
interface Typed {
  email: string;
  remember: boolean;
  asked: AskedOutside | null;
  invitation: { code: string; password: string; pin: string; known: Known };
}
type Known = 'new' | 'known' | 'forgot';
const NOTHING: Typed = { email: '', remember: false, asked: null, invitation: { code: '', password: '', pin: '', known: 'new' } };

interface Page extends Props {
  typed: Typed;
  put: (patch: Partial<Typed>) => void;
}

function Frame({ state, title, back, children }: { state: OwnerState; title?: string; back?: { to: string; label: string }; children: ReactNode }) {
  useEffect(() => {
    document.title = title ? `${title} · Relay` : 'Relay';
  }, [title]);
  return (
    <main className="access">
      <div className="access-card o-access">
        {back ? (
          <Link to={back.to} back className="o-back" data-testid="back">
            <Icon name="chevron" size={18} />
            <span>{back.label}</span>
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
  return { busy, refusal, send, forget: () => setRefusal(null) };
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

const mailWorks = (state: OwnerState): boolean => state.meta?.email?.available === true;
const leastOf = (state: OwnerState): number => state.meta?.minimumPasswordLength ?? 10;

export function SignedOut({ model, state }: Props) {
  const path = usePath();
  const [typed, setTyped] = useState<Typed>(() => {
    const asked = recallAsked();
    return { ...NOTHING, asked, email: asked?.email ?? '', remember: asked?.remember ?? false };
  });
  // Somebody is in: what they typed to get there is not left for whoever comes next.
  const inside = state.phase === 'noRestaurant';
  useEffect(() => {
    if (inside) setTyped(NOTHING);
  }, [inside]);
  const page: Page = { model, state, typed, put: (patch) => setTyped((now) => ({ ...now, ...patch })) };
  switch (state.phase) {
    case 'launching':
      return <Launching />;
    case 'unreachable':
      return (
        <Frame state={state} title={t('Can’t reach the server')}>
          <p className="quiet" data-testid="unreachable">
            {t('Check that this device is connected. Relay keeps trying on its own.')}
          </p>
          <Retry again={() => model.start(true)} />
        </Frame>
      );
    case 'noRestaurant':
      return <CreateRestaurant model={model} state={state} />;
    default:
      if (path === '/sign-up') return <SignUp model={model} state={state} />;
      if (path === '/invitation') return <Invitation {...page} />;
      if (path === '/forgot-password') return <WaysIn {...page} />;
      if (path === '/recovery-code') return <RecoveryCode {...page} />;
      if (path === '/password-code') return <PasswordCode model={model} state={state} />;
      // Without mail these two have nothing to offer.
      if (path === '/email-code' && mailWorks(state)) return <EmailCode {...page} />;
      if (path === '/new-password' && mailWorks(state)) return <NewPassword {...page} />;
      return <SignIn {...page} />;
  }
}

const looksLikeEmail = (text: string): boolean => /^\S+@\S+$/.test(text.trim());

function EmailField({ value, onChange, testId, focus = false }: { value: string; onChange: (email: string) => void; testId: string; focus?: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus({ preventScroll: true });
  }, [focus]);
  return (
    <Field label={t('Email')}>
      {(id) => <input ref={field} id={id} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={254} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />}
    </Field>
  );
}

/** Off unless someone says that this browser is theirs. */
function Stay({ state, on, onChange }: { state: OwnerState; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="choice o-stay">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} data-testid="signin-remember" />
      <span className="o-words">
        <span className="o-row-title">{t('Keep me signed in on this browser for %lld days', state.meta?.trustedDeviceDays ?? 30)}</span>
        <span className="o-row-detail">{t('Leave this off on a computer that other people use.')}</span>
      </span>
    </label>
  );
}

function SignIn({ model, state, typed, put }: Page) {
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const email = typed.email.trim();
  // With the address already here, one press sends the code; without it, the next page asks for it.
  const byCode = async () => {
    if (looksLikeEmail(email)) put({ asked: await model.askCode('signin', email, typed.remember) });
    else put({ asked: null });
    navigate('/email-code');
  };
  return (
    <Frame state={state} title={t('Sign in')}>
      {state.notice ? (
        state.noticeGood ? (
          <p className="o-good" role="status" data-testid="access-notice">
            <Icon name="done" /> {state.notice}
          </p>
        ) : (
          <Banner tone="warning" text={state.notice} testId="access-notice" />
        )
      ) : null}
      <form className="o-form" onSubmit={onSubmit(() => void send(() => model.signIn(email, password, typed.remember)))} noValidate>
        <EmailField value={typed.email} onChange={(next) => put({ email: next })} testId="signin-email" />
        <Field label={t('Password')} hint={t('For owners and managers. Kitchen staff unlock a paired device with a PIN.')}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="current-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="signin-password" />}
        </Field>
        <Stay state={state} on={typed.remember} onChange={(remember) => put({ remember })} />
        <Refused text={refusal?.message} />
        <Submit title={t('Sign in')} busy={busy} disabled={!email || !password} testId="signin-submit" />
        <p className="o-forgot">
          {mailWorks(state) ? (
            <button type="button" className="link" disabled={busy} onClick={() => void send(byCode)} data-testid="go-email-code">
              {t('Email me a code instead')}
            </button>
          ) : null}
          <Link to="/forgot-password" className="link" data-testid="go-forgot">
            {t('Forgot password?')}
          </Link>
        </p>
      </form>
      <section className="o-more" aria-labelledby="new-here">
        <h2 id="new-here">{t('New here?')}</h2>
        <Link to="/sign-up" className="o-row o-row-link" data-testid="go-signup">
          <Way icon="storefront" text={t('Set up a restaurant')} />
        </Link>
        <Link to="/invitation" className="o-row o-row-link" data-testid="go-invitation">
          <Way icon="envelope" text={t('I have an invitation code')} />
        </Link>
        <a href="/" className="o-row o-row-link" data-testid="go-pair">
          <Way icon="tablet" text={t('Pair this device with a kitchen')} />
        </a>
      </section>
      <LegalLinks />
    </Frame>
  );
}

/** The answer never says whether there is such an account, so this does not either. */
const sentTo = (asked: AskedOutside) => tx('If %@ is the confirmed email of a Relay account, a code is on its way.', <strong className="o-address">{asked.email}</strong>);

/** Asks for the address first when it is not known yet, and shows `after` once a code was asked for. */
function useAsked({ model, typed, put }: Page, to: 'signin' | 'reset') {
  const asked = typed.asked?.to === to ? typed.asked : null;
  const ask = async (email: string) => put({ asked: await model.askCode(to, email.trim(), typed.remember) });
  const other = () => {
    rememberAsked(null);
    put({ asked: null });
  };
  return { asked, ask, other, again: () => ask(asked?.email ?? typed.email) };
}

/** Signing in without the password: the address, then the six digits sent to it. */
function EmailCode(page: Page) {
  const { model, state, typed, put } = page;
  const { asked, ask, other, again } = useAsked(page, 'signin');
  const { busy, refusal, send } = useSend();
  return (
    <Frame state={state} title={asked ? t('Check your email') : t('Sign in with a code')} back={toSignIn}>
      {asked ? (
        <>
          <CodeStep asked={asked} sent={sentTo(asked)} again={again} use={(code) => model.signInWithCode(asked, code)} other={{ label: t('Use a different email'), go: other }} />
          <p className="quiet small">{t('No message? Look in your spam folder. An email that was never confirmed gets no code: sign in with your password, or use another way back in.')}</p>
        </>
      ) : (
        <form className="o-form" onSubmit={onSubmit(() => looksLikeEmail(typed.email) && void send(() => ask(typed.email)))} noValidate>
          <EmailField value={typed.email} onChange={(email) => put({ email })} focus testId="email-code-address" />
          <Stay state={state} on={typed.remember} onChange={(remember) => put({ remember })} />
          <Refused text={refusal?.message} />
          <Submit title={t('Email me a code')} busy={busy} disabled={!looksLikeEmail(typed.email)} testId="email-code-send" />
        </form>
      )}
    </Frame>
  );
}

/** One place for every way back in, each with whom it is for, and what is left when none of them fits. */
function WaysIn({ state }: Page) {
  const mail = mailWorks(state);
  return (
    <Frame state={state} title={t('Forgot password?')} back={toSignIn}>
      <p className="quiet">{t('Choose what you have. Each one lets you set a new password.')}</p>
      <nav className="o-ways" aria-label={t('Ways back in')}>
        {mail ? (
          <Link to="/new-password" className="o-row o-row-link" data-testid="go-new-password">
            <Way icon="envelope" text={t('My email')} detail={t('We send a code to the email you confirmed in Relay.')} />
          </Link>
        ) : null}
        <Link to="/recovery-code" className="o-row o-row-link" data-testid="go-recovery-code">
          <Way icon="firstAid" text={t('My recovery code')} detail={t('For owners. The code you saved when you made your account.')} />
        </Link>
        <Link to="/password-code" className="o-row o-row-link" data-testid="go-password-code">
          <Way icon="people" text={t('I have a code from the owner')} detail={t('For managers. The owner makes it in Relay, under Team.')} />
        </Link>
      </nav>
      <section className="o-lost" aria-labelledby="lost-code">
        <h2 id="lost-code">{t('Lost your recovery code?')}</h2>
        <ul>
          {mail ? <li>{t('If you confirmed your email, use a code sent there. You get a new recovery code with it.')}</li> : null}
          <li>
            {mail
              ? t('If you’re still signed in on a phone, tablet or browser, open Setup there and make a new recovery code. It asks for your password or an emailed code.')
              : t('If you’re still signed in on a phone, tablet or browser, open Setup there and make a new recovery code. It asks for your password.')}
          </li>
          <li>{t('Nobody can look the old code up, not even Relay.')}</li>
        </ul>
      </section>
    </Frame>
  );
}

/** A new password with an emailed code: the address, then the code and the password together. */
function NewPassword(page: Page) {
  const { model, state, typed, put } = page;
  const { asked, ask, other, again } = useAsked(page, 'reset');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send, forget } = useSend();
  const least = leastOf(state);
  const wrongCode = refusal?.code === 'INVALID_CODE' || refusal?.code === 'CODE_EXPIRED';
  const valid = complete(code) && password.length >= least;
  if (!asked) {
    return (
      <Frame state={state} title={t('Get a code by email')} back={toWaysIn}>
        <form className="o-form" onSubmit={onSubmit(() => looksLikeEmail(typed.email) && void send(() => ask(typed.email)))} noValidate>
          <EmailField value={typed.email} onChange={(email) => put({ email })} focus testId="new-password-address" />
          <Refused text={refusal?.message} />
          <Submit title={t('Email me a code')} busy={busy} disabled={!looksLikeEmail(typed.email)} testId="new-password-ask" />
        </form>
      </Frame>
    );
  }
  return (
    <Frame state={state} title={t('Choose a new password')} back={toWaysIn}>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.resetWithCode(asked, code, password)))} noValidate>
        <p className="quiet">{sentTo(asked)}</p>
        <CodeField
          value={code}
          error={wrongCode ? refusal.message : null}
          focus
          onChange={(next) => {
            setCode(next);
            if (wrongCode) forget();
          }}
        />
        <div className="o-code-ways">
          <Resend asked={asked} again={again} disabled={busy} />
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              setCode('');
              forget();
              other();
            }}
            data-testid="code-other"
          >
            {t('Use a different email')}
          </button>
        </div>
        <Field label={t('New password')} hint={t('At least %lld characters. You’ll be signed out everywhere else.', least)}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="new-password" />}
        </Field>
        <Refused text={wrongCode ? undefined : refusal?.message} />
        <Submit title={t('Save and sign in')} busy={busy} disabled={!valid} testId="new-password-submit" />
      </form>
    </Frame>
  );
}

function Way({ icon, text, detail }: { icon: IconName; text: string; detail?: string }) {
  return (
    <>
      <span className="o-icon">
        <Icon name={icon} />
      </span>
      <span className="o-words">
        <span className="o-row-title">{text}</span>
        {detail ? <span className="o-row-detail">{detail}</span> : null}
      </span>
      <Icon name="chevron" size={16} />
    </>
  );
}

function SignUp({ model, state }: Props) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = leastOf(state);
  const valid = name.trim() !== '' && email.includes('@') && password.length >= least;
  return (
    <Frame state={state} title={t('Set up a restaurant')} back={toSignIn}>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.signUp(name.trim(), email.trim(), password)))} noValidate>
        <Field label={t('Your name')}>{(id) => <input id={id} autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="signup-name" />}</Field>
        <Field label={t('Email')}>
          {(id) => <input id={id} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="signup-email" />}
        </Field>
        <Field label={t('Password')} hint={t('Use at least %lld characters. Next you’ll name the restaurant and its first location.', least)}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="signup-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title={t('Create account')} busy={busy} disabled={!valid} testId="signup-submit" />
      </form>
      <LegalLinks accepting />
    </Frame>
  );
}

/** The code comes from the owner, in person. It chooses a new password and signs in with it. */
function PasswordCode({ model, state }: Props) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = leastOf(state);
  const valid = code.trim().length >= 6 && password.length >= least;
  return (
    <Frame state={state} title={t('Use a code from the owner')} back={toWaysIn}>
      <p className="quiet">{t('Ask the owner of your restaurant for a password code. They create it in Relay, under Team, and give it to you in person.')}</p>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.resetPassword(code.trim(), password)))} noValidate>
        <Field label={t('Password code')} hint={t('It works once, for one hour.')}>
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40} aria-describedby={describedBy} value={code} onChange={(e) => setCode(e.target.value)} data-testid="reset-code" />
          )}
        </Field>
        <Field label={t('New password')} hint={t('At least %lld characters. You’ll be signed out everywhere else.', least)}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="reset-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title={t('Save and sign in')} busy={busy} disabled={!valid} testId="reset-submit" />
      </form>
    </Frame>
  );
}

/** An owner has nobody to ask for a code, and uses the one they saved when they made the account. */
function RecoveryCode({ model, state, typed, put }: Page) {
  const { email } = typed;
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, refusal, send } = useSend();
  const least = leastOf(state);
  const valid = email.includes('@') && code.trim().length >= 6 && password.length >= least;
  return (
    <Frame state={state} title={t('Use your recovery code')} back={toWaysIn}>
      <p className="quiet">{t('Use the newest code Relay gave you. Earlier ones no longer work.')}</p>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(() => model.recover(email.trim(), code.trim(), password)))} noValidate>
        <EmailField value={email} onChange={(next) => put({ email: next })} testId="recover-email" />
        <Field label={t('Recovery code')} hint={t('It works once. You’ll get a new one to save.')}>
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40} aria-describedby={describedBy} value={code} onChange={(e) => setCode(e.target.value)} data-testid="recover-code" />
          )}
        </Field>
        <Field label={t('New password')} hint={t('At least %lld characters. You’ll be signed out everywhere else.', least)}>
          {(id, describedBy) => <input id={id} type="password" autoComplete="new-password" maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => setPassword(e.target.value)} data-testid="recover-password" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title={t('Save and sign in')} busy={busy} disabled={!valid} testId="recover-submit" />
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
        {t('Save your recovery code')}
      </h2>
      <p className="quiet">{t('If you forget your password, this code gets you back in. Nobody can look it up for you, so write it down and keep it somewhere safe, away from this device.')}</p>
      <CodeToKeep code={code} />
      <p className="quiet small">{t('It’s shown only now. You can make a new one under Setup.')}</p>
      <button type="button" className="button button-action" onClick={() => model.codeSaved()} data-testid="recovery-saved">
        <span>{t('I saved it')}</span>
      </button>
    </Frame>
  );
}

/** What the password field asks for, by what the person said about themselves above it. */
const passwordFor = (least: number): Record<Known, { label: string; hint: string; fill: 'new-password' | 'current-password' }> => ({
  new: { label: t('Choose a password'), hint: t('At least %lld characters.', least), fill: 'new-password' },
  known: { label: t('Your Relay password'), hint: t('The one you sign in with today. It stays the same.'), fill: 'current-password' },
  forgot: { label: t('Choose a new password'), hint: t('At least %lld characters. It replaces the one you forgot.', least), fill: 'new-password' },
});

/** Accepting an invitation sets the person's own password and PIN. The code is handed over by whoever invited them. */
function Invitation({ model, state, typed, put }: Page) {
  const { code, password, pin, known } = typed.invitation;
  const set = (patch: Partial<Typed['invitation']>) => put({ invitation: { ...typed.invitation, ...patch } });
  const [accepted, setAccepted] = useState<Redeemed | null>(null);
  const pinField = useRef<HTMLInputElement>(null);
  const { busy, refusal, send } = useSend();
  const least = leastOf(state);
  const asks = passwordFor(least)[known];
  const pinOk = pin === '' || pinWellFormed(pin);
  const valid = code.trim() !== '' && (known === 'known' ? password !== '' : password.length >= least) && pinOk;
  useEffect(() => {
    // The role is only known to the server; when it says this role needs a PIN, go straight to it.
    if (refusal?.code === 'PIN_REQUIRED') pinField.current?.focus();
  }, [refusal]);
  if (accepted) {
    return (
      <Frame state={state} title={t('Invitation')} back={toSignIn}>
        <p className="o-good" role="status" data-testid="invitation-accepted">
          <Icon name="done" /> {t('Invitation accepted')}
        </p>
        <p>
          {t('%@, you’re set up as %@. Your work happens on a kitchen device: open Relay there, choose your name and enter your PIN.', accepted.displayName, role(accepted.role))}
        </p>
      </Frame>
    );
  }
  const redeem = async () => {
    const answer = await model.redeem(code.trim(), password, pin || null, known === 'forgot');
    put({ invitation: NOTHING.invitation });
    if (!answer.token) setAccepted(answer);
  };
  return (
    <Frame state={state} title={t('Invitation')} back={toSignIn}>
      <form className="o-form" onSubmit={onSubmit(() => valid && void send(redeem))} noValidate>
        <Field label={t('Invitation code')} hint={t('Ask the person who invited you for the code. It works once and expires.')}>
          {(id, describedBy) => (
            <input id={id} className="d-mono" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} aria-describedby={describedBy} value={code} onChange={(e) => set({ code: e.target.value })} data-testid="invite-code" />
          )}
        </Field>
        <Choices
          legend={t('Have you used Relay before?')}
          options={[
            ['new', t('No, I’m new')],
            ['known', t('Yes, and I know my password')],
            ['forgot', t('Yes, but I forgot my password')],
          ]}
          value={known}
          onChange={(next) => set({ known: next as Known })}
          testId="invite-known"
        />
        <Field label={asks.label} hint={asks.hint}>
          {(id, describedBy) => <input id={id} type="password" autoComplete={asks.fill} maxLength={200} aria-describedby={describedBy} value={password} onChange={(e) => set({ password: e.target.value })} data-testid="invite-password" />}
        </Field>
        <Field label={t('Your PIN (4 to 8 digits)')} hint={t('Kitchen and pass staff need one: it unlocks the shared screens as you. Managers can leave it empty and set it later.')} error={pinOk || pin.length < 4 ? null : t('A PIN has 4 to 8 digits.')}>
          {(id, describedBy) => <input ref={pinField} id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} value={pin} onChange={(e) => set({ pin: e.target.value })} data-testid="invite-pin" />}
        </Field>
        <Refused text={refusal?.message} />
        <Submit title={t('Accept invitation')} busy={busy} disabled={!valid} testId="invite-submit" />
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
    messages?.show(t('%@ is ready to set up', form.names.businessName), true);
  };
  return (
    <Frame state={state} title={t('Your restaurant')}>
      <form className="o-form" onSubmit={onSubmit(() => form.valid && void send(create))} noValidate>
        <RestaurantFields form={form} />
        <Refused text={refusal?.message} />
        <Submit title={t('Create restaurant')} busy={busy} disabled={!form.valid || demo.busy} testId="create-restaurant" />
      </form>
      <section className="o-more" aria-labelledby="look-first">
        <h2 id="look-first">{t('Want to look around first?')}</h2>
        <OpenDemoRow exists={false} pending={demo.busy} disabled={busy} open={() => void demo.send(() => model.openDemo())} />
        <Refused text={demo.refusal?.message} />
      </section>
      <Link to="/account" className="link" data-testid="go-account">
        {t('My account')}
      </Link>
      {/* Nothing typed is kept after signing out, so ask first once there is something to lose. */}
      <button type="button" className="link" onClick={() => (form.started ? setLeaving(true) : void model.signOut())} data-testid="sign-out">
        {t('Sign out')}
      </button>
      {leaving ? (
        <ConfirmSheet title={t('Sign out without creating the restaurant?')} message={t('What you typed here isn’t saved.')} confirm={t('Sign out')} cancel={t('Keep editing')} act={() => model.signOut()} onClose={() => setLeaving(false)} />
      ) : null}
    </Frame>
  );
}
