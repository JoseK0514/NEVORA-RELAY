// The Setup tab: what is arranged once and then left alone, and the person's own way out.
import { useState } from 'react';
import { role } from '../../format.ts';
import { defaultTargetMinutes } from '../../kitchen.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { DemoSection, OpenDemoSection } from '../demo.tsx';
import { useMessages } from '../../ui/messages.tsx';
import { ConfirmSheet, Empty, Field, FormSheet, Row, Screen, Section, useActions, useOwner } from '../kit.tsx';
import { placesOf } from '../model.ts';
import { navigate } from '../router.tsx';
import { toSetup, useBackToSetup } from '../setup.ts';
import { Fact, OneTimeCodeSheet, ZoneField } from './parts.tsx';
import { mayLeadSetup, mayReview, maySeePos } from './today.tsx';
import { dash, dateTime, join, pinWellFormed } from './words.ts';

export function SetupScreen() {
  const owner = useOwner();
  const { place, session, meta } = owner.state;
  const runner = useActions();
  const [leaving, setLeaving] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!place || !session) return null;
  // The demo arrives ready and has no POS to connect.
  const real = !place.demo;
  const several = placesOf(session).length > 1;
  const lead = owner.canAny(mayLeadSetup);
  return (
    <Screen title="Setup" runner={runner} testId="setup">
      <Section>
        <div className="o-row d-who">
          <span className="o-words">
            <strong>{place.businessName}</strong>
            <span className="o-row-detail">{join([place.location.name, session.user.displayName, role(place.role)])}</span>
            {meta ? <span className="o-row-detail">{meta.environment.label}</span> : null}
          </span>
        </div>
        {several ? <Row to="/setup/location" icon="swap" title="Switch location" testId="more-switch" /> : null}
        {lead && real ? <Row to="/setup/checklist" icon="checklist" title="Setup checklist" testId="more-setup" /> : null}
        {/* The demo has one location, and only an owner may add to a real restaurant. */}
        {real && place.role === 'owner' ? <Row icon="plus" title="Add location" onClick={() => setAdding(true)} testId="add-location" /> : null}
      </Section>
      <DemoSection runner={runner} full />
      {/* A section is shown only when this person can open something in it. */}
      {owner.canAny(['recipes.manage', 'config.manage', 'pos.manage']) ? (
        <Section title="Menu and stations">
          <Row to="/setup/menu" icon="routing" title="Menu and routing" testId="more-menu" />
          <Row to="/setup/categories" icon="category" title="Routing by category" testId="more-categories" />
          <Row to="/setup/stations" icon="grid" title="Stations" testId="more-stations" />
          {/* Recipes live with the stock they use. They stay here for someone without the Inventory tab. */}
          {owner.can('inventory.view') ? null : <Row to="/setup/recipes" icon="book" title="Recipes" testId="more-recipes" />}
        </Section>
      ) : null}
      {owner.canAny(['team.manage', 'team.kitchen', 'devices.manage']) ? (
        <Section title="Team and devices">
          {owner.canAny(['team.manage', 'team.kitchen']) ? <Row to="/setup/team" icon="people" title="Team" testId="more-team" /> : null}
          {owner.can('devices.manage') ? <Row to="/setup/devices" icon="tablet" title="Devices" testId="more-devices" /> : null}
        </Section>
      ) : null}
      <Section title="My account">
        <Row to="/setup/pin" icon="pin" title="My PIN" testId="more-pin" />
        <Row to="/setup/password" icon="lock" title="Change password" testId="more-password" />
        {/* A manager who forgets the password gets a code from the owner. */}
        {typeof session.user.recoveryCodeSaved === 'boolean' ? <Row to="/setup/recovery-code" icon="firstAid" title="Recovery code" detail={session.user.recoveryCodeSaved ? null : 'Not saved yet. You need it if you forget your password.'} testId="more-recovery-code" /> : null}
      </Section>
      {lead || (real && owner.canAny(maySeePos)) ? (
        <Section title={real ? 'POS and restaurant' : 'Restaurant'}>
          {real && owner.canAny(maySeePos) ? <Row to="/setup/pos" icon="plug" title="POS connection" testId="more-integration" /> : null}
          {lead ? <Row to="/setup/restaurant" icon="storefront" title="Restaurant settings" testId="more-settings" /> : null}
        </Section>
      ) : null}
      {owner.canAny(['orders.view', 'audit.view', 'export.run', 'business.manage', ...mayReview]) ? (
        <Section title="Records">
          {owner.can('orders.view') ? <Row to="/days" icon="calendar" title="Daily review" testId="more-daily" /> : null}
          {owner.canAny(mayReview) ? <Row to="/setup/problems" icon="alertCircle" title="Exceptions" testId="more-exceptions" /> : null}
          {owner.can('audit.view') ? <Row to="/setup/audit" icon="records" title="Audit log" testId="more-audit" /> : null}
          {owner.can('export.run') ? <Row to="/setup/export" icon="export" title="Export" testId="more-export" /> : null}
          {owner.canAny(['exceptions.manage', 'business.manage', 'diagnostics.view']) ? <Row to="/setup/recovery" icon="firstAid" title="Recovery" testId="more-recovery" /> : null}
        </Section>
      ) : null}
      <OpenDemoSection runner={runner} />
      {TESTING_TOOLS && real && owner.can('pos.manage') && meta?.developmentControls ? (
        <Section title="Testing tools" footer="Sends synthetic tickets through the same intake path a real POS would use.">
          <Row to="/setup/simulated-pos" icon="hammer" title="Simulated POS" testId="more-simpos" />
        </Section>
      ) : null}
      <Section>
        <Row icon="signOut" tone="critical" title={<span className="tone-critical">Sign out</span>} onClick={() => setLeaving(true)} testId="sign-out" />
      </Section>
      {adding ? <AddLocationSheet onClose={() => setAdding(false)} /> : null}
      {leaving ? (
        <ConfirmSheet
          title="Sign out of Relay on this device?"
          confirm="Sign out"
          act={() => {
            navigate('/', { replace: true });
            void owner.signOut();
          }}
          onClose={() => setLeaving(false)}
        />
      ) : null}
    </Screen>
  );
}

