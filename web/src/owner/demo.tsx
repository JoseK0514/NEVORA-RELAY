// The demo restaurant: a ready kitchen with sample orders, for showing Relay to someone and for
// training staff before a POS is connected. The server keeps it as a restaurant of its own, so
// nothing done in it can reach a real restaurant. The same offers and words as the iPad app
// (ios/Relay/Features/Setup/DemoRestaurant.swift).
import { useState } from 'react';
import { t } from '../i18n.ts';
import type { ActionRunner } from '../model.ts';
import { useMessages } from '../ui/messages.tsx';
import { ActionButton, Icon } from '../ui/parts.tsx';
import { ConfirmSheet, FormSheet, Row, Section, useActions, useOwner } from './kit.tsx';
import { placesOf } from './model.ts';
import { RestaurantFields, useRestaurantForm } from './restaurant.tsx';
import { navigate } from './router.tsx';

/** Sending orders needs the same right as the setup they stand in for. */
const maySend = ['config.manage', 'pos.manage'];

const Working = ({ on, words }: { on: boolean; words: string }) =>
  on ? (
    <>
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only" role="status">
        {words}
      </span>
    </>
  ) : null;

/** Says on every screen of the demo that it is one: beside the tabs, or above the title on a phone. */
export function DemoLabel({ place }: { place: 'nav' | 'top' }) {
  return (
    <p className={`o-demo o-demo-${place}`} data-testid="demo-label">
      <Icon name="mask" size={16} />
      <span>{t('Demo · sample data')}</span>
    </p>
  );
}

/** Offered to someone without a restaurant, and from Setup in a real one. */
export function OpenDemoRow({ exists, pending, disabled = false, open }: { exists: boolean; pending: boolean; disabled?: boolean; open: () => void }) {
  return (
    <Row
      icon="mask"
      title={exists ? t('Open the demo restaurant') : t('Try the demo restaurant')}
      detail={t('A sample kitchen with sample orders, for showing Relay and training staff. It has its own stock and records.')}
      disabled={disabled || pending}
      trailing={<Working on={pending} words={t('Getting the demo restaurant ready')} />}
      onClick={open}
      testId="open-demo"
    />
  );
}

export function OpenDemoSection({ runner }: { runner: ActionRunner }) {
  const owner = useOwner();
  if (owner.state.place?.demo || !owner.canAny(['business.manage', 'config.manage'])) return null;
  const exists = owner.state.session ? placesOf(owner.state.session).some((p) => p.demo) : false;
  const open = async () => {
    if (await runner.run('open-demo', () => owner.openDemo())) navigate('/today');
  };
  return (
    <Section title={t('Demo restaurant')}>
      <OpenDemoRow exists={exists} pending={runner.isPending('open-demo')} open={() => void open()} />
    </Section>
  );
}

/** Sends the next sample order to the demo kitchen, by the same path a POS order takes. */
function useSampleOrder(runner: ActionRunner) {
  const owner = useOwner();
  const send = async () => {
    let number = '';
    const sent = await runner.run('sample-order', async () => {
      number = String((await owner.command('demo.sendOrder', {})).result?.orderNumber ?? '');
    });
    if (sent) runner.confirm(t('Sample order %@ is on its way to the kitchen', number));
  };
  return { offered: owner.state.place?.demo === true && owner.canAny(maySend), sending: runner.isPending('sample-order'), send: () => void send() };
}

/** On the Kitchen tab, so a trainer never has to leave the board. */
export function SampleOrderButton({ runner }: { runner: ActionRunner }) {
  const { offered, sending, send } = useSampleOrder(runner);
  return offered ? <ActionButton title={t('Send a sample order')} icon="send" kind="plain" small pending={sending} onClick={send} testId="demo-send-kitchen" /> : null;
}

/** At the top of Today and Setup in the demo. Setup also offers to start over or to go to a real restaurant. */
export function DemoSection({ runner, full = false }: { runner: ActionRunner; full?: boolean }) {
  const owner = useOwner();
  const { offered, sending, send } = useSampleOrder(runner);
  const messages = useMessages();
  const [sheet, setSheet] = useState<'over' | 'own' | null>(null);
  const { place, session } = owner.state;
  if (!place?.demo) return null;
  const lead = full && owner.can('business.manage');
  if (!offered && !lead) return null;
  const own = session ? placesOf(session).find((p) => !p.demo) : undefined;
  const close = () => setSheet(null);
  return (
    <>
      <Section title={t('Demo restaurant')} footer={t('Everything here is a sample. No POS is connected and nothing touches a real restaurant.')} testId="demo-section">
        {offered ? <Row icon="send" title={t('Send a sample order')} disabled={sending} trailing={<Working on={sending} words={t('Sending')} />} onClick={send} testId="demo-send" /> : null}
        {lead ? (
          <>
            <Row icon="undo" title={t('Start the demo over…')} onClick={() => setSheet('over')} testId="demo-start-over" />
            {own ? (
              <Row
                icon="swap"
                title={t('Go to %@', own.businessName)}
                onClick={() => {
                  owner.choose(own);
                  navigate('/today');
                }}
                testId="demo-leave"
              />
            ) : (
              <Row icon="storefront" title={t('Set up your own restaurant')} onClick={() => setSheet('own')} testId="demo-create-own" />
            )}
          </>
        ) : null}
      </Section>
      {sheet === 'over' ? (
        <ConfirmSheet
          title={t('Start the demo over?')}
          message={t('You get a fresh demo restaurant with full shelves. Tickets, changes and paired devices in this one are left behind.')}
          confirm={t('Start over')}
          danger={false}
          act={async () => {
            await owner.openDemo(true);
            navigate('/today');
          }}
          done={() => messages?.show(t('A fresh demo is ready. Shelves are full again.'), true)}
          onClose={close}
        />
      ) : null}
      {sheet === 'own' ? <OwnRestaurantSheet onClose={close} /> : null}
    </>
  );
}

function OwnRestaurantSheet({ onClose }: { onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const messages = useMessages();
  const form = useRestaurantForm();
  const submit = async () => {
    const ok = await runner.run('create', () => owner.createRestaurant(form.names));
    if (ok) {
      messages?.show(t('%@ is ready to set up', form.names.businessName), true);
      navigate('/today');
    }
    return ok;
  };
  return (
    <FormSheet title={t('Your restaurant')} confirm={t('Create restaurant')} disabled={!form.valid} runner={runner} submit={submit} onClose={onClose} testId="own-restaurant-sheet">
      <RestaurantFields form={form} />
    </FormSheet>
  );
}
