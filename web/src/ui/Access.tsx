import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { role } from '../format.ts';
import { t } from '../i18n.ts';
import type { AppModel, AppState } from '../model.ts';
import type { DeviceContext } from '../types.ts';
import { giveBack, lastUsed } from './focus.ts';
import { LegalLinks } from './Legal.tsx';
import { RelayMark } from './mark.tsx';
import { ActionButton, Banner, EnvironmentBadge, Icon, Sheet } from './parts.tsx';
import { Loading, PageWait, Retry, SlowNote } from './wait.tsx';

function Frame({ state, children }: { state: AppState; children: React.ReactNode }) {
  return (
    <main className="access">
      <div className="access-card">
        <h1 className="brand">
          <RelayMark />
          Relay
        </h1>
        {children}
      </div>
      {state.meta ? <EnvironmentBadge label={state.meta.environment.label} /> : null}
    </main>
  );
}

export function Launching() {
  return <PageWait title={t('Connecting…')} slow={t('This takes longer than usual. Relay keeps trying.')} />;
}

export function Unreachable({ state, model }: { state: AppState; model: AppModel }) {
  return (
    <Frame state={state}>
      <h2>{t('Can’t reach the server')}</h2>
      <p className="quiet" data-testid="unreachable">
        {t('Check that this device is connected. Relay keeps trying on its own.')}
      </p>
      <Retry again={() => model.start(true)} />
    </Frame>
  );
}