/** Another location of this restaurant. It opens at once, empty, and the first one stays as it is. */
function AddLocationSheet({ onClose }: { onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const messages = useMessages();
  const { place } = owner.state;
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState(place?.location.timezone ?? 'UTC');
  const [cutoff, setCutoff] = useState((place?.location.serviceDayCutoff ?? '04:00').slice(0, 5));
  const wanted = name.trim();
  const submit = async () => {
    const ok = await runner.run('add-location', () => owner.createLocation({ locationName: wanted, timezone, serviceDayCutoff: cutoff }));
    if (ok) {
      messages?.show(`${wanted} is open and ready to set up`, true);
      navigate('/today');
    }
    return ok;
  };
  return (
    <FormSheet title="Add location" confirm="Add and open" disabled={wanted === '' || !/^\d{2}:\d{2}$/.test(cutoff)} runner={runner} submit={submit} onClose={onClose} testId="location-sheet">
      <p className="quiet">A new location of {place?.businessName}. It starts empty, with its own menu, stock, stations, team and devices.</p>
      <Field label="Name">{(id) => <input id={id} autoComplete="off" maxLength={120} placeholder="e.g. Riverside" value={name} onChange={(e) => setName(e.target.value)} data-testid="new-location-name" />}</Field>
      <ZoneField value={timezone} onChange={setTimezone} />
      <Field label="Service day starts at" hint="Orders placed after midnight but before this time count toward the previous day. You can change this later.">
        {(id, describedBy) => <input id={id} type="time" aria-describedby={describedBy} value={cutoff} onChange={(e) => setCutoff(e.target.value.slice(0, 5))} data-testid="new-location-cutoff" />}
      </Field>
    </FormSheet>
  );
}

/** For someone who works in more than one place. */
export function LocationScreen() {
  const owner = useOwner();
  const { session, place } = owner.state;
  const places = session ? placesOf(session) : [];
  const names = [...new Set(places.map((p) => p.businessId))];
  return (
    <Screen title="Switch location" back={toSetup} testId="locations">
      {names.map((businessId) => {
        const here = places.filter((p) => p.businessId === businessId);
        return (
          <Section key={businessId} title={here[0]?.businessName}>
            {here.map((p) => {
              const current = p.location.id === place?.location.id;
              return (
                <Row
                  key={p.location.id}
                  icon={p.demo ? 'mask' : 'storefront'}
                  title={p.location.name}
                  detail={role(p.role)}
                  onClick={() => {
                    owner.choose(p);
                    navigate('/setup');
                  }}
                  trailing={
                    current ? (
                      <span className="tone-info d-current">
                        <Icon name="check" size={20} />
                        <span className="sr-only">Current location</span>
                      </span>
                    ) : null
                  }
                  testId={`location-${here.length > 1 ? p.location.name : p.businessName}`}
                />
              );
            })}
          </Section>
        );
      })}
    </Screen>
  );
}

/** Anyone can change their own PIN. */
export function PinScreen() {
  const owner = useOwner();
  const runner = useActions();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  const formed = pinWellFormed(pin);
  const differs = formed && again !== '' && pin !== again;
  const save = async () => {
    if (!formed || pin !== again) return;
    if (await runner.run('pin', () => owner.command('access.setPin', { pin }))) {
      setPin('');
      setAgain('');
      setSaved(true);
    }
  };
  return (
    <Screen title="My PIN" back={toSetup} runner={runner} testId="pin">
      <form
        className="o-card d-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="New PIN (4 to 8 digits)" hint="Your PIN unlocks shared kitchen devices as you. Don’t share it.">
          {(id, describedBy) => (
            <input
              id={id}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              aria-describedby={describedBy}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                setSaved(false);
              }}
              data-testid="pin-field"
            />
          )}
        </Field>
        {/* Typed twice: a PIN is hidden as it is entered, and a slip would lock its owner out. */}
        <Field label="New PIN again" error={differs ? 'The two PINs don’t match.' : null}>
          {(id, describedBy) => <input id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} aria-invalid={differs || undefined} value={again} onChange={(e) => setAgain(e.target.value)} data-testid="pin-again" />}
        </Field>
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!formed || pin !== again || runner.isPending('pin')} aria-busy={runner.isPending('pin') || undefined} data-testid="pin-save">
            <span>Save PIN</span>
          </button>
          <p role="status">
            {saved ? (
              <span className="o-good" data-testid="pin-saved">
                <Icon name="done" /> PIN saved. Use it from now on.
              </span>
            ) : null}
          </p>
        </div>
      </form>
    </Screen>
  );
}

