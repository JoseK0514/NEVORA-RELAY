// The setup checklist: four steps until the kitchen is live, and then the stock. Its progress lives on
// the server, so it survives closing the page and continues on any device.
import { t } from '../../i18n.ts';
import { Icon } from '../../ui/parts.tsx';
import { Screen, Section, useLoad, useOwner } from '../kit.tsx';
import { Link } from '../router.tsx';
import { toMore, useBackToSetup } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import type { SetupProgress } from './shapes.ts';
import { groupAddress, groupTitle, kitchenGroups, OPENS_STEP, type SetupGroup, stockGroups, whatIsLeft, whereSetupStands } from './steps.ts';

const SHAPE: Part[] = [{ as: 'line' }, { rows: 4, icon: true, detail: 1 }, { title: true, rows: 2, icon: true, detail: 1, foot: true }];

export function ChecklistScreen() {
  const load = useLoad<SetupProgress>('/setup');
  const back = useBackToSetup(toMore);
  return (
    <Screen title={t('Setup checklist')} back={back} load={load} waiting={SHAPE} testId="checklist">
      {(setup) => {
        const kitchen = kitchenGroups(setup);
        const stock = stockGroups(setup);
        const next = [...kitchen, ...stock].find((group) => !group.done);
        return (
          <>
            <p className="d-standing" data-testid="setup-progress">
              {whereSetupStands(setup)}
            </p>
            <Section>
              {kitchen.map((group) => (
                <Step key={group.key} group={group} next={group === next} />
              ))}
            </Section>
            <Section title={t('Then your stock')} footer={t('An item without a recipe still goes to the kitchen.')}>
              {stock.map((group) => (
                <Step key={group.key} group={group} next={group === next} />
              ))}
            </Section>
          </>
        );
      }}
    </Screen>
  );
}

function Step({ group, next }: { group: SetupGroup; next: boolean }) {
  const { key, done } = group;
  const left = whatIsLeft(group);
  const opens = useOwner().canAny(OPENS_STEP[key]);
  const words = (
    <>
      <span className={`o-icon ${done ? 'tone-good' : next ? 'tone-info' : ''}`}>
        <Icon name={done ? 'done' : next ? 'next' : 'circle'} size={24} />
      </span>
      <span className="o-words">
        <span className="o-row-title">{groupTitle(key)}</span>
        {left ? <span className={next ? 'd-do' : 'o-row-detail'}>{left}</span> : null}
      </span>
      <span className="sr-only">{done ? t('Done') : next ? t('Next step') : t('Not done')}</span>
    </>
  );
  // Someone who may not do a step still reads how far it is.
  if (!opens) {
    return (
      <div className="o-row" data-testid={`setup-${key}`}>
        {words}
      </div>
    );
  }
  return (
    <Link to={groupAddress(key)} className="o-row o-row-link" data-testid={`setup-${key}`}>
      {words}
      <Icon name="chevron" size={16} />
    </Link>
  );
}