/** Why it was refused. The line has its room before it is needed, so the keys stay under the fingers. */
function Refusal({ text, testId }: { text: string | null; testId?: string }) {
  return (
    <div className="access-room" role="alert">
      {text ? (
        <p className="error" data-testid={testId}>
          {text}
        </p>
      ) : null}
    </div>
  );
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Pair({ state, model }: { state: AppState; model: AppModel }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = code.trim().length >= 6;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await model.pair(code.trim());
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  }

  return (
    <Frame state={state}>
      <h2>{t('Pair this screen with a kitchen')}</h2>
      {state.notice ? <Banner text={state.notice} tone="warning" testId="access-notice" /> : null}
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label className="field">
          <span>{t('Pairing code')}</span>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
            aria-describedby="pair-help"
            aria-invalid={error ? true : undefined}
            data-testid="pairing-code"
          />
        </label>
        <p id="pair-help" className="quiet">
          {t('A manager creates a pairing code under Devices. It works once and expires after a few minutes.')}
        </p>
        <Refusal text={error} testId="pair-error" />
        <button type="submit" className="button button-action" disabled={!ready || busy} aria-busy={busy || undefined} data-testid="pair-submit">
          {busy ? <span className="spinner" aria-hidden="true" /> : null}
          <span>{t('Pair this screen')}</span>
        </button>
        <SlowNote on={busy} />
      </form>
      <a className="link" href="/owner" data-testid="go-owner">
        {t('Owner or manager? Sign in here')}
      </a>
      <LegalLinks />
    </Frame>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** A PIN typed on the screen's own keys, so a wall tablet never opens its keyboard. A hardware keyboard works too. */
function PinEntry({ value, onChange, label, error, testId }: { value: string; onChange: (next: string) => void; label: string; error: string | null; testId: string }) {
  const field = useRef<HTMLInputElement>(null);
  // What is typed on a keyboard goes here from the start, and again after a PIN that was refused.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `error` is the reason to come back
  useEffect(() => field.current?.focus({ preventScroll: true }), [error]);
  const add = (digit: string) => {
    if (value.length < 8) onChange(value + digit);
  };
  return (
    <div className="pin">
      <label className="pin-field">
        <span className="pin-label">{label}</span>
        {/* The digits show as dots. The real field lies over them, so a keyboard still works. */}
        <span className={`pin-dots${error ? ' pin-dots-wrong' : ''}`}>
          {Array.from({ length: Math.max(4, value.length) }, (_, index) => (
            <span key={index} className={index < value.length ? 'pin-dot pin-dot-set' : 'pin-dot'} aria-hidden="true" />
          ))}
          <input
            ref={field}
            type="password"
            inputMode="none"
            autoComplete="off"
            value={value}
            onChange={(event) => onChange(event.target.value.replace(/\D/g, '').slice(0, 8))}
            aria-invalid={error ? true : undefined}
            data-testid={testId}
          />
        </span>
      </label>
      <div className="keypad">
        {KEYS.map((digit) => (
          <button type="button" key={digit} className="key" aria-label={t('Digit %@', digit)} onClick={() => add(digit)}>
            {digit}
          </button>
        ))}
        <button type="button" className="key key-quiet" onClick={() => onChange('')} disabled={value === ''}>
          {t('Clear')}
        </button>
        <button type="button" className="key" aria-label={t('Digit %@', '0')} onClick={() => add('0')}>
          0
        </button>
        <button type="button" className="key key-quiet" aria-label={t('Delete the last digit')} onClick={() => onChange(value.slice(0, -1))} disabled={value === ''}>
          <Icon name="erase" size={26} />
        </button>
      </div>
    </div>
  );
}

type Person = DeviceContext['staff'][number];

/** Up to two letters for the circle beside a name. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** `back`: the person who was chosen before, when somebody returns to the list. */
function PersonList({ people, onPick, prefix, back }: { people: Person[]; onPick: (person: Person) => void; prefix: string; back?: Person | null }) {
  const list = useRef<HTMLUListElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the list is there again
  useEffect(() => {
    if (back) list.current?.querySelectorAll('button')[people.findIndex((person) => person.membershipId === back.membershipId)]?.focus({ preventScroll: true });
  }, []);
  return (
    <ul className="people" ref={list}>
      {people.map((person) => (
        <li key={person.membershipId}>
          <button type="button" className="person" onClick={() => onPick(person)} data-testid={`${prefix}-${person.displayName}`}>
            <span className="avatar" aria-hidden="true">
              {initials(person.displayName)}
            </span>
            <span className="person-text">
              <span className="person-name">{person.displayName}</span>
              <span className="person-role">{role(person.role)}</span>
            </span>
            <Icon name="chevron" size={18} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function RemovePairing({ context, model, onClose }: { context: DeviceContext; model: AppModel; onClose: () => void }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!person || busy) return;
    setBusy(true);
    setError(null);
    try {
      await model.removePairing(person.membershipId, pin);
    } catch (failure) {
      setError(message(failure));
      setPin('');
      setBusy(false);
    }
  }

  return (
    <Sheet title={t('Remove pairing')} onClose={onClose} testId="remove-pairing">
      {context.canUnpair.length === 0 ? (
        <p>{t('No owner or manager has a PIN yet, so the pairing can’t be removed here. An owner or manager can remove this device from their own phone, under Setup, then Devices.')}</p>
      ) : person ? (
        <>
          <PinEntry value={pin} onChange={setPin} label={t('Enter PIN for %@', person.displayName)} error={error} testId="unpair-pin" />
          <Refusal text={error} />
          <p className="quiet">{t('This device stops showing tickets straight away. Anyone using it is signed out, and it must be paired again with a new code.')}</p>
          <ActionButton title={t('Remove')} kind="danger" pending={busy} disabled={pin.length < 4} testId="unpair-confirm" onClick={() => void remove()} />
          <SlowNote on={busy} />
        </>
      ) : (
        <>
          <h3>{t('Who is removing it?')}</h3>
          <PersonList people={context.canUnpair} onPick={setPerson} prefix="unpair" />
          <p className="quiet">{t('Needs the PIN of an owner or manager. Removing the pairing signs this device out of the restaurant until it is paired again.')}</p>
        </>
      )}
      <div className="sheet-actions">
        <ActionButton title={t('Cancel')} kind="plain" disabled={busy} onClick={onClose} />
      </div>
    </Sheet>
  );
}

/** Who it is, then their PIN. On the lock screen, and over the board of a screen that was left alone. */
function WhoAndPin({ people, unlock, title }: { people: Person[]; unlock: (membershipId: string, pin: string) => Promise<void>; title: React.ReactNode }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [before, setBefore] = useState<Person | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!person || pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlock(person.membershipId, pin);
    } catch (failure) {
      // A wrong PIN is a refusal of what was typed: say so, and clear the field for another try.
      setError(failure instanceof ApiError || failure instanceof Error ? failure.message : String(failure));
      setPin('');
      setBusy(false);
    }
  }

  if (people.length === 0) return <p data-testid="no-staff">{t('No one can unlock this device yet. A manager needs to invite staff and give them access to this station.')}</p>;
  if (!person) {
    return (
      <>
        {title}
        <PersonList people={people} onPick={setPerson} prefix="staff" back={before} />
      </>
    );
  }
  return (
    <form className="who" onSubmit={(event) => void submit(event)} noValidate>
      <PinEntry value={pin} onChange={setPin} label={t('Enter PIN for %@', person.displayName)} error={error} testId="pin" />
      <Refusal text={error} testId="unlock-error" />
      <button type="submit" className="button button-action" disabled={pin.length < 4 || busy} aria-busy={busy || undefined} data-testid="unlock">
        <Icon name="unlock" />
        {busy ? <span className="spinner" aria-hidden="true" /> : null}
        <span>{t('Unlock')}</span>
      </button>
      <SlowNote on={busy} />
      <ActionButton
        title={t('Choose someone else')}
        kind="plain"
        disabled={busy}
        onClick={() => {
          setBefore(person);
          setPerson(null);
          setPin('');
          setError(null);
        }}
      />
    </form>
  );
}

/**
 * Over the board of a screen that was left alone, once somebody taps an action. After the PIN that
 * action is sent; closing this changes nothing.
 */
export function PinSheet({ state, model }: { state: AppState; model: AppModel }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const people = state.deviceContext?.staff;
  const read = () => model.readDevice().then(
    () => setFailed(null),
    (error) => setFailed(message(error)),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    void read();
    // The action waits, so its button is switched off and the browser cannot go back to it by itself.
    const control = lastUsed();
    return () => void setTimeout(() => giveBack(control));
  }, []);
  const close = () => {
    if (!sending) model.cancelPin();
  };
  const unlock = async (membershipId: string, pin: string) => {
    setSending(true);
    try {
      await model.returnWithPin(membershipId, pin);
    } finally {
      setSending(false);
    }
  };
  return (
    <Sheet title={t('Enter your PIN')} onClose={close} testId="pin-sheet">
      <p className="quiet">{t('This screen was left alone. What you tapped is sent after your PIN.')}</p>
      {people ? (
        <WhoAndPin people={people} unlock={unlock} title={<h3>{t('Who’s working?')}</h3>} />
      ) : failed ? (
        <div className="stack" role="alert">
          <p className="error">{failed}</p>
          <Retry again={read} />
        </div>
      ) : (
        <Loading className="pin-loading">
          <span className="sk sk-button sk-wide" aria-hidden="true" />
        </Loading>
      )}
      <div className="sheet-actions">
        <ActionButton title={t('Cancel')} kind="plain" disabled={sending} testId="pin-cancel" onClick={close} />
      </div>
    </Sheet>
  );
}

export function Unlock({ state, model }: { state: AppState; model: AppModel }) {
  const context = state.deviceContext;
  const [removing, setRemoving] = useState(false);
  if (!context) return <Launching />;

  const stations = context.stations.map((station) => station.label).join(' + ');
  return (
    <Frame state={state}>
      <dl className="device">
        <div>
          <dt>{t('Restaurant')}</dt>
          <dd>{context.businessName}</dd>
        </div>
        <div>
          <dt>{t('Location')}</dt>
          <dd>{context.locationName}</dd>
        </div>
        <div>
          <dt>{t('This device')}</dt>
          <dd data-testid="device-label">
            {context.device.label}
            {context.device.mode === 'expediter' ? ` · ${t('Pass')}` : stations ? ` · ${stations}` : ''}
          </dd>
        </div>
      </dl>
      {state.notice ? <Banner text={state.notice} tone="warning" testId="access-notice" /> : null}
      <WhoAndPin people={context.staff} unlock={(membershipId, pin) => model.unlock(membershipId, pin)} title={<h2>{t('Who’s working?')}</h2>} />
      <button type="button" className="link" onClick={() => setRemoving(true)} data-testid="remove-pairing-open">
        {t('Remove pairing from this device…')}
      </button>
      {removing ? <RemovePairing context={context} model={model} onClose={() => setRemoving(false)} /> : null}
    </Frame>
  );
}
