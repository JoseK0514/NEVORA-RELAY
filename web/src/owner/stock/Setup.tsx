import { useState } from 'react';
import { maySeePos } from '../day/attention.ts';
import type { IntegrationStatus } from '../day/shapes.ts';
import { t } from '../../i18n.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { Bar } from '../../ui/wait.tsx';
import { DrawnCheck } from '../../ui/messages.tsx';
import { Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { toChecklist, useBackToSetup } from '../setup.ts';
import type { SetupProgress, SimState } from './types.ts';

/** The last step before the kitchen is live: seeing one ticket arrive on the kitchen screen. */
export function TestTicketScreen() {
  const owner = useOwner();
  // A ticket rung up on the POS arrives on its own time; the event stream reads this again when it does.
  const load = useLoad<SetupProgress>('/setup');
  const canSend = TESTING_TOOLS && owner.can('pos.manage') && owner.state.meta?.developmentControls === true;
  // The practice POS has no till to ring up an order on.
  const asks = !canSend && owner.canAny(maySeePos);
  const pos = useLoad<IntegrationStatus>(asks ? '/integration' : null);
  // Without a POS of its own no ticket comes by itself, so nothing here looks as if one were on its way.
  const comes = !asks || (pos.data ? pos.data.connection !== null && pos.data.connection.provider !== 'simulated' : pos.error !== null);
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
    <Screen title={t('Ring up a test order')} back={back} load={load} runner={runner} testId="test-ticket">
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
                  {comes ? <span className="s-waiting-mark"><span className="spinner" aria-hidden="true" /></span> : <span className="s-waiting-mark quiet"><Icon name="clock" size={44} /></span>}
                  <h2 data-testid="test-ticket-waiting">{t('No ticket has arrived yet')}</h2>
                  {asks && !pos.data && !pos.error ? (
                    <p className="quiet loading" aria-hidden="true">
                      <Bar width="16em" />
                    </p>
                  ) : (
                    <p className="quiet" data-testid="test-ticket-how">
                      {pos.data && !pos.data.connection
                        ? t('Tickets reach the kitchen through a POS connection.')
                        : pos.data?.connection?.provider === 'simulated'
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
