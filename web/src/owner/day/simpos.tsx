// The control panel of the Simulated POS, shown only where the server allows development controls.
// Everything here goes to the simulator, which owns its own orders and delivers events through the
// same signed path a real POS would use. Nothing here writes tickets or stock directly.
import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Banner, Icon, Sheet } from '../../ui/parts.tsx';
import { Field, FormSheet, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { toSetup } from '../setup.ts';
import { Checks, Choices, EmptyCard, Note } from './parts.tsx';
import { Stepper } from './setup.tsx';
import type { SimLine, SimOrder, SimState } from './shapes.ts';
import { join } from './words.ts';

type SimSheet = { kind: 'new' } | { kind: 'order'; order: SimOrder };

export function SimulatedPosScreen() {
  const owner = useOwner();
  const runner = useActions();
  const offered = owner.can('pos.manage') && owner.state.meta?.developmentControls === true;
  const load = useLoad<SimState>(offered ? '/dev/simpos/state' : null);
  const [sheet, setSheet] = useState<SimSheet | null>(null);
  if (!offered) {
    return (
      <Screen title={t('Simulated POS')} back={toSetup}>
        <EmptyCard title={t('Not available here')} icon="lock" testId="refused">
          {t('The testing tools are only on development servers.')}
        </EmptyCard>
      </Screen>
    );
  }
  /** `said` is left out where the control itself shows the change. */
  const post = (key: string, path: string, body: Record<string, unknown> = {}, said?: string) =>
    void runner.run(
      key,
      async () => {
        await owner.post(`/dev/simpos${path}`, body);
        await load.reload();
      },
      said,
    );
  const close = () => setSheet(null);
  return (
    <Screen
      title={t('Simulated POS')}
      back={toSetup}
      runner={runner}
      load={load}
      testId="simpos"
      actions={<ActionButton title={t('New ticket')} icon="plus" small onClick={() => setSheet({ kind: 'new' })} testId="simpos-new-ticket" disabled={!load.data} />}
    >
      {(sim) => (
        <>
          <Section>
            <Note icon="hammer" tone="warning" title={<span data-testid="simpos-label">{t('Simulated POS · synthetic tickets only')}</span>}>
              {t('Tickets sent here travel the real intake path: signed webhook, stored before it is acknowledged, then applied by the worker.')}
            </Note>
          </Section>
          <Section title={t('Delivery')} footer={t('Hold events to test missed, repeated or out-of-order deliveries. “Check for missed tickets” under POS connection recovers skipped events.')}>
            <div className="o-row d-stack">
              <Choices
                legend={t('Delivery')}
                titled
                options={[
                  ['auto', t('Deliver immediately')],
                  ['hold', t('Hold events')],
                ]}
                value={sim.deliveryMode}
                onChange={(deliveryMode) => post('mode', '/settings', { deliveryMode })}
                testId="simpos-delivery"
              />
              <label className="choice">
                <input type="checkbox" checked={sim.credentialsValid} onChange={(e) => post('credentials', '/settings', { credentialsValid: e.target.checked })} />
                <span>{t('Credentials valid')}</span>
              </label>
            </div>
            <Row title={t('Deliver held events in order')} onClick={() => post('flush', '/flush', { order: 'fifo' }, t('Held events delivered in order'))} testId="simpos-flush" />
            <Row title={t('Deliver held events newest first')} onClick={() => post('flush-reverse', '/flush', { order: 'reverse' }, t('Held events delivered newest first'))} />
            <Row title={t('Release scheduled items that are due')} onClick={() => post('tick', '/tick', {}, t('Scheduled items that were due are released'))} />
          </Section>
          <Section title={t('Tickets')}>
            {sim.orders.length === 0 ? <Note>{t('No tickets yet.')}</Note> : null}
            {sim.orders.map((order) => (
              <Row
                key={order.id}
                title={<span className="d-ref">#{order.ticket}</span>}
                detail={
                  <>
                    <span>{join([order.status, order.payment, t('rev %lld', order.rev)])}</span>
                    {order.items.map((line) => (
                      <span className="d-reason" key={line.uid}>
                        {lineText(line)}
                      </span>
                    ))}
                  </>
                }
                onClick={() => setSheet({ kind: 'order', order })}
                trailing={<Icon name="chevron" size={16} />}
                testId={`simpos-order-${order.ticket}`}
              />
            ))}
          </Section>
          <Section title={t('Events')}>
            {sim.events.length === 0 ? <Note>{t('No events yet.')}</Note> : null}
            {sim.events.map((event) => (
              <div className="o-row d-stack" key={event.id}>
                <p className="o-row-title">{event.summary}</p>
                <p className="o-row-detail">{join([event.id, event.status, t('attempts %lld', event.attempts), event.lastResponse])}</p>
                <div className="d-buttons">
                  {(['deliver', 'resend', 'skip'] as const).map((step) => (
                    <ActionButton key={step} title={{ deliver: t('Deliver'), resend: t('Resend'), skip: t('Skip') }[step]} kind="plain" small pending={runner.isPending(`${step} ${event.id}`)} onClick={() => post(`${step} ${event.id}`, `/events/${event.id}/${step}`, {}, { deliver: t('Event delivered'), resend: t('Event sent again'), skip: t('Event skipped') }[step])} />
                  ))}
                </div>
              </div>
            ))}
          </Section>
          {sheet?.kind === 'new' ? <TicketSheet
              catalog={sim.catalog}
              done={() => {
                runner.confirm(t('Ticket sent from the Simulated POS'));
                void load.reload();
              }}
              onClose={close}
            /> : null}
          {sheet?.kind === 'order' ? <OrderSheet
              order={sheet.order}
              catalog={sim.catalog}
              done={(said) => {
                runner.confirm(said);
                void load.reload();
              }}
              onClose={close}
            /> : null}
        </>
      )}
    </Screen>
  );
}

const lineText = (line: SimLine) =>
  join([line.voided ? t('%@ × %@ (voided)', line.qty, line.title) : `${line.qty} × ${line.title}`, t('released %@', line.fired_qty), line.hold.type]);

function TicketSheet({ catalog, done, onClose }: { catalog: SimState['catalog']; done: () => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [mods, setMods] = useState<string[]>([]);
  const [hold, setHold] = useState('NONE');
  const [table, setTable] = useState('');
  const [note, setNote] = useState('');
  const chosen = catalog.items.filter((item) => (quantities[item.id] ?? 0) > 0);
  const submit = async () => {
    const fireAt = new Date(Date.now() + 120_000).toISOString();
    const items = chosen.map((item) => ({
      catalogId: item.id,
      qty: `${quantities[item.id]}`,
      hold,
      mods: [...mods].sort().map((id) => ({ id })),
      ...(hold === 'SCHEDULED' ? { fireAt } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }));
    const ok = await runner.run('send', () => owner.post('/dev/simpos/orders', { items, ...(table.trim() ? { table: table.trim() } : {}) }));
    if (ok) done();
    return ok;
  };
  return (
    <FormSheet title={t('New ticket')} confirm={t('Send')} disabled={chosen.length === 0} runner={runner} submit={submit} onClose={onClose} testId="simpos-ticket">
      <div className="d-block">
        <h3>{t('Items')}</h3>
        {catalog.items.map((item) => (
          <div className="d-target" key={item.id}>
            <span>{item.title}</span>
            <Stepper value={quantities[item.id] ?? 0} min={0} max={20} label={item.title} onChange={(n) => setQuantities((q) => ({ ...q, [item.id]: n }))} testId={`sim-qty-${item.id}`} />
          </div>
        ))}
      </div>
      <Checks legend={t('Modifiers on every item')} options={catalog.modifiers.map((m) => [m.id, m.title] as const)} value={mods} onChange={setMods} />
      <Choices
        legend={t('Kitchen release')}
        options={[
          ['NONE', t('Release now')],
          ['HOLD', t('Hold')],
          ['SCHEDULED', t('Schedule in 2 minutes')],
        ]}
        value={hold}
        onChange={setHold}
        testId="sim-hold"
      />
      <Field label={t('Table')}>{(id) => <input id={id} autoComplete="off" maxLength={20} value={table} onChange={(e) => setTable(e.target.value)} data-testid="sim-table" />}</Field>
      <Field label={t('Note')}>{(id) => <input id={id} autoComplete="off" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    </FormSheet>
  );
}

function OrderSheet({ order, catalog, done, onClose }: { order: SimOrder; catalog: SimState['catalog']; done: (said: string) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const act = async (key: string, title: string, body: Record<string, unknown>) => {
    if (await runner.run(key, () => owner.post(`/dev/simpos/orders/${order.id}/actions`, body))) {
      done(t('Sent for ticket #%@: %@', order.ticket, title));
      onClose();
    }
  };
  const button = (title: string, key: string, body: Record<string, unknown>) => (
    <ActionButton key={key} title={title} kind="plain" small disabled={runner.pending.size > 0} pending={runner.isPending(key)} onClick={() => void act(key, title, body)} testId={key} />
  );
  const toggled = (line: SimLine, id: string) => {
    const now = line.mods.flatMap((m) => (m.id ? [m.id] : []));
    return (now.includes(id) ? now.filter((m) => m !== id) : [...now, id]).sort().map((m) => ({ id: m }));
  };
  return (
    <Sheet title={`#${order.ticket}`} onClose={onClose} testId="simpos-order">
      {runner.feedback?.kind === 'error' ? <Banner tone="critical" text={runner.feedback.message} /> : null}
      <div className="d-block">
        <h3>{t('Whole order')}</h3>
        <div className="d-buttons">
          {button(t('Release everything'), 'sim-fire-all', { action: 'fire_all' })}
          {button(t('Mark paid'), 'sim-pay', { action: 'pay' })}
          {button(t('Refund payment only'), 'sim-refund', { action: 'refund' })}
          {button(t('Close'), 'sim-close', { action: 'close' })}
          {button(t('Cancel order'), 'sim-cancel', { action: 'cancel' })}
        </div>
      </div>
      {order.items.map((line) => {
        const qty = Number.parseInt(line.qty, 10) || 1;
        return (
          <div className="d-block" key={line.uid}>
            <h3>
              {line.qty} × {line.title}
            </h3>
            <Badge text={t('released %@', line.fired_qty)} tone="neutral" icon="tray" />
            <div className="d-buttons">
              {button(t('Release 1'), `sim-fire-${line.uid}`, { action: 'fire', uid: line.uid, qty: '1' })}
              {button(t('Quantity +1'), `sim-inc-${line.uid}`, { action: 'set_qty', uid: line.uid, qty: `${qty + 1}` })}
              {qty > 1 ? button(t('Quantity −1'), `sim-dec-${line.uid}`, { action: 'set_qty', uid: line.uid, qty: `${qty - 1}` }) : null}
              {catalog.modifiers.map((m) =>
                button(line.mods.some((has) => has.id === m.id) ? t('Remove “%@”', m.title) : t('Add “%@”', m.title), `sim-mod-${line.uid}-${m.id}`, { action: 'set_mods', uid: line.uid, mods: toggled(line, m.id) }),
              )}
              {button(t('Void this item'), `sim-void-${line.uid}`, { action: 'void_item', uid: line.uid })}
            </div>
          </div>
        );
      })}
      <div className="sheet-actions">
        <ActionButton title={t('Done')} onClick={onClose} />
      </div>
    </Sheet>
  );
}
