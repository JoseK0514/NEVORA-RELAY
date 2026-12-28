// The person's own account: their email, password and recovery code, where they are signed in, and its
// end. It belongs to the person and not to a restaurant, so it also opens for someone without one.
import { useId, useState } from 'react';
import { t } from '../../i18n.ts';
import { LegalLinks } from '../../ui/Legal.tsx';
import { ActionButton, Badge, Icon } from '../../ui/parts.tsx';
import { useMessages } from '../../ui/messages.tsx';
import { tx } from '../../ui/words.tsx';
import { CodeStep, ProofFields, Secret, useProof } from '../code.tsx';
import { ConfirmSheet, Empty, Field, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { RestaurantChoice } from '../model.ts';
import { navigate, type OwnerRoute } from '../router.tsx';
import type { Asked } from '../session.ts';
import { toAccount, toSetup } from '../setup.ts';
import { Choices, OneTimeCodeSheet, SaveRow } from './parts.tsx';
import type { Deletion, SignIns } from './shapes.ts';
import { browserZone, dateAlone, dateTime, dayAwareTime, listed, whatCloses } from './words.ts';

const toOutside = {
  to: '/account',
  get label() {
    return t('My account');
  },
};

/** Back to My account: under Setup, or on its own while there is no restaurant. */
const useWayBack = () => (useOwner().state.place ? toAccount : toOutside);
/** Times are by the restaurant's clock, as everywhere, and by this browser's where there is none. */
const useClock = () => useOwner().state.place?.location.timezone ?? browserZone();

function AccountRows() {
  const owner = useOwner();
  const { place, session, meta } = owner.state;
  if (!session) return null;
  const { user } = session;
  const mail = meta?.email?.available === true;
  // Without mail an address can neither be confirmed nor changed, so there is nothing to open.
  const address = mail ? `${user.email} · ${user.emailConfirmed ? t('Confirmed') : t('Not confirmed yet')}` : user.email;
  return (
    <Section>
      {/* A PIN is for the kitchen screens of one restaurant. */}
      {place ? <Row to="/setup/pin" icon="pin" title={t('My PIN')} testId="more-pin" /> : null}
      {user.email ? <Row to={mail ? '/setup/email' : undefined} icon="envelope" title={t('Email')} detail={address} testId="more-email" /> : null}
      <Row to="/setup/password" icon="lock" title={user.hasPassword === false ? t('Create a password') : t('Change password')} testId="more-password" />
      {/* A manager who forgets the password gets a code from the owner. */}
      {typeof user.recoveryCodeSaved === 'boolean' ? <Row to="/setup/recovery-code" icon="firstAid" title={t('Recovery code')} detail={user.recoveryCodeSaved ? null : t('Not saved yet. You need it if you forget your password.')} testId="more-recovery-code" /> : null}
      <Row to="/setup/sign-ins" icon="shield" title={t('Where you’re signed in')} testId="more-sign-ins" />
      <Row to="/setup/delete-account" icon="trash" title={t('Delete account')} testId="more-delete-account" />
    </Section>
  );
}

function OutsideScreen() {
  return (
    <Screen title={t('My account')} back={{ to: '/', label: t('Your restaurant') }} testId="account">
      <AccountRows />
      <LegalLinks />
    </Screen>
  );
}

/** Everything about the person at the screen, down to the way out. */
export function AccountScreen() {
  const owner = useOwner();
  const [leaving, setLeaving] = useState(false);
  return (
    <Screen title={t('My account')} back={toSetup} testId="account">
      <AccountRows />
      <Section>
        <Row icon="signOut" tone="critical" title={<span className="tone-critical">{t('Sign out')}</span>} onClick={() => setLeaving(true)} testId="sign-out" />
      </Section>
      <LegalLinks />
      {leaving ? (
        <ConfirmSheet
          title={t('Sign out of Relay on this device?')}
          confirm={t('Sign out')}
          act={async () => {
            await owner.signOut();
            navigate('/', { replace: true });
          }}
          onClose={() => setLeaving(false)}
        />
      ) : null}
    </Screen>
  );
}

// ---- Email

function EmailScreen() {
  const owner = useOwner();
  const back = useWayBack();
  const runner = useActions();
  const messages = useMessages();
  const id = useProof();
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<{ asked: Asked; again: (() => Promise<Asked>) | null } | 'change' | null>(null);
  const { user } = owner.state.session ?? {};
  if (!user) return null;
  if (owner.state.meta?.email?.available !== true) {
    return (
      <Screen title={t('Email')} back={back} testId="email">
        <div className="o-card">
          <Empty title={user.email ?? t('Email')} icon="envelope">
            {t('Relay can’t send email right now, so it can’t be confirmed or changed.')}
          </Empty>
        </div>
      </Screen>
    );
  }
  const asked = step !== null && step !== 'change' ? step : null;
  const confirm = () => void runner.run('ask', async () => setStep({ asked: await owner.askConfirm(), again: owner.askConfirm }));
  const wanted = email.trim();
  const ready = /^\S+@\S+$/.test(wanted) && id.proof !== null;
  const change = () =>
    void runner.run('ask', async () => {
      const { proof } = id;
      if (!proof) return;
      const send = () => owner.askChange(wanted, proof);
      setStep({ asked: await send(), again: 'code' in proof ? null : send });
    });
  const use = async (code: string) => {
    if (!asked) return;
    const changed = asked.asked.email !== user.email;
    await owner.confirmEmail(asked.asked, code);
    messages?.show(changed ? t('Email changed') : t('Email confirmed'));
    id.clear();
    setEmail('');
    setStep(null);
  };
  return (
    <Screen title={t('Email')} back={back} runner={runner} testId="email">
      <div className="o-card d-inset d-email">
        <p className="o-address" data-testid="email-address">
          <strong>{user.email}</strong>
        </p>
        {user.emailConfirmed ? <Badge text={t('Confirmed')} tone="good" testId="email-status" /> : <Badge text={t('Not confirmed yet')} tone="warning" testId="email-status" />}
        <p className="quiet">{user.emailConfirmed ? t('You can sign in with a code sent here, and choose a new password with one.') : t('Confirm it, and a code sent here gets you back in if you forget your password.')}</p>
        {step === null ? (
          <div className="d-buttons">
            {user.emailConfirmed ? null : <ActionButton title={t('Confirm email')} pending={runner.isPending('ask')} onClick={confirm} testId="email-confirm" />}
            <ActionButton title={t('Change email')} kind="plain" onClick={() => setStep('change')} testId="email-change" />
          </div>
        ) : null}
      </div>
      {step === 'change' ? (
        <form
          className="o-card d-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) change();
          }}
        >
          <Field label={t('New email')} hint={t('We send a code there. Your email changes once you enter it.')}>
            {(field, describedBy) => <input id={field} type="email" autoFocus autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} aria-describedby={describedBy} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="email-new" />}
          </Field>
          <ProofFields of={id.fields} testId="email-proof" />
          <div className="d-buttons">
            <button type="submit" className="button button-action" disabled={!ready || runner.isPending('ask')} aria-busy={runner.isPending('ask') || undefined} data-testid="email-send">
              {runner.isPending('ask') ? <span className="spinner" aria-hidden="true" /> : null}
              <span>{t('Send code')}</span>
            </button>
            <ActionButton title={t('Cancel')} kind="plain" disabled={runner.isPending('ask')} onClick={() => {
                setStep(null);
                // The form goes with what had the focus: back to the button that opened it.
                requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="email-change"]')?.focus());
              }} />
          </div>
        </form>
      ) : null}
      {asked ? (
        <div className="o-card d-form">
          <CodeStep
            asked={asked.asked}
            sent={
              tx('We sent a code to %@.', <strong className="o-address">{asked.asked.email}</strong>)
            }
            again={async () => {
              if (asked.again) return setStep({ asked: await asked.again(), again: asked.again });
              // An emailed proof works once, so it is asked for again too.
              id.clear();
              setStep('change');
            }}
            use={use}
            other={{ label: t('Cancel'), go: () => setStep(null) }}
          />
        </div>
      ) : null}
    </Screen>
  );
}

