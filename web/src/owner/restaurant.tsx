// Naming a restaurant and its first location: the form of a new account, and of someone who has
// only looked around the demo restaurant so far.
import { useState } from 'react';
import { t } from '../i18n.ts';
import { ZoneField } from './day/parts.tsx';
import { browserZone } from './day/words.ts';
import { Field } from './kit.tsx';

export function useRestaurantForm() {
  const [businessName, setBusinessName] = useState('');
  const [locationName, setLocationName] = useState('');
  const [timezone, setTimezone] = useState(browserZone);
  const [cutoff, setCutoff] = useState('04:00');
  return {
    businessName,
    setBusinessName,
    locationName,
    setLocationName,
    timezone,
    setTimezone,
    cutoff,
    setCutoff,
    valid: businessName.trim() !== '' && locationName.trim() !== '' && /^\d{2}:\d{2}/.test(cutoff),
    /** Something would be lost by leaving. */
    started: businessName !== '' || locationName !== '',
    names: { businessName: businessName.trim(), locationName: locationName.trim(), timezone, serviceDayCutoff: cutoff.slice(0, 5) },
  };
}

export function RestaurantFields({ form }: { form: ReturnType<typeof useRestaurantForm> }) {
  return (
    <>
      <Field label={t('Business name')}>{(id) => <input id={id} autoComplete="organization" maxLength={80} value={form.businessName} onChange={(e) => form.setBusinessName(e.target.value)} data-testid="business-name" />}</Field>
      <Field label={t('First location')}>
        {(id) => <input id={id} autoComplete="off" maxLength={80} placeholder={t('e.g. Main kitchen')} value={form.locationName} onChange={(e) => form.setLocationName(e.target.value)} data-testid="location-name" />}
      </Field>
      <ZoneField value={form.timezone} onChange={form.setTimezone} />
      <Field label={t('Service day starts at')} hint={t('Orders placed after midnight but before this time count toward the previous day. You can change both later.')}>
        {(id, describedBy) => <input id={id} type="time" aria-describedby={describedBy} value={form.cutoff} onChange={(e) => form.setCutoff(e.target.value)} data-testid="cutoff" />}
      </Field>
    </>
  );
}
