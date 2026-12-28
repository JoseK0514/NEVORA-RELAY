// Where the way back leads from the screens that set a restaurant up. The same screens are opened
// from the Setup tab, from the checklist and from a row on Today, so "back" goes where one came from.
import { t } from '../i18n.ts';
import { useOpenedFrom } from './router.tsx';

// Read when it is shown: by then the language is known.
export const toSetup = {
  to: '/setup',
  get label() {
    return t('Setup');
  },
};
/** Records, problems and what is opened once in a while. */
export const toMore = {
  to: '/setup/more',
  get label() {
    return t('More');
  },
};
export const toMenu = {
  to: '/menu',
  get label() {
    return t('Menu');
  },
};
export const toRestaurant = {
  to: '/setup/restaurant',
  get label() {
    return t('Restaurant');
  },
};
export const toAccount = {
  to: '/setup/account',
  get label() {
    return t('My account');
  },
};
export const toChecklist = {
  to: '/setup/checklist',
  get label() {
    return t('Setup checklist');
  },
};

const LEADS_HERE = new Set(['/setup', '/setup/more', '/setup/restaurant', '/menu', '/setup/checklist', '/setup/stations', '/today', '/overview', '/inventory']);

/** `otherwise` is where back goes when the screen was opened by its address. */
export const useBackToSetup = (otherwise = toSetup): { to: string; label: string } => useOpenedFrom((path) => LEADS_HERE.has(path), otherwise);