/** Changes the password this person signs in with. Their other sign-ins end; this one stays. */
export function PasswordScreen() {
  const owner = useOwner();
  const runner = useActions();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const least = owner.state.meta?.minimumPasswordLength ?? 10;
  const differs = again !== '' && next.length >= least && next !== again;
  const ready = current !== '' && next.length >= least && next === again;
  const save = async () => {
    if (!ready) return;
    const changed = await runner.run('password', async () => {
      setCode(await owner.changePassword(current, next));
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
  return (
    <Screen title="Change password" back={toSetup} runner={runner} testId="password">
      <form
        className="o-card d-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Secret label="Current password" complete="current-password" value={current} onChange={typed(setCurrent)} testId="password-current" />
        <Secret label="New password" complete="new-password" hint={`At least ${least} characters. You’ll be signed out everywhere else you used the old one.`} value={next} onChange={typed(setNext)} testId="password-new" />
        {/* Typed twice, as the PIN is: an owner who mistypes it has nobody to ask for a code. */}
        <Secret label="New password again" complete="new-password" error={differs ? 'The two passwords don’t match.' : null} value={again} onChange={typed(setAgain)} testId="password-again" />
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!ready || runner.isPending('password')} aria-busy={runner.isPending('password') || undefined} data-testid="password-save">
            {runner.isPending('password') ? <span className="spinner" aria-hidden="true" /> : null}
            <span>Change password</span>
          </button>
          <p role="status">
            {saved ? (
              <span className="o-good" data-testid="password-saved">
                <Icon name="done" /> Password changed. Use the new one from now on.
              </span>
            ) : null}
          </p>
        </div>
      </form>
      {code ? <RecoveryCodeSheet explanation="Your password changed, so your old recovery code no longer works. Write this one down and keep it somewhere safe." code={code} onDone={() => setCode(null)} /> : null}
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
  return <OneTimeCodeSheet title="Save your recovery code" explanation={explanation} code={code} done="I saved it" onDone={done} />;
}

/** The owner's way back in without the password. Making a code takes the password: an open screen is not enough. */
export function RecoveryCodeScreen() {
  const owner = useOwner();
  const runner = useActions();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const user = owner.state.session?.user;
  // One that nobody said was written down may never have been seen.
  const made = user?.recoveryCodeSaved ? (user.recoveryCodeCreatedAt ?? null) : null;
  // The person counts, not the restaurant on screen: an owner may also manage somebody else's.
  const { place } = owner.state;
  if (!place || typeof user?.recoveryCodeSaved !== 'boolean') {
    return (
      <Screen title="Recovery code" back={toSetup}>
        <div className="o-card">
          <Empty title="Recovery codes are for owners" icon="lock">If you forget your password, ask the owner for a password code.</Empty>
        </div>
      </Screen>
    );
  }
  const make = () =>
    void runner.run('recovery-code', async () => {
      setCode(await owner.createRecoveryCode(password));
      setPassword('');
    });
  return (
    <Screen title="Recovery code" back={toSetup} runner={runner} testId="recovery-code">
      <form
        className="o-card d-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (password) make();
        }}
      >
        <p data-testid="recovery-code-made">{made ? `You made your recovery code on ${dateTime(made, place.location.timezone)}.` : 'You don’t have a saved recovery code.'}</p>
        <p className="quiet">If you forget your password, this code and your email get you back in. {made ? 'If you lost it, make a new one: the old one stops working.' : 'Keep it somewhere safe, away from this device.'}</p>
        <Secret label="Your password" complete="current-password" value={password} onChange={setPassword} testId="recovery-code-password" />
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!password || runner.isPending('recovery-code')} aria-busy={runner.isPending('recovery-code') || undefined} data-testid="recovery-code-make">
            {runner.isPending('recovery-code') ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{made ? 'Make a new code' : 'Make a recovery code'}</span>
          </button>
        </div>
      </form>
      {code ? <RecoveryCodeSheet explanation="Write it down and keep it somewhere safe. It works once, together with your email." code={code} onDone={() => setCode(null)} /> : null}
    </Screen>
  );
}

function Secret({ label, complete, hint, error = null, value, onChange, testId }: { label: string; complete: 'current-password' | 'new-password'; hint?: string; error?: string | null; value: string; onChange: (text: string) => void; testId: string }) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => <input id={id} type="password" autoComplete={complete} maxLength={200} aria-describedby={describedBy} aria-invalid={error ? true : undefined} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />}
    </Field>
  );
}

