// Where the way back leads from the screens that set a restaurant up. The same screens are opened
// from the Setup tab, from the checklist and from a row on Today, so "back" goes where one came from.
import { useOpenedFrom } from './router.tsx';

export const toSetup = { to: '/setup', label: 'Setup' };
export const toChecklist = { to: '/setup/checklist', label: 'Setup checklist' };

const LEADS_HERE = new Set(['/setup', '/setup/checklist', '/setup/categories', '/setup/stations', '/setup/menu', '/setup/recipes', '/today', '/overview', '/inventory']);

/** `otherwise` is where back goes when the screen was opened by its address. */
export const useBackToSetup = (otherwise = toSetup): { to: string; label: string } => useOpenedFrom((path) => LEADS_HERE.has(path), otherwise);