// ---- Password and recovery code

/** Changes the password this person signs in with, or makes their first one. Their other sign-ins end; this one stays. */
function PasswordScreen() {
  const owner = useOwner();
  const back = useWayBack();
  const runner = useActions();
  // Decided on arrival: once it is made, the same screen says so.
  const [first] = useState(owner.state.session?.user.hasPassword === false);
  const id = useProof();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const least = owner.state.meta?.minimumPasswordLength ?? 10;
  const differs = again !== '' && next.length >= least && next !== again;
  const ready = (first ? id.proof !== null : current !== '') && next.length >= least && next === again;
  const save = async () => {
    if (!ready) return;
    const changed = await runner.run('password', async () => {
      setCode(first && id.proof ? await owner.createPassword(next, id.proof) : await owner.changePassword(current, next));
    });
    if (changed) {
      setCurrent('');
      setNext('');
      setAgain('');
      setSaved(true);
    }
  };
  const typed = (set: (text: string) => void) => (text: string) => {
    set(text);
    setSaved(false);
  };
  const title = first ? t('Create a password') : t('Change password');
  if (first && saved && !code) {
    return (
      <Screen title={title} back={back} testId="password">
        <div className="o-card d-inset">
          <p className="o-good" role="status" data-testid="password-saved">
            <Icon name="done" /> {t('Password created. You can sign in with it or with an emailed code.')}
          </p>
        </div>
      </Screen>
    );
  }
  return (
    <Screen title={title} back={back} runner={runner} testId="password">
      <form
        className="d-form-plain"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="o-card d-form">
          {first ? <p className="quiet">{t('With a password you don’t have to wait for an emailed code.')}</p> : <Secret label={t('Current password')} complete="current-password" value={current} onChange={typed(setCurrent)} testId="password-current" />}
          <Secret label={first ? t('Password') : t('New password')} complete="new-password" hint={first ? t('At least %lld characters. You’ll be signed out everywhere else.', least) : t('At least %lld characters. You’ll be signed out everywhere else you used the old one.', least)} value={next} onChange={typed(setNext)} testId="password-new" />
          {/* Typed twice, as the PIN is: an owner who mistypes it has nobody to ask for a code. */}
          <Secret label={first ? t('Password again') : t('New password again')} complete="new-password" hint={t('Type the same password once more.')} error={differs ? t('The two passwords don’t match.') : null} value={again} onChange={typed(setAgain)} testId="password-again" />
          {first ? <ProofFields of={id.fields} testId="password-proof" /> : null}
        </div>
        <SaveRow pending={runner.isPending('password')} disabled={!ready} testId="password-save">
          {saved && !first ? (
            <span className="o-good" data-testid="password-saved">
              <Icon name="done" /> <span>{t('Password changed')}</span>
            </span>
          ) : null}
        </SaveRow>
      </form>
      {code ? <RecoveryCodeSheet explanation={first ? t('It gets you back in if you forget your password. Write it down and keep it somewhere safe. An earlier one no longer works.') : t('Your password changed, so your old recovery code no longer works. Write this one down and keep it somewhere safe.')} code={code} onDone={() => setCode(null)} /> : null}
    </Screen>
  );
}