interface Settings {
  name: string;
  timezone: string;
  serviceDayCutoff: string;
  targetTicketMinutes: number;
}

export function RestaurantScreen() {
  const owner = useOwner();
  const runner = useActions();
  const { place, meta, session } = owner.state;
  /** What the server holds, as last loaded or saved. "Saved" is shown only while the form matches it. */
  const [stored, setStored] = useState<Settings>(() => ({
    name: place?.location.name ?? '',
    timezone: place?.location.timezone ?? 'UTC',
    serviceDayCutoff: (place?.location.serviceDayCutoff ?? '04:00').slice(0, 5),
    targetTicketMinutes: place?.location.targetTicketMinutes ?? defaultTargetMinutes,
  }));
  const [form, setForm] = useState(stored);
  const [savedOnce, setSavedOnce] = useState(false);
  const sending: Settings = { ...form, name: form.name.trim() };
  const changed = (Object.keys(stored) as (keyof Settings)[]).some((key) => sending[key] !== stored[key]);
  const valid = sending.name !== '' && /^\d{2}:\d{2}$/.test(sending.serviceDayCutoff);
  const patch = (next: Partial<Settings>) => setForm((before) => ({ ...before, ...next }));
  const minutes = form.targetTicketMinutes;
  const save = async () => {
    if (!valid || !changed) return;
    if (await runner.run('save', () => owner.command('config.updateLocation', { ...sending }))) {
      setStored(sending);
      setSavedOnce(true);
      try {
        await owner.loadSession();
      } catch {
        // The settings are saved; the name beside the tabs catches up with the next reload.
      }
    }
  };
  const back = useBackToSetup();
  if (!owner.canAny(mayLeadSetup)) return <NoAccess title="Restaurant settings" />;
  return (
    <Screen title="Restaurant settings" back={back} runner={runner} testId="restaurant">
      <form
        className="d-form-plain"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="o-card d-form">
          <Field label="Name">{(id) => <input id={id} autoComplete="off" maxLength={80} value={form.name} onChange={(e) => patch({ name: e.target.value })} data-testid="location-name" />}</Field>
          <ZoneField value={form.timezone} onChange={(timezone) => patch({ timezone })} />
          <Field label="Service day starts at" hint="Orders placed after midnight but before this time count toward the previous day.">
            {(id, describedBy) => <input id={id} type="time" aria-describedby={describedBy} value={form.serviceDayCutoff} onChange={(e) => patch({ serviceDayCutoff: e.target.value.slice(0, 5) })} data-testid="cutoff" />}
          </Field>
        </div>
        <div className="o-card d-form">
          <div className="d-target">
            <span id="target-label" className="o-row-title">
              Target time per order
            </span>
            <Stepper value={minutes} min={1} max={120} unit="min" label="Target time per order, in minutes" onChange={(targetTicketMinutes) => patch({ targetTicketMinutes })} testId="target" />
          </div>
          <p className="o-note">From when an order reaches the kitchen until it is handed off. An order that takes longer counts as late on Today, and its clock in the kitchen changes colour at this time.</p>
        </div>
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!valid || !changed || runner.isPending('save')} aria-busy={runner.isPending('save') || undefined} data-testid="save-settings">
            <span>Save</span>
          </button>
          {/* Gone again as soon as anything is edited, so it never claims unsaved changes are saved. */}
          <p role="status">
            {changed ? (
              <span className="quiet" data-testid="settings-unsaved">
                <Icon name="pencil" /> Changes not saved yet
              </span>
            ) : savedOnce ? (
              <span className="o-good" data-testid="settings-saved">
                <Icon name="done" /> Saved
              </span>
            ) : null}
          </p>
        </div>
      </form>
      <Section title="About this build">
        <Fact label="Environment" value={meta?.environment.label ?? dash} />
        <Fact label="POS provider" value={meta?.provider.label ?? dash} />
        <Fact label="Data" value={session?.environment.synthetic ? 'Synthetic test data' : 'Live'} />
      </Section>
    </Screen>
  );
}

