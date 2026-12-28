// What one service day came to: today in full, or an earlier day in place on Today.
import { t } from '../../i18n.ts';
import { Row, Screen, Section, useLoad } from '../kit.tsx';
import { Fact, Note } from './parts.tsx';
import type { Part } from '../skeleton.tsx';
import type { DailyReview } from './shapes.ts';
import { amount, clockTime, dispositionName, duration, serviceDay, zoneCity } from './words.ts';

const REVIEW_SHAPE: Part[] = [{ rows: 1, icon: true }, { as: 'facts', title: true, rows: 6, foot: true }, { title: true, rows: 3, detail: 1 }];

/** Everything the server adds up for today: what an earlier day shows in place on Today. */
export function ReportScreen() {
  const load = useLoad<DailyReview>('/daily-review');
  return (
    <Screen title={t('Full report')} back={{ to: '/today', label: t('Today') }} load={load} waiting={REVIEW_SHAPE} testId="report">
      {(review) => (
        <>
          <p className="d-standing" data-testid="report-day">
            {serviceDay(review.serviceDay)}
          </p>
          <Review review={review} />
        </>
      )}
    </Screen>
  );
}

/** What one service day came to. */
export function Review({ review }: { review: DailyReview }) {
  const { kitchen, usage, preparedFood, exceptions, window } = review;
  const start = clockTime(window.cutoff);
  return (
    <>
      <Section>
        <Row to={`/orders?day=${review.serviceDay}`} icon="receipt" title={t('Orders for this day')} testId="days-to-orders" />
      </Section>
      <Section title={t('Kitchen')} footer={t('A service day runs from %@ until %@ the next day, %@ time.', start, start, zoneCity(window.timezone))} testId="days-kitchen">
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
      <Section title={t('Problems')}>
        <Fact label={t('New problems')} value={exceptions.opened} />
        <Fact label={t('Not solved')} value={exceptions.stillOpen} tone={exceptions.stillOpen > 0 ? 'warning' : 'neutral'} />
      </Section>
    </>
  );
}