/** Done says that it is written down, which ends the reminder under Setup. */
function RecoveryCodeSheet({ explanation, code, onDone }: { explanation: string; code: string; onDone: () => void }) {
  const owner = useOwner();
  const done = () => {
    void owner.confirmCode(code);
    onDone();
  };
  return <OneTimeCodeSheet title={t('Save your recovery code')} explanation={explanation} code={code} done={t('I saved it')} onDone={done} />;
}

/** The owner's way back in without the password. Making a code asks who is there: an open screen is not enough. */
function RecoveryCodeScreen() {
  const owner = useOwner();
  const back = useWayBack();
  const zone = useClock();
  const runner = useActions();
  const { proof, clear, fields } = useProof();
  const [code, setCode] = useState<string | null>(null);
  const user = owner.state.session?.user;
  // One that nobody said was written down may never have been seen.
  const made = user?.recoveryCodeSaved ? (user.recoveryCodeCreatedAt ?? null) : null;
  // The person counts, not the restaurant on screen: an owner may also manage somebody else's.
  if (typeof user?.recoveryCodeSaved !== 'boolean') {
    return (
      <Screen title={t('Recovery code')} back={back}>
        <div className="o-card">
          <Empty title={t('Recovery codes are for owners')} icon="lock">{t('If you forget your password, ask the owner for a password code.')}</Empty>
        </div>
      </Screen>
    );
  }
  const make = () =>
    void runner.run('recovery-code', async () => {
      if (!proof) return;
      setCode(await owner.createRecoveryCode(proof));
      clear();
    });
  return (
    <Screen title={t('Recovery code')} back={back} runner={runner} testId="recovery-code">
      <form
        className="o-card d-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (proof) make();
        }}
      >
        <p data-testid="recovery-code-made">{made ? t('You made your recovery code on %@.', dateTime(made, zone)) : t('You don’t have a saved recovery code.')}</p>
        <p className="quiet">{made ? t('If you forget your password, this code and your email get you back in. If you lost it, make a new one: the old one stops working.') : t('If you forget your password, this code and your email get you back in. Keep it somewhere safe, away from this device.')}</p>
        <ProofFields of={fields} testId="recovery-code-password" />
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!proof || runner.isPending('recovery-code')} aria-busy={runner.isPending('recovery-code') || undefined} data-testid="recovery-code-make">
            {runner.isPending('recovery-code') ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{made ? t('Make a new code') : t('Make a recovery code')}</span>
          </button>
        </div>
      </form>
      {code ? <RecoveryCodeSheet explanation={t('Write it down and keep it somewhere safe. It works once, together with your email.')} code={code} onDone={() => setCode(null)} /> : null}
    </Screen>
  );
}