/** A whole number with a button on either side. A far one can be typed. */
export function Stepper({ value, min, max, unit, label, onChange, testId }: { value: number; min: number; max: number; unit?: string; label: string; onChange: (next: number) => void; testId: string }) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  /** What is being typed, which may be empty or half a number; the value itself is always in range. */
  const [typing, setTyping] = useState<string | null>(null);
  return (
    // biome-ignore lint/a11y/useSemanticElements: one number and its two buttons, named together
    <div className="d-stepper" role="group" aria-label={label}>
      <button type="button" className="d-step" aria-label="Less" disabled={value <= min} onClick={() => onChange(clamp(value - 1))} data-testid={`${testId}-less`}>
        <Icon name="minus" />
      </button>
      <label>
        <span className="sr-only">{label}</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={typing ?? value}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
            setTyping(digits);
            const n = Number(digits);
            if (digits && n >= min && n <= max) onChange(n);
          }}
          onBlur={() => setTyping(null)}
          data-testid={testId}
        />
        {unit ? <span aria-hidden="true">{unit}</span> : null}
      </label>
      <button type="button" className="d-step" aria-label="More" disabled={value >= max} onClick={() => onChange(clamp(value + 1))} data-testid={`${testId}-more`}>
        <Icon name="plus" />
      </button>
    </div>
  );
}

export function NoAccess({ title }: { title: string }) {
  return (
    <Screen title={title} back={toSetup}>
      <div className="o-card o-empty" data-testid="refused">
        <span className="empty-mark">
          <Icon name="lock" size={34} />
        </span>
        <h2>No access</h2>
        <p>Your role doesn’t include this.</p>
        <ActionButton title="Go to Setup" kind="plain" onClick={() => navigate('/setup')} />
      </div>
    </Screen>
  );
}
