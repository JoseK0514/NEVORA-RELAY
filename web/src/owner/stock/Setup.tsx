import { useState } from 'react';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Badge, Icon } from '../../ui/parts.tsx';
import { DrawnCheck } from '../../ui/messages.tsx';
import { Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { Link } from '../router.tsx';
import { NoMenuItems } from './Menu.tsx';
import { toChecklist, useBackToSetup } from '../setup.ts';
import { RecipeEditor } from './RecipeEditor.tsx';
import type { MenuCatalog, MenuItem, SetupProgress, SetupStep, SimState } from './types.ts';
import { itemTitle, partTitle, setupSummary, stepAddress } from './words.ts';

const BEST_SELLERS_SHAPE: Part[] = [{ as: 'line' }, { title: true, rows: 5, end: true }];
const CHECKLIST_SHAPE: Part[] = [{ as: 'line' }, { title: true, rows: 6, icon: true, detail: 1 }, { title: true, rows: 5, icon: true, detail: 1 }];
/** Setup progress lives on the server, so it survives closing the page and continues on any device. */
export function ChecklistScreen() {
  const load = useLoad<SetupProgress>('/setup');
  const back = useBackToSetup();
  return (
    <Screen title="Setup checklist" back={back} load={load} waiting={CHECKLIST_SHAPE} testId="checklist">
      {(setup) => (
        <>
          <div className="s-progress">
            <p data-testid="setup-progress">{setupSummary(setup)}</p>
            <div className="s-bar" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={setup.steps.length} aria-valuenow={setup.completedCount} aria-valuetext={`${setup.completedCount} of ${setup.steps.length} steps done`}>
              {setup.steps.map((step) => (
                <span key={step.key} className={step.done ? 's-bar-done' : undefined} />
              ))}
            </div>
          </div>
          {setup.parts.map((part) => (
            <section key={part.key} className="o-section" aria-labelledby={`part-${part.key}`} data-testid={`setup-part-${part.key}`}>
              <div className="s-part-head">
                <h2 id={`part-${part.key}`}>{partTitle(part)}</h2>
                {part.done ? <Badge text="Done" tone="good" /> : null}
              </div>
              <div className="o-card">
                {part.steps.map((step) => (
                  <StepRow key={step.key} step={step} next={step.key === setup.nextStep} />
                ))}
              </div>
              <p className="o-foot">
                {part.key === 'kitchen' ? 'Enough for tickets to reach your kitchen screens today.' : 'Grows item by item. An item without a recipe still goes through the kitchen; it just doesn’t change stock.'}
              </p>
            </section>
          ))}
          <p className="o-foot">You can leave at any point. Progress is saved as you go.</p>
        </>
      )}
    </Screen>
  );
}

function StepRow({ step, next }: { step: SetupStep; next: boolean }) {
  return (
    <Link to={stepAddress(step.key)} className="o-row o-row-link" data-testid={`setup-${step.key}`}>
      <span className={`s-step ${step.done ? 'tone-good' : next ? 'tone-info' : ''}`}>
        <Icon name={step.done ? 'done' : next ? 'next' : 'circle'} size={26} />
      </span>
      <span className="o-words">
        <span className="o-row-title">{step.title}</span>
        <span className="o-row-detail">{step.detail}</span>
      </span>
      {next ? <Badge text="Next step" tone="info" icon="chevron" /> : <span className="sr-only">{step.done ? 'Done' : 'Not done'}</span>}
    </Link>
  );
}

/** The last step before the kitchen is live: seeing one ticket arrive on the kitchen screen. */
export function TestTicketScreen() {
  const owner = useOwner();
  // A ticket rung up on the POS arrives on its own time; the event stream reads this again when it does.
  const load = useLoad<SetupProgress>('/setup');
  const runner = useActions();
  const back = useBackToSetup(toChecklist);
  const arrived = load.data?.steps.find((s) => s.key === 'test_ticket')?.done ?? false;
  const [waited, setWaited] = useState(false);
  if (load.data && !arrived && !waited) setWaited(true);
  /** One portion of the first item in the Simulated POS's catalog. */
  const send = async () => {
    const { catalog } = await owner.get<SimState>('/dev/simpos/state');
    // An item sold by the portion, so the test ticket is one plain portion.
    const item = catalog.items.find((i) => i.soldBy !== 'WEIGHT') ?? catalog.items[0];
    if (!item) throw new Error('The Simulated POS has no items to order.');
    await owner.post('/dev/simpos/orders', { table: '1', items: [{ catalogId: item.id, qty: '1', hold: 'NONE', mods: [] }] });
  };
  return (
    <Screen title="Send a test ticket" back={back} load={load} runner={runner} testId="test-ticket">
      {() => (
        <>
          <Section>
            <div className="s-waiting" role="status">
              {arrived ? (
                <>
                  {/* Drawn only for whoever was here to see it arrive. */}
                  <span className="s-waiting-mark tone-good">{waited ? <DrawnCheck size={48} /> : <Icon name="done" size={44} />}</span>
                  <h2 data-testid="test-ticket-arrived">A ticket has reached the kitchen</h2>
                  <p className="quiet">Open the Kitchen tab to see it the way your staff will. It also appears on every paired kitchen screen whose station prepares it.</p>
                </>
              ) : (
                <>
                  <span className="s-waiting-mark"><span className="spinner" aria-hidden="true" /></span>
                  <h2 data-testid="test-ticket-waiting">No ticket has arrived yet</h2>
                  <p className="quiet">Ring up one order on your POS, the way you would for a guest. It should appear on the Kitchen tab within a few seconds.</p>
                </>
              )}
            </div>
          </Section>
          {TESTING_TOOLS && owner.can('pos.manage') && owner.state.meta?.developmentControls === true ? (
            <Section title="Testing tools" footer="Sends one synthetic ticket from the Simulated POS through the same intake path a real POS uses.">
              <div className="s-inset">
                <ActionButton title="Send a test ticket" icon="send" kind={arrived ? 'plain' : 'action'} pending={runner.isPending('test-ticket')} onClick={() => void runner.run('test-ticket', send, arrived ? 'Another test ticket sent. It appears on the Kitchen tab.' : 'Test ticket sent to the kitchen')} testId="send-test-ticket" />
              </div>
            </Section>
          ) : null}
        </>
      )}
    </Screen>
  );
}

/**
 * The menu, with the items that do not track stock yet first. Choosing one writes its recipe and
 * links it in the same step.
 */
export function BestSellersScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [writing, setWriting] = useState<MenuItem | null>(null);
  const back = useBackToSetup(toChecklist);
  return (
    <Screen title="Recipes for your best sellers" back={back} load={load} waiting={BEST_SELLERS_SHAPE} runner={runner} testId="best-sellers">
      {(menu) => {
        if (menu.items.length === 0) return <NoMenuItems />;
        const without = menu.items.filter((i) => i.recipeId === null);
        const tracked = menu.items.filter((i) => i.recipeId !== null);
        return (
          <>
            <div className="s-progress">
              <p data-testid="coverage-summary">{`${tracked.length} of ${menu.items.length} items ${tracked.length === 1 ? 'tracks' : 'track'} stock`}</p>
              <p className="s-progress-note">Start with your ten best sellers. An item without a recipe still goes through the kitchen; it just doesn’t change stock.</p>
            </div>
            {without.length > 0 ? (
              <Section title="No recipe yet">
                {without.map((item) => (
                  <Row
                    key={item.id}
                    title={itemTitle(item)}
                    disabled={!owner.can('recipes.manage')}
                    onClick={() => setWriting(item)}
                    trailing={owner.can('recipes.manage') ? <span className="s-invite"><Icon name="plus" size={18} /> Write recipe</span> : undefined}
                    testId={`bestseller-${item.name}`}
                  />
                ))}
              </Section>
            ) : null}
            {tracked.length > 0 ? (
              <Section title="Tracks stock">
                {tracked.map((item) => (
                  <Row key={item.id} title={itemTitle(item)} detail={item.recipeName ? `Recipe: ${item.recipeName}` : undefined} trailing={<span className="tone-good"><Icon name="done" size={22} /></span>} testId={`tracked-${item.name}`} />
                ))}
              </Section>
            ) : null}
            <Section>
              <Row title="All recipes" to="/recipes" testId="all-recipes" />
            </Section>
            {writing ? <RecipeEditor existing={null} menuItem={writing} onClose={() => setWriting(null)} done={() => runner.confirm(`${writing.name} now tracks stock`)} /> : null}
          </>
        );
      }}
    </Screen>
  );
}
