// First setup in four steps, and then the stock. The server keeps its own finer list of what is done;
// here the parts that belong together are one step, and the step opens the first part that is not done
// yet. The same groups and words as the iPhone app (ios/Relay/Core/SimpleSetup.swift).
import { t } from '../../i18n.ts';
import type { SetupProgress } from './shapes.ts';

type ServerStep = SetupProgress['steps'][number];
export type GroupKey = 'pos' | 'stations' | 'people' | 'test' | 'recipes' | 'count';

export interface SetupGroup {
  key: GroupKey;
  /** The server's steps in it, in order. */
  steps: ServerStep[];
  done: boolean;
  next: ServerStep | null;
}

const KITCHEN: [GroupKey, string[]][] = [
  ['pos', ['pos_connect', 'pos_map', 'menu']],
  ['stations', ['stations', 'routing']],
  ['people', ['device', 'team']],
  ['test', ['test_ticket']],
];
const STOCK: [GroupKey, string[]][] = [
  ['recipes', ['recipes']],
  ['count', ['opening_count']],
];

type Steps = Pick<SetupProgress, 'steps'>;

const groups = (parts: typeof KITCHEN, { steps: all }: Steps): SetupGroup[] =>
  parts.flatMap(([key, wanted]) => {
    const steps = wanted.flatMap((name) => all.find((step) => step.key === name) ?? []);
    return steps.length === 0 ? [] : [{ key, steps, done: steps.every((step) => step.done), next: steps.find((step) => !step.done) ?? null }];
  });

export const kitchenGroups = (setup: Steps): SetupGroup[] => groups(KITCHEN, setup);
export const stockGroups = (setup: Steps): SetupGroup[] => groups(STOCK, setup);

export const groupTitle = (key: GroupKey): string =>
  ({
    pos: t('Connect your POS'),
    stations: t('Set up your stations'),
    people: t('Add your screens and cooks'),
    test: t('Ring up a test order'),
    recipes: t('Write recipes'),
    count: t('Count what you have'),
  })[key];

/** What is left in a step that is not finished, in the order it is done. */
export const whatIsLeft = ({ next }: SetupGroup): string | null =>
  next === null
    ? null
    : ({
        pos_connect: t('Orders come from it'),
        pos_map: t('Next: choose its location'),
        menu: t('Next: bring in the menu'),
        stations: t('Grill, Fryer, Prep: wherever food is made'),
        routing: t('Next: choose where each dish is made'),
        device: t('A tablet for each station'),
        team: t('Next: invite your cooks'),
        test_ticket: t('See an order reach the kitchen'),
        recipes: t('Start with your ten best sellers'),
        opening_count: t('Stock is right from today on'),
      }[next.key] ?? null);

const ADDRESS: Record<GroupKey, string> = {
  pos: '/setup/pos',
  stations: '/menu',
  people: '/setup/team',
  test: '/setup/test-ticket',
  recipes: '/menu?show=without-recipe',
  count: '/setup/opening-count',
};
export const groupAddress = (key: GroupKey): string => ADDRESS[key];

/** Who the server lets into the screen of each step. */
export const OPENS_STEP: Record<GroupKey, string[]> = {
  pos: ['pos.manage', 'diagnostics.view'],
  stations: ['recipes.manage', 'config.manage', 'pos.manage'],
  people: ['team.manage', 'team.kitchen', 'devices.manage'],
  test: ['config.manage', 'business.manage'],
  recipes: ['recipes.manage', 'config.manage', 'pos.manage'],
  count: ['inventory.view'],
};

/** How much is done, over the steps as they are shown: the kitchen's four until it is live, and then the stock's two. */
export function stepsDone(setup: Pick<SetupProgress, 'steps' | 'kitchenLive'>): string {
  const all = setup.kitchenLive ? stockGroups(setup) : kitchenGroups(setup);
  return t('%lld of %lld steps done', all.filter((group) => group.done).length, all.length);
}

/** Where setup stands in one line: the kitchen first, then stock. */
export function whereSetupStands(setup: Pick<SetupProgress, 'steps' | 'kitchenLive' | 'complete'>): string {
  if (setup.complete) return t('Setup is complete. The kitchen is live and stock is being tracked.');
  return setup.kitchenLive ? t('The kitchen is live. Next: stock') : stepsDone(setup);
}
