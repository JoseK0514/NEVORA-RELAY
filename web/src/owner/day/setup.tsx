// The Setup tab: what is arranged once and then left alone, and the person's own way out.
import { useState } from 'react';
import { t } from '../../i18n.ts';
import { role } from '../../format.ts';
import { defaultTargetMinutes } from '../../kitchen.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { DemoSection, OpenDemoSection } from '../demo.tsx';
import { AccountRows } from './account.tsx';
import { useMessages } from '../../ui/messages.tsx';
import { ConfirmSheet, Field, FormSheet, Row, Screen, Section, useActions, useOwner } from '../kit.tsx';
import { placesOf } from '../model.ts';
import { navigate } from '../router.tsx';
import { toSetup, useBackToSetup } from '../setup.ts';
import { Fact, ZoneField } from './parts.tsx';
import { mayLeadSetup, mayReview, maySeePos } from './today.tsx';
import { dash, join, pinWellFormed, providerName } from './words.ts';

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
    <Screen title={t('Setup')} runner={runner} testId="setup">
      <Section>
        <div className="o-row d-who">
          <span className="o-words">
            <strong>{place.businessName}</strong>
            <span className="o-row-detail">{join([place.location.name, session.user.displayName, role(place.role)])}</span>
            {meta ? <span className="o-row-detail">{meta.environment.label}</span> : null}
          </span>
        </div>
        {several ? <Row to="/setup/location" icon="swap" title={t('Switch location')} testId="more-switch" /> : null}
        {lead && real ? <Row to="/setup/checklist" icon="checklist" title={t('Setup checklist')} testId="more-setup" /> : null}
        {/* The demo has one location, and only an owner may add to a real restaurant. */}
        {real && place.role === 'owner' ? <Row icon="plus" title={t('Add location')} onClick={() => setAdding(true)} testId="add-location" /> : null}
      </Section>
      <DemoSection runner={runner} full />
      {/* A section is shown only when this person can open something in it. */}
      {owner.canAny(['recipes.manage', 'config.manage', 'pos.manage']) ? (
        <Section title={t('Menu and stations')}>
          <Row to="/setup/menu" icon="routing" title={t('Menu and routing')} testId="more-menu" />
          <Row to="/setup/categories" icon="category" title={t('Routing by category')} testId="more-categories" />
          <Row to="/setup/stations" icon="grid" title={t('Stations')} testId="more-stations" />
          {/* Recipes live with the stock they use. They stay here for someone without the Inventory tab. */}
          {owner.can('inventory.view') ? null : <Row to="/setup/recipes" icon="book" title={t('Recipes')} testId="more-recipes" />}
        </Section>
      ) : null}
      {owner.canAny(['team.manage', 'team.kitchen', 'devices.manage']) ? (
        <Section title={t('Team and devices')}>
          {owner.canAny(['team.manage', 'team.kitchen']) ? <Row to="/setup/team" icon="people" title={t('Team')} testId="more-team" /> : null}
          {owner.can('devices.manage') ? <Row to="/setup/devices" icon="tablet" title={t('Devices')} testId="more-devices" /> : null}
        </Section>
      ) : null}
      <AccountRows />
      {lead || (real && owner.canAny(maySeePos)) ? (
        <Section title={real ? t('POS and restaurant') : t('Restaurant')}>
          {real && owner.canAny(maySeePos) ? <Row to="/setup/pos" icon="plug" title={t('POS connection')} testId="more-integration" /> : null}
          {lead ? <Row to="/setup/restaurant" icon="storefront" title={t('Restaurant settings')} testId="more-settings" /> : null}
        </Section>
      ) : null}
      {owner.canAny(['orders.view', 'audit.view', 'export.run', 'business.manage', ...mayReview]) ? (
        <Section title={t('Records')}>
          {owner.can('orders.view') ? <Row to="/days" icon="calendar" title={t('Daily review')} testId="more-daily" /> : null}
          {owner.canAny(mayReview) ? <Row to="/setup/problems" icon="alertCircle" title={t('Exceptions')} testId="more-exceptions" /> : null}
          {owner.can('audit.view') ? <Row to="/setup/audit" icon="records" title={t('Audit log')} testId="more-audit" /> : null}
          {owner.can('export.run') ? <Row to="/setup/export" icon="export" title={t('Export')} testId="more-export" /> : null}
          {owner.canAny(['exceptions.manage', 'business.manage', 'diagnostics.view']) ? <Row to="/setup/recovery" icon="firstAid" title={t('Recovery')} testId="more-recovery" /> : null}
        </Section>
      ) : null}
      <OpenDemoSection runner={runner} />
      {TESTING_TOOLS && real && owner.can('pos.manage') && meta?.developmentControls ? (
        <Section title={t('Testing tools')} footer={t('Sends synthetic tickets through the same intake path a real POS would use.')}>
          <Row to="/setup/simulated-pos" icon="hammer" title={t('Simulated POS')} testId="more-simpos" />
        </Section>
      ) : null}
      <Section>
        <Row icon="signOut" tone="critical" title={<span className="tone-critical">{t('Sign out')}</span>} onClick={() => setLeaving(true)} testId="sign-out" />
      </Section>
      {adding ? <AddLocationSheet onClose={() => setAdding(false)} /> : null}
      {leaving ? (
        <ConfirmSheet
          title={t('Sign out of Relay on this device?')}
          confirm={t('Sign out')}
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
      messages?.show(t('%@ is open and ready to set up', wanted), true);
      navigate('/today');
    }
    return ok;
  };
  return (
    <FormSheet title={t('Add location')} confirm={t('Add and open')} disabled={wanted === '' || !/^\d{2}:\d{2}$/.test(cutoff)} runner={runner} submit={submit} onClose={onClose} testId="location-sheet">
      <p className="quiet">{t('A new location of %@. It starts empty, with its own menu, stock, stations, team and devices.', place?.businessName ?? '')}</p>
      <Field label={t('Name')}>{(id) => <input id={id} autoComplete="off" maxLength={120} placeholder={t('e.g. Riverside')} value={name} onChange={(e) => setName(e.target.value)} data-testid="new-location-name" />}</Field>
      <ZoneField value={timezone} onChange={setTimezone} />
      <Field label={t('Service day starts at')} hint={t('Orders placed after midnight but before this time count toward the previous day. You can change this later.')}>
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
    <Screen title={t('Switch location')} back={toSetup} testId="locations">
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
                        <span className="sr-only">{t('Current location')}</span>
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
    <Screen title={t('My PIN')} back={toSetup} runner={runner} testId="pin">
      <form
        className="o-card d-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label={t('New PIN (4 to 8 digits)')} hint={t('Your PIN unlocks shared kitchen devices as you. Don’t share it.')}>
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
        <Field label={t('New PIN again')} error={differs ? t('The two PINs don’t match.') : null}>
          {(id, describedBy) => <input id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} aria-invalid={differs || undefined} value={again} onChange={(e) => setAgain(e.target.value)} data-testid="pin-again" />}
        </Field>
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!formed || pin !== again || runner.isPending('pin')} aria-busy={runner.isPending('pin') || undefined} data-testid="pin-save">
            <span>{t('Save PIN')}</span>
          </button>
          <p role="status">
            {saved ? (
              <span className="o-good" data-testid="pin-saved">
                <Icon name="done" /> {t('PIN saved. Use it from now on.')}
              </span>
            ) : null}
          </p>
        </div>
      </form>
    </Screen>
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
  if (!owner.canAny(mayLeadSetup)) return <NoAccess title={t('Restaurant settings')} />;
  return (
    <Screen title={t('Restaurant settings')} back={back} runner={runner} testId="restaurant">
      <form
        className="d-form-plain"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="o-card d-form">
          <Field label={t('Name')}>{(id) => <input id={id} autoComplete="off" maxLength={80} value={form.name} onChange={(e) => patch({ name: e.target.value })} data-testid="location-name" />}</Field>
          <ZoneField value={form.timezone} onChange={(timezone) => patch({ timezone })} />
          <Field label={t('Service day starts at')} hint={t('Orders placed after midnight but before this time count toward the previous day.')}>
            {(id, describedBy) => <input id={id} type="time" aria-describedby={describedBy} value={form.serviceDayCutoff} onChange={(e) => patch({ serviceDayCutoff: e.target.value.slice(0, 5) })} data-testid="cutoff" />}
          </Field>
        </div>
        <div className="o-card d-form">
          <div className="d-target">
            <span id="target-label" className="o-row-title">
              {t('Target time per order')}
            </span>
            <Stepper value={minutes} min={1} max={120} unit={t('min')} label={t('Target time per order, in minutes')} onChange={(targetTicketMinutes) => patch({ targetTicketMinutes })} testId="target" />
          </div>
          <p className="o-note">{t('From when an order reaches the kitchen until it is handed off. An order that takes longer counts as late on Today, and its clock in the kitchen changes colour at this time.')}</p>
        </div>
        <div className="d-save">
          <button type="submit" className="button button-action" disabled={!valid || !changed || runner.isPending('save')} aria-busy={runner.isPending('save') || undefined} data-testid="save-settings">
            <span>{t('Save')}</span>
          </button>
          {/* Gone again as soon as anything is edited, so it never claims unsaved changes are saved. */}
          <p role="status">
            {changed ? (
              <span className="quiet" data-testid="settings-unsaved">
                <Icon name="pencil" /> {t('Changes not saved yet')}
              </span>
            ) : savedOnce ? (
              <span className="o-good" data-testid="settings-saved">
                <Icon name="done" /> {t('Saved')}
              </span>
            ) : null}
          </p>
        </div>
      </form>
      <Section title={t('About this build')}>
        <Fact label={t('Environment')} value={meta?.environment.label ?? dash} />
        <Fact label={t('POS provider')} value={meta ? providerName(meta.provider.label) : dash} />
        <Fact label={t('Data')} value={session?.environment.synthetic ? t('Synthetic test data') : t('Live')} />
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
      <button type="button" className="d-step" aria-label={t('Less')} disabled={value <= min} onClick={() => onChange(clamp(value - 1))} data-testid={`${testId}-less`}>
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
      <button type="button" className="d-step" aria-label={t('More')} disabled={value >= max} onClick={() => onChange(clamp(value + 1))} data-testid={`${testId}-more`}>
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
        <h2>{t('No access')}</h2>
        <p>{t('Your role doesn’t include this.')}</p>
        <ActionButton title={t('Go to Setup')} kind="plain" onClick={() => navigate('/setup')} />
      </div>
    </Screen>
  );
}
