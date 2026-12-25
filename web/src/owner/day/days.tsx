// Daily review: one service day at a time, today or earlier.
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { Row, Screen, Section, useLoad } from '../kit.tsx';
import { useOpenedFrom, useQuery } from '../router.tsx';
import { Fact, Note } from './parts.tsx';
import type { DailyReview } from './shapes.ts';
import { amount, clockTime, dispositionName, duration, serviceDay, shiftDay, zoneName } from './words.ts';

export function DaysScreen() {
  const [query, setQuery] = useQuery();
  const day = query.get('day');
  const load = useLoad<DailyReview>('/daily-review', { serviceDay: day }, { keep: true });
  const back = useOpenedFrom((path) => path === '/today' || path === '/setup', { to: '/today', label: 'Today' });
  const shown = load.data?.serviceDay ?? day;
  return (
    <Screen title="Daily review" back={back} testId="days">
      {shown ? (
        <section className="d-days" aria-label="Service day">
          <button type="button" className="d-step" aria-label="Previous day" onClick={() => setQuery({ day: shiftDay(shown, -1) })} data-testid="day-before">
            <span className="d-flip">
              <Icon name="chevron" />
            </span>
          </button>
          <p aria-live="polite">
            <strong data-testid="service-day">{serviceDay(shown)}</strong>
            {load.data?.isToday ? <span className="quiet small">Today so far</span> : null}
          </p>
          <button type="button" className="d-step" aria-label="Next day" disabled={!load.data || load.data.isToday} onClick={() => setQuery({ day: shiftDay(shown, 1) })} data-testid="day-after">
            <Icon name="chevron" />
          </button>
        </section>
      ) : null}
      {load.data ? (
        <Review review={load.data} />
      ) : load.error ? (
        <div className="o-card d-inset" role="alert" data-testid={load.refused ? 'refused' : 'load-error'}>
          <p>{load.error}</p>
          {load.refused ? null : <ActionButton title="Try again" kind="plain" small onClick={() => void load.reload()} />}
        </div>
      ) : (
        <p className="quiet o-loading" role="status">
          <span className="spinner" aria-hidden="true" /> Loading…
        </p>
      )}
    </Screen>
  );
}

function Review({ review }: { review: DailyReview }) {
  const { kitchen, usage, preparedFood, exceptions, window } = review;
  const start = clockTime(window.cutoff);
  return (
    <>
      <Section title="Kitchen" footer={`A service day runs from ${start} until ${start} the next day, ${zoneName(window.timezone)} time.`} testId="days-kitchen">
        <Fact label="Orders" value={kitchen.orders} testId="days-orders" />
        <Fact label="Handoffs" value={kitchen.handoffs} />
        <Fact label="Portions started" value={kitchen.portionsStarted} />
        <Fact label="Remakes" value={kitchen.remakes} />
        <Fact label="Replacements after handoff" value={kitchen.replacementRuns} />
        <Fact label="Canceled orders" value={kitchen.canceledOrders} />
        {kitchen.averagePrepSeconds !== null ? <Fact label="Average start to ready" value={duration(kitchen.averagePrepSeconds)} /> : null}
      </Section>
      <Section title="Stock">
        {usage.length === 0 ? <Note>No stock moved.</Note> : null}
        {usage.map((item) => (
          <div className="o-row d-stack" key={item.ingredientId}>
            <p className="o-row-title">{item.name}</p>
            <dl className="d-usage">
              {(
                [
                  ['Used', item.consumed],
                  ['Received', item.received],
                  ['Spoiled', item.spoiled],
                  ['Adjusted', item.adjusted],
                ] as const
              ).map(([label, quantity]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd className={Number(quantity) === 0 ? 'quiet' : undefined}>{amount(quantity, item.baseUnit)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </Section>
      <Section title="Prepared food not served">
        {preparedFood.dispositions.length === 0 && preparedFood.unclassified === 0 ? <Note>None.</Note> : null}
        {preparedFood.dispositions.map((entry) => (
          <Fact key={entry.classification} label={dispositionName(entry.classification)} value={entry.portions} />
        ))}
        {preparedFood.unclassified > 0 ? <Fact label="Not classified yet" value={preparedFood.unclassified} tone="warning" /> : null}
      </Section>
      <Section title="Exceptions">
        <Fact label="Raised" value={exceptions.opened} />
        <Fact label="Still open" value={exceptions.stillOpen} tone={exceptions.stillOpen > 0 ? 'warning' : 'neutral'} />
      </Section>
      <Section>
        <Row to={`/orders?day=${review.serviceDay}`} icon="receipt" title="Orders for this day" testId="days-to-orders" />
      </Section>
    </>
  );
}
