// Naming a restaurant and its first location: the form of a new account, and of someone who has
// only looked around the demo restaurant so far.
import { useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { ZoneField } from './day/parts.tsx';
import { browserZone } from './day/words.ts';
import { Field } from './kit.tsx';

export function useRestaurantForm() {
  const [businessName, setBusinessName] = useState('');
  const [locationName, setLocationName] = useState('');
  const [timezone, setTimezone] = useState(browserZone);
  const [cutoff, setCutoff] = useState('04:00');
  const fields = { business: useRef<HTMLInputElement>(null), location: useRef<HTMLInputElement>(null), cutoff: useRef<HTMLInputElement>(null) };
  return {
    businessName,
    setBusinessName,
    locationName,
    setLocationName,
    timezone,
    setTimezone,
    cutoff,
    setCutoff,
    fields,
    /** Whether it can be sent. If not, the keyboard goes to what is missing: a gray button would not say which. */
    complete: (): boolean => {
      const missing = businessName.trim() === '' ? fields.business : locationName.trim() === '' ? fields.location : /^\d{2}:\d{2}/.test(cutoff) ? null : fields.cutoff;
      missing?.current?.focus();
      return missing === null;
    },
    /** Something would be lost by leaving. */
    started: businessName !== '' || locationName !== '',
    names: { businessName: businessName.trim(), locationName: locationName.trim(), timezone, serviceDayCutoff: cutoff.slice(0, 5) },
  };
}

export function RestaurantFields({ form }: { form: ReturnType<typeof useRestaurantForm> }) {
  return (
    <>
      <Field label={t('Restaurant name')}>{(id) => <input ref={form.fields.business} id={id} aria-required="true" autoComplete="organization" maxLength={80} value={form.businessName} onChange={(e) => form.setBusinessName(e.target.value)} data-testid="business-name" />}</Field>
      <Field label={t('First location')}>
        {(id) => <input ref={form.fields.location} id={id} aria-required="true" autoComplete="off" maxLength={80} placeholder={t('e.g. Main kitchen')} value={form.locationName} onChange={(e) => form.setLocationName(e.target.value)} data-testid="location-name" />}
      </Field>
      <ZoneField value={form.timezone} onChange={form.setTimezone} />
      <Field label={t('Service day starts at')} hint={t('Earlier orders count toward the day before.')}>
        {(id, describedBy) => <input ref={form.fields.cutoff} id={id} type="time" aria-describedby={describedBy} value={form.cutoff} onChange={(e) => form.setCutoff(e.target.value)} data-testid="cutoff" />}
      </Field>
    </>
  );
}
