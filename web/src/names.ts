// What a restaurant is called on screen. The server gives the practice kitchen names of its own,
// which say how it was made and not what it is: here it goes by plain ones, the same as on the
// iPhone and the iPad. A name somebody typed is never touched.
import { t } from './i18n.ts';
import type { DeviceContext, SessionOverview } from './types.ts';

const MADE_AS = { business: 'Demo restaurant', location: 'Sample kitchen' };

const businessNamed = (name: string): string => (name === MADE_AS.business ? t('Relay Kitchen') : name);
const locationNamed = (name: string): string => (name === MADE_AS.location ? t('Main kitchen') : name);

export const sessionNamed = (session: SessionOverview): SessionOverview => ({
  ...session,
  businesses: session.businesses.map((b) => (b.demo === true ? { ...b, name: businessNamed(b.name), locations: b.locations.map((l) => ({ ...l, name: locationNamed(l.name) })) } : b)),
});

/** A paired screen is not told what kind of restaurant it is in: both names together say it. */
export const deviceNamed = (context: DeviceContext): DeviceContext =>
  context.businessName === MADE_AS.business ? { ...context, businessName: businessNamed(context.businessName), locationName: locationNamed(context.locationName) } : context;

/** For whom an order is, where the practice kitchen names nobody in particular. */
export const guestNamed = (name: string): string => (name === 'Sample guest' ? 'Maria' : name === 'Sample driver' ? 'Luis' : name);

/** The POS that Relay brings along has gone by two names on the server. */
export const posNamed = (name: string): string => (name === 'Simulated POS' || name === 'Practice POS' ? t('Practice POS') : name);

/** What the server says about the POS. A sentence that names the one Relay brings along is about its insides: what matters is that it did not answer. */
export const posSaid = (sentence: string): string => (/simulat|simulad|synthetic|sint[eé]tic|sample|demo/i.test(sentence) ? t('The POS could not be reached. Try again.') : sentence);
