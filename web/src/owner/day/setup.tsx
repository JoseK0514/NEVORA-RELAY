// The Setup tab: what is arranged once and then left alone, and the person's own way out.
import { useState } from 'react';
import { t } from '../../i18n.ts';
import { role } from '../../format.ts';
import { defaultTargetMinutes } from '../../kitchen.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { DemoSection, OpenDemoSection } from '../demo.tsx';
import { useMessages } from '../../ui/messages.tsx';
import { Field, FormSheet, Row, Screen, Section, useActions, useOwner } from '../kit.tsx';
import { type OwnerModel, placesOf } from '../model.ts';
import { navigate } from '../router.tsx';
import { toAccount, toSetup, useBackToSetup } from '../setup.ts';
import { SaveRow, ZoneField } from './parts.tsx';
import { mayLeadSetup, mayReview, maySeePos, mayUseKitchen } from './attention.ts';
import { join, pinWellFormed } from './words.ts';

/** What is arranged once and then left alone, in five rows. Each says what is behind it. */
export function SetupScreen() {
  const owner = useOwner();
  const { place, session } = owner.state;
  const runner = useActions();
  if (!place || !session) return null;
  const several = placesOf(session).length > 1;
  // The practice kitchen has no POS to connect.
  const pos = !place.demo && owner.canAny(maySeePos);
  const unsaved = session.user.recoveryCodeSaved === false;
  const who = join([place.location.name, session.user.displayName, role(place.role)]);
  return (
    <Screen title={t('Setup')} runner={runner} testId="setup">
      <Section testId="setup-place">
        {several ? (
          <Row
            to="/setup/location"
            title={place.businessName}
            detail={
              <>
                {who}
                <span className="d-do">{t('Switch location')}</span>
              </>
            }
            testId="more-switch"
          />
        ) : (
          <Row title={place.businessName} detail={who} />
        )}
      </Section>
      <DemoSection runner={runner} full />
      <Section>
        {/* A row is shown only when this person can open something behind it. */}
        {owner.canAny(['recipes.manage', 'config.manage', 'pos.manage']) ? <Row to="/menu" icon="book" title={t('Menu')} detail={t('Dishes, their stations and recipes')} testId="more-menu" /> : null}
        {owner.canAny(mayOpenTeam) ? <Row to="/setup/team" icon="people" title={t('Team and devices')} detail={t('People, PINs and kitchen screens')} testId="more-team" /> : null}
        {owner.canAny(mayLeadSetup) ? (
          <Row to="/setup/restaurant" icon="storefront" title={t('Restaurant')} detail={pos ? t('Name, time zone, late tickets and POS') : t('Name, time zone and late tickets')} testId="more-settings" />
        ) : pos ? (
          <Row to="/setup/pos" icon="plug" title={t('POS connection')} detail={t('Where tickets come from')} testId="more-integration" />
        ) : null}
        <Row to="/setup/account" icon="person" title={t('My account')} detail={unsaved ? <span className="tone-warning">{t('Your recovery code isn’t saved yet.')}</span> : t('Email, password, PIN and sign out')} testId="my-account" />
        {hasMore(owner) ? <Row to="/setup/more" icon="dots" title={t('More')} detail={moreHolds(owner)} testId="more-more" /> : null}
      </Section>
    </Screen>
  );
}

const mayOpenTeam = ['team.manage', 'team.kitchen', 'devices.manage'];
const mayRecover = ['exceptions.manage', 'business.manage', 'diagnostics.view'];

/** Someone without a Kitchen tab still reads how the stations are doing. */
const seesStationsOnly = ({ can, canAny }: OwnerModel): boolean => !canAny(mayUseKitchen) && can('orders.view');
const hasMore = (owner: OwnerModel): boolean => owner.canAny([...mayLeadSetup, ...mayReview, 'audit.view', 'export.run', 'team.manage']) || seesStationsOnly(owner);

/** What this person finds under More, for the row that opens it. */
function moreHolds({ canAny, state }: OwnerModel): string {
  const records = canAny(['audit.view', 'export.run']);
  if (!state.place?.demo && canAny(mayLeadSetup)) return canAny(mayReview) && records ? t('Setup checklist, problems and records') : t('Setup checklist');
  if (canAny(mayReview)) return records ? t('Problems and records') : t('Problems');
  return records ? t('Records') : canAny(['team.manage']) ? t('Support access') : t('Right now');
}

