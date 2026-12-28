import { useState } from 'react';
import { maySeePos } from '../day/attention.ts';
import type { IntegrationStatus } from '../day/shapes.ts';
import { t } from '../../i18n.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Badge, Icon } from '../../ui/parts.tsx';
import { Bar } from '../../ui/wait.tsx';
import { DrawnCheck } from '../../ui/messages.tsx';
import { Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { Link } from '../router.tsx';
import { clockTime } from '../day/words.ts';
import { toChecklist, useBackToSetup } from '../setup.ts';
import type { SetupProgress, SetupStep, SimState } from './types.ts';
import { partTitle, setupSummary, stepAddress } from './words.ts';

const CHECKLIST_SHAPE: Part[] = [{ as: 'line' }, { title: true, rows: 6, icon: true, detail: 1 }, { title: true, rows: 5, icon: true, detail: 1 }];
/** Setup progress lives on the server, so it survives closing the page and continues on any device. */
export function ChecklistScreen() {
  const load = useLoad<SetupProgress>('/setup');
  const back = useBackToSetup();
  return (
    <Screen title={t('Setup checklist')} back={back} load={load} waiting={CHECKLIST_SHAPE} testId="checklist">
      {(setup) => (
        <>
          <div className="s-progress">
            <p data-testid="setup-progress">{setupSummary(setup)}</p>
            <div className="s-bar" role="progressbar" aria-label={t('Setup progress')} aria-valuemin={0} aria-valuemax={setup.steps.length} aria-valuenow={setup.completedCount} aria-valuetext={t('%lld of %lld steps done', setup.completedCount, setup.steps.length)}>
              {setup.steps.map((step) => (
                <span key={step.key} className={step.done ? 's-bar-done' : undefined} />
              ))}
            </div>
          </div>
          {setup.parts.map((part) => (
            <section key={part.key} className="o-section" aria-labelledby={`part-${part.key}`} data-testid={`setup-part-${part.key}`}>
              <div className="s-part-head">
                <h2 id={`part-${part.key}`}>{partTitle(part)}</h2>
                {part.done ? <Badge text={t('Done')} tone="good" /> : null}
              </div>
              <div className="o-card">
                {part.steps.map((step) => (
                  <StepRow key={step.key} step={step} next={step.key === setup.nextStep} />
                ))}
              </div>
              {part.key === 'kitchen' ? null : <p className="o-foot">{t('An item without a recipe still goes to the kitchen.')}</p>}
            </section>
          ))}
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
        {/* A step nobody has begun has nothing to add. The server writes the hour as 04:00; every other screen says 4:00 AM. Of the POS, done or not says it all: its own screen has the rest. */}
        {/^0 /.test(step.detail) || step.key === 'pos_connect' || step.key === 'pos_map' ? null : <span className="o-row-detail">{step.key === 'location' ? step.detail.replace(/\b\d{2}:\d{2}\b/, clockTime) : step.detail}</span>}
      </span>
      {next ? <Badge text={t('Next step')} tone="neutral" /> : <span className="sr-only">{step.done ? t('Done') : t('Not done')}</span>}
    </Link>
  );
}

/** The last step before the kitchen is live: seeing one ticket arrive on the kitchen screen. */
export function TestTicketScreen() {
  const owner = useOwner();
  // A ticket rung up on the POS arrives on its own time; the event stream reads this again when it does.
  const load = useLoad<SetupProgress>('/setup');
  const canSend = TESTING_TOOLS && owner.can('pos.manage') && owner.state.meta?.developmentControls === true;
  // The practice POS has no till to ring up an order on.
  const asks = !canSend && owner.canAny(maySeePos);
  const pos = useLoad<IntegrationStatus>(asks ? '/integration' : null);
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
    if (!item) throw new Error(t('The practice POS has no items to order.'));
    await owner.post('/dev/simpos/orders', { table: '1', items: [{ catalogId: item.id, qty: '1', hold: 'NONE', mods: [] }] });
  };
  return (
    <Screen title={t('Send a test ticket')} back={back} load={load} runner={runner} testId="test-ticket">
      {() => (
        <>
          <Section>
            <div className="s-waiting" role="status">
              {arrived ? (
                <>
                  {/* Drawn only for whoever was here to see it arrive. */}
                  <span className="s-waiting-mark tone-good">{waited ? <DrawnCheck size={48} /> : <Icon name="done" size={44} />}</span>
                  <h2 data-testid="test-ticket-arrived">{t('A ticket has reached the kitchen')}</h2>
                  <p className="quiet">{t('Open the Kitchen tab to see it the way your staff will.')}</p>
                </>
              ) : (
                <>
                  <span className="s-waiting-mark"><span className="spinner" aria-hidden="true" /></span>
                  <h2 data-testid="test-ticket-waiting">{t('No ticket has arrived yet')}</h2>
                  {asks && !pos.data && !pos.error ? (
                    <p className="quiet loading" aria-hidden="true">
                      <Bar width="16em" />
                    </p>
                  ) : (
                    <p className="quiet" data-testid="test-ticket-how">
                      {pos.data?.connection?.provider === 'simulated'
                        ? t('The practice POS doesn’t send orders here. This step finishes with the first order from your own POS.')
                        : t('Ring up one order on your POS. Look for it on the Kitchen tab a few seconds later.')}
                    </p>
                  )}
                </>
              )}
            </div>
          </Section>
          {canSend ? (
            <Section title={t('Testing tools')}>
              <div className="s-inset">
                <ActionButton title={t('Send a test ticket')} icon="send" kind={arrived ? 'plain' : 'action'} pending={runner.isPending('test-ticket')} onClick={() => void runner.run('test-ticket', send, arrived ? t('Another test ticket sent. It appears on the Kitchen tab.') : t('Test ticket sent to the kitchen'))} testId="send-test-ticket" />
              </div>
            </Section>
          ) : null}
        </>
      )}
    </Screen>
  );
}