// ---- Where they are signed in

type SignIn = SignIns['sessions'][number];
/** What browserName wrote when they signed in, in words for whoever reads it now. */
const inBrowser = (one: SignIn): readonly string[] | null => (one.deviceLabel ? (/^(\S.*) on (\S+)$/.exec(one.deviceLabel)?.slice(1) ?? null) : null);
function nameOf(one: SignIn): string {
  const [browser, device] = inBrowser(one) ?? [];
  return browser && device ? t('%@ on %@', browser, device) : (one.deviceLabel ?? t('Unnamed device'));
}
/** “Chrome on Mac (2)” for two that are called the same. */
const namesOf = (many: readonly SignIn[]): string => {
  const counts = new Map<string, number>();
  for (const one of many) counts.set(nameOf(one), (counts.get(nameOf(one)) ?? 0) + 1);
  return listed([...counts].map(([name, n]) => (n > 1 ? `${name} (${n})` : name)));
};

function SignInsScreen() {
  const owner = useOwner();
  const back = useWayBack();
  const zone = useClock();
  const runner = useActions();
  const load = useLoad<SignIns>('/auth/sessions');
  const [ending, setEnding] = useState<SignIn | 'others' | null>(null);
  return (
    <Screen title={t('Where you’re signed in')} back={back} runner={runner} load={load} waiting={[{ rows: 2, detail: 2 }]} testId="sign-ins">
      {({ sessions }) => {
        const others = sessions.filter((one) => !one.current);
        return (
          <>
            <Section>
              {sessions.map((one) => (
                <Row
                  key={one.id}
                  icon={inBrowser(one) ? 'globe' : 'tablet'}
                  title={nameOf(one)}
                  detail={
                    <>
                      {one.current ? t('This browser') : t('Last used %@', dayAwareTime(one.lastActiveAt, zone))}
                      <br />
                      {one.trusted ? t('Stays signed in until %@', dateAlone(one.expiresAt, zone)) : t('Signed in %@', dayAwareTime(one.signedInAt, zone))}
                    </>
                  }
                  trailing={one.current ? undefined : <ActionButton title={t('Sign out')} small kind="plain" label={t('Sign out %@, last used %@', nameOf(one), dayAwareTime(one.lastActiveAt, zone))} onClick={() => setEnding(one)} testId="end-sign-in" />}
                  testId={one.current ? 'sign-in-current' : 'sign-in-other'}
                />
              ))}
            </Section>
            {others.length > 0 ? (
              <div className="d-buttons">
                <ActionButton title={t('Sign out of other devices')} icon="signOut" kind="plain" onClick={() => setEnding('others')} testId="end-others" />
              </div>
            ) : null}
            {ending === 'others' ? (
              <ConfirmSheet
                title={t('Sign out of other devices?')}
                message={
                  others.length === 1
                    ? t('This ends 1 other sign-in: %@. Each needs your password or a code to come back. You stay signed in here, and kitchen devices stay paired.', namesOf(others))
                    : t('This ends %lld other sign-ins: %@. Each needs your password or a code to come back. You stay signed in here, and kitchen devices stay paired.', others.length, namesOf(others))
                }
                confirm={t('Sign out others')}
                act={() => owner.endOtherSignIns()}
                done={() => {
                  runner.confirm(t('Signed out of other devices'));
                  void load.reload();
                }}
                onClose={() => setEnding(null)}
              />
            ) : ending ? (
              <ConfirmSheet
                title={t('Sign out %@?', nameOf(ending))}
                message={t('It needs your password or a code to come back. Kitchen devices stay paired.')}
                confirm={t('Sign out')}
                act={() => owner.endSignIn(ending.id)}
                done={() => {
                  runner.confirm(t('%@ is signed out', nameOf(ending)));
                  void load.reload();
                }}
                onClose={() => setEnding(null)}
              />
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

// ---- The end of the account

type Restaurant = Deletion['restaurants'][number];

/** What happens to one restaurant. Nothing is chosen beforehand: closing is not something to overlook. */
function Fate({ of, value, onChange }: { of: Restaurant; value: RestaurantChoice | undefined; onChange: (choice: RestaurantChoice) => void }) {
  const id = useId();
  const chosen = value?.action === 'hand_over' ? value.membershipId : (value?.action ?? '');
  return (
    <section className="o-section" aria-labelledby={id} data-testid={`fate-${of.name}`}>
      <h2 id={id}>{of.name}</h2>
      <div className="o-card d-inset">
        <Choices
          legend={t('What happens to %@?', of.name)}
          titled
          options={[...of.canHandTo.map((person) => [person.membershipId, t('Hand it over to %@', person.displayName), t('They become the owner at every location. The restaurant goes on. Their PIN stops working, and they choose a new one.')] as const), ['close', t('Close it'), whatCloses(of)] as const]}
          value={chosen}
          onChange={(next) => onChange(next === 'close' ? { businessId: of.businessId, action: 'close' } : { businessId: of.businessId, action: 'hand_over', membershipId: next })}
        />
        {of.canHandTo.length === 0 ? <p className="quiet small d-below">{t('To hand it over instead, invite a manager under Team first. Once they have joined, you can choose them here.')}</p> : null}
      </div>
    </section>
  );
}

function DeleteAccountScreen() {
  const owner = useOwner();
  const back = useWayBack();
  const load = useLoad<Deletion>('/auth/account/deletion');
  const { proof, fields } = useProof();
  const [choices, setChoices] = useState<Record<string, RestaurantChoice>>({});
  const [sure, setSure] = useState(false);
  return (
    <Screen title={t('Delete account')} back={back} load={load} waiting={[{ title: true, rows: 2, detail: 1 }]} testId="delete-account">
      {({ restaurants }) => {
        const own = restaurants.filter((r) => r.role === 'owner');
        const left = restaurants.filter((r) => r.role !== 'owner');
        const decided = own.flatMap((r) => {
          const choice = choices[r.businessId];
          // Somebody who left in the meantime can no longer be chosen.
          return choice && (choice.action === 'close' || r.canHandTo.some((p) => p.membershipId === choice.membershipId)) ? [choice] : [];
        });
        const ready = decided.length === own.length && proof !== null;
        const closing = own.filter((r) => decided.some((c) => c.businessId === r.businessId && c.action === 'close')).map((r) => r.name);
        const handing = own.filter((r) => decided.some((c) => c.businessId === r.businessId && c.action === 'hand_over')).map((r) => r.name);
        const consequences = [closing.length > 0 ? (closing.length === 1 ? t('%@ closes for good.', listed(closing)) : t('%@ close for good.', listed(closing))) : '', handing.length > 0 ? (handing.length === 1 ? t('%@ goes to the new owner.', listed(handing)) : t('%@ go to the new owner.', listed(handing))) : '', t('You are signed out everywhere. This can’t be undone.')];
        return (
          <>
            <div className="o-card d-inset d-stack-text">
              <p>{t('Deleting your account removes your name, email, password, PIN and recovery code, and signs you out everywhere.')}</p>
              <p className="quiet">{t('A restaurant keeps its own records: past tickets, stock history and the audit log then show “Deleted account” in place of your name.')}</p>
              {left.length > 0 ? <p className="quiet" data-testid="deletion-left">{t('You also leave %@, which goes on without you.', listed(left.map((r) => r.name)))}</p> : null}
            </div>
            {own.map((r) => (
              <Fate key={r.businessId} of={r} value={decided.find((c) => c.businessId === r.businessId)} onChange={(choice) => setChoices((now) => ({ ...now, [r.businessId]: choice }))} />
            ))}
            <form
              className="o-card d-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (ready) setSure(true);
              }}
            >
              <ProofFields of={fields} testId="delete-proof" />
              <div className="d-save">
                <button type="submit" className="button button-danger" disabled={!ready} data-testid="delete-go">
                  <span>{t('Delete account…')}</span>
                </button>
              </div>
            </form>
            {sure && proof ? (
              <ConfirmSheet
                title={t('Delete your account?')}
                message={consequences.filter(Boolean).join(' ')}
                confirm={t('Delete account')}
                cancel={t('Keep account')}
                act={async () => {
                  try {
                    await owner.deleteAccount(proof, decided);
                  } catch (error) {
                    // A restaurant or a manager may have changed: show how things are now behind the refusal.
                    void load.reload();
                    throw error;
                  }
                }}
                onClose={() => setSure(false)}
              />
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

/** Open to everybody who is signed in, with a restaurant or without. */
export const accountRoutes: OwnerRoute[] = [
  { path: '/setup/email', render: () => <EmailScreen /> },
  { path: '/setup/password', render: () => <PasswordScreen /> },
  { path: '/setup/recovery-code', render: () => <RecoveryCodeScreen /> },
  { path: '/setup/sign-ins', render: () => <SignInsScreen /> },
  { path: '/setup/delete-account', render: () => <DeleteAccountScreen /> },
];
export const ACCOUNT = '/account';
export const accountHome: OwnerRoute = { path: ACCOUNT, render: () => <OutsideScreen /> };
