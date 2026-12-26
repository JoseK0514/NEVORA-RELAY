// Daily review: one service day at a time, today or earlier.
import { t } from '../../i18n.ts';
import { Icon } from '../../ui/parts.tsx';
import { LoadGate, Row, Screen, Section, useLoad } from '../kit.tsx';
import { Bar } from '../../ui/wait.tsx';
import { useOpenedFrom, useQuery } from '../router.tsx';
import { Fact, Note } from './parts.tsx';
import type { Part } from '../skeleton.tsx';
import type { DailyReview } from './shapes.ts';
import { amount, clockTime, dispositionName, duration, serviceDay, shiftDay, zoneName } from './words.ts';

const REVIEW_SHAPE: Part[] = [{ as: 'facts', title: true, rows: 6, foot: true }, { title: true, rows: 3, detail: 1 }];

export function DaysScreen() {
  const [query, setQuery] = useQuery();
  const day = query.get('day');
  const load = useLoad<DailyReview>('/daily-review', { serviceDay: day });
  const back = useOpenedFrom((path) => path === '/today' || path === '/setup', { to: '/today', label: t('Today') });
  const shown = load.data?.serviceDay ?? day;
  return (
    <Screen title={t('Daily review')} back={back} testId="days">
      {shown || !load.error ? (
        <section className="d-days" aria-label={t('Service day')}>
          <button type="button" className="d-step" aria-label={t('Previous day')} disabled={!shown} onClick={() => shown && setQuery({ day: shiftDay(shown, -1) })} data-testid="day-before">
            <span className="d-flip">
              <Icon name="chevron" />
            </span>
          </button>
          <p aria-live="polite">
            <strong data-testid="service-day">{shown ? serviceDay(shown) : <Bar width="11em" />}</strong>
            {/* Its line is there on every day, so that stepping through them moves nothing. */}
            <span className="quiet small">{load.data?.isToday ? t('Today so far') : '\u00a0'}</span>
          </p>
          <button type="button" className="d-step" aria-label={t('Next day')} disabled={!load.data || load.data.isToday} onClick={() => shown && setQuery({ day: shiftDay(shown, 1) })} data-testid="day-after">
            <Icon name="chevron" />
          </button>
        </section>
      ) : null}
      <LoadGate load={load} waiting={REVIEW_SHAPE}>
        {(review) => <Review review={review} />}
      </LoadGate>
    </Screen>
  );
}

function Review({ review }: { review: DailyReview }) {
  const { kitchen, usage, preparedFood, exceptions, window } = review;
  const start = clockTime(window.cutoff);
  return (
    <>
      <Section title={t('Kitchen')} footer={t('A service day runs from %@ until %@ the next day, %@ time.', start, start, zoneName(window.timezone))} testId="days-kitchen">
        <Fact label={t('Orders')} value={kitchen.orders} testId="days-orders" />
        <Fact label={t('Handoffs')} value={kitchen.handoffs} />
        <Fact label={t('Portions started')} value={kitchen.portionsStarted} />
        <Fact label={t('Remakes')} value={kitchen.remakes} />
        <Fact label={t('Replacements after handoff')} value={kitchen.replacementRuns} />
        <Fact label={t('Canceled orders')} value={kitchen.canceledOrders} />
        {kitchen.averagePrepSeconds !== null ? <Fact label={t('Average start to ready')} value={duration(kitchen.averagePrepSeconds)} /> : null}
      </Section>
      <Section title={t('Stock')}>
        {usage.length === 0 ? <Note>{t('No stock moved.')}</Note> : null}
        {usage.map((item) => (
          <div className="o-row d-stack" key={item.ingredientId}>
            <p className="o-row-title">{item.name}</p>
            <dl className="d-usage">
              {(
                [
                  [t('Used'), item.consumed],
                  [t('Received'), item.received],
                  [t('Spoiled'), item.spoiled],
                  [t('Adjusted'), item.adjusted],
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
      <Section title={t('Prepared food not served')}>
        {preparedFood.dispositions.length === 0 && preparedFood.unclassified === 0 ? <Note>{t('None.')}</Note> : null}
        {preparedFood.dispositions.map((entry) => (
          <Fact key={entry.classification} label={dispositionName(entry.classification)} value={entry.portions} />
        ))}
        {preparedFood.unclassified > 0 ? <Fact label={t('Not classified yet')} value={preparedFood.unclassified} tone="warning" /> : null}
      </Section>
      <Section title={t('Exceptions')}>
        <Fact label={t('Raised')} value={exceptions.opened} />
        <Fact label={t('Still open')} value={exceptions.stillOpen} tone={exceptions.stillOpen > 0 ? 'warning' : 'neutral'} />
      </Section>
      <Section>
        <Row to={`/orders?day=${review.serviceDay}`} icon="receipt" title={t('Orders for this day')} testId="days-to-orders" />
      </Section>
    </>
  );
}