/** What is needed now and then: the checklist, what went wrong, and the records kept of everything. */
export function MoreScreen() {
  const owner = useOwner();
  const runner = useActions();
  const { place, meta } = owner.state;
  // The practice kitchen arrives ready.
  const real = !place?.demo;
  if (!hasMore(owner)) return <NoAccess title={t('More')} />;
  const list = [
    real && owner.canAny(mayLeadSetup) ? <Row key="setup" to="/setup/checklist" icon="checklist" title={t('Setup checklist')} testId="more-setup" /> : null,
    owner.canAny(mayReview) ? <Row key="problems" to="/setup/problems" icon="alertCircle" title={t('Problems')} testId="more-exceptions" /> : null,
    seesStationsOnly(owner) ? <Row key="now" to="/overview" icon="grid" title={t('Right now')} testId="more-now" /> : null,
    owner.canAny(mayRecover) ? <Row key="recovery" to="/setup/recovery" icon="firstAid" title={t('Backup recovery')} testId="more-recovery" /> : null,
  ].filter(Boolean);
  return (
    <Screen title={t('More')} back={toSetup} runner={runner} testId="more">
      {list.length > 0 ? <Section>{list}</Section> : null}
      {owner.canAny(['audit.view', 'export.run']) ? (
        <Section title={t('Records')}>
          {owner.can('audit.view') ? <Row to="/setup/audit" icon="records" title={t('Audit log')} testId="more-audit" /> : null}
          {owner.can('export.run') ? <Row to="/setup/export" icon="export" title={t('Export')} testId="more-export" /> : null}
        </Section>
      ) : null}
      {real && owner.can('team.manage') ? (
        <Section>
          <Row to="/setup/support" icon="shield" title={t('Support access')} testId="more-support" />
        </Section>
      ) : null}
      <OpenDemoSection runner={runner} />
      {TESTING_TOOLS && real && owner.can('pos.manage') && meta?.developmentControls ? (
        <Section title={t('Testing tools')}>
          <Row to="/setup/simulated-pos" icon="hammer" title={t('Practice POS')} testId="more-simpos" />
        </Section>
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
      <p className="quiet">{t('A new location of %@. It starts empty.', place?.businessName ?? '')}</p>
      <Field label={t('Name')}>{(id) => <input id={id} autoComplete="off" maxLength={120} placeholder={t('e.g. Riverside')} value={name} onChange={(e) => setName(e.target.value)} data-testid="new-location-name" />}</Field>
      <ZoneField value={timezone} onChange={setTimezone} />
      <Field label={t('Service day starts at')} hint={t('Earlier orders count toward the day before.')}>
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
                  icon={p.demo ? 'flame' : 'storefront'}
                  title={p.location.name}
                  detail={role(p.role)}
                  onClick={() => navigate('/setup', { first: () => owner.choose(p) })}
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
    <Screen title={t('My PIN')} back={toAccount} runner={runner} testId="pin">
      <form
        className="d-form-plain"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="o-card d-form">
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
          <Field label={t('New PIN again')} hint={t('Type the same PIN once more.')} error={differs ? t('The two PINs don’t match.') : null}>
            {(id, describedBy) => <input id={id} type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-describedby={describedBy} aria-invalid={differs || undefined} value={again} onChange={(e) => setAgain(e.target.value)} data-testid="pin-again" />}
          </Field>
        </div>
        <SaveRow pending={runner.isPending('pin')} disabled={!formed || pin !== again} testId="pin-save">
          {saved ? (
            <span className="o-good" data-testid="pin-saved">
              <Icon name="done" /> <span>{t('PIN saved. Use it from now on.')}</span>
            </span>
          ) : null}
        </SaveRow>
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
  const { place } = owner.state;
  /** What the server holds, as last loaded or saved. "Saved" is shown only while the form matches it. */
  const [stored, setStored] = useState<Settings>(() => ({
    name: place?.location.name ?? '',
    timezone: place?.location.timezone ?? 'UTC',
    serviceDayCutoff: (place?.location.serviceDayCutoff ?? '04:00').slice(0, 5),
    targetTicketMinutes: place?.location.targetTicketMinutes ?? defaultTargetMinutes,
  }));
  const [form, setForm] = useState(stored);
  const [savedOnce, setSavedOnce] = useState(false);
  const [adding, setAdding] = useState(false);
  // The practice kitchen has one location and no POS, and only an owner may add to a real restaurant.
  const pos = !place?.demo && owner.canAny(maySeePos);
  const adds = !place?.demo && place?.role === 'owner';
  const sending: Settings = { ...form, name: form.name.trim() };
  const edited = (Object.keys(stored) as (keyof Settings)[]).filter((key) => sending[key] !== stored[key]);
  const changed = edited.length > 0;
  const valid = sending.name !== '' && /^\d{2}:\d{2}$/.test(sending.serviceDayCutoff);
  const patch = (next: Partial<Settings>) => setForm((before) => ({ ...before, ...next }));
  const minutes = form.targetTicketMinutes;
  const save = async () => {
    if (!valid || !changed) return;
    // Only what was edited: the practice kitchen's name on screen is not the one the server keeps.
    if (await runner.run('save', () => owner.command('config.updateLocation', Object.fromEntries(edited.map((key) => [key, sending[key]]))))) {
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
  if (!owner.canAny(mayLeadSetup)) return <NoAccess title={t('Restaurant')} />;
  return (
    <Screen title={t('Restaurant')} back={back} runner={runner} testId="restaurant">
      <form
        className="d-form-plain"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="o-card d-form">
          <Field label={t('Location name')}>{(id) => <input id={id} autoComplete="off" maxLength={80} value={form.name} onChange={(e) => patch({ name: e.target.value })} data-testid="location-name" />}</Field>
          <ZoneField value={form.timezone} onChange={(timezone) => patch({ timezone })} />
          <Field label={t('Service day starts at')} hint={t('Earlier orders count toward the day before.')}>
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
          <p className="o-note">{t('An order that takes longer counts as late.')}</p>
        </div>
        {/* What it says goes again as soon as anything is edited, so it never claims unsaved changes are saved. */}
        <SaveRow pending={runner.isPending('save')} disabled={!valid || !changed} testId="save-settings">
          {changed ? (
            <span className="quiet" data-testid="settings-unsaved">
              <Icon name="pencil" /> <span>{t('Changes not saved yet')}</span>
            </span>
          ) : savedOnce ? (
            <span className="o-good" data-testid="settings-saved">
              <Icon name="done" /> <span>{t('Saved')}</span>
            </span>
          ) : null}
        </SaveRow>
      </form>
      {pos || adds ? (
        <Section>
          {pos ? <Row to="/setup/pos" icon="plug" title={t('POS connection')} testId="more-integration" /> : null}
          {adds ? <Row icon="plus" title={t('Add location')} onClick={() => setAdding(true)} testId="add-location" /> : null}
        </Section>
      ) : null}
      {adding ? <AddLocationSheet onClose={() => setAdding(false)} /> : null}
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
