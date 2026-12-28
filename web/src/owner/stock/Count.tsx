import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ApiError } from '../../api.ts';
import { t } from '../../i18n.ts';
import type { ActionRunner } from '../../model.ts';
import { ActionButton, Banner, Sheet } from '../../ui/parts.tsx';
import { SlowNote } from '../../ui/wait.tsx';
import { DISCARDED } from '../day/words.ts';
import { ConfirmSheet, FormSheet, type Loaded, Row, Section, useActions, useOwner } from '../kit.tsx';
import { display, entryUnits, parseInput } from '../quantity.ts';
import { againText, type Answer, CountSession, type Step, type StockMoves, movesText, unfinishedCount } from './count.ts';
import { AmountField, giveBack, Remark } from './parts.tsx';
import type { IngredientDetail, StockCount } from './types.ts';
import { countFinalized, countSaved, withOnHand } from './words.ts';

type End = Exclude<Step, { kind: 'ask' }>;

interface Counting {
  /** Count was pressed. */
  begin: () => void;
  /** Its answer is on its way. */
  pending: boolean;
  /** A count that waits for its amount, or for somebody who may finalize it. */
  section: ReactNode;
  sheets: ReactNode;
}

/** Counting one ingredient: from the button, over the sheet, to what is said once it is closed. */
export function useCounting(ingredientId: string, load: Loaded<IngredientDetail>, runner: ActionRunner): Counting {
  const owner = useOwner();
  /** The count whose sheet is open. */
  const [session, setSession] = useState<CountSession | null>(null);
  /** The last one opened here. The page does not show it as a count left open while it is at work. */
  const [own, setOwn] = useState<CountSession | null>(null);
  /** A count somebody left open, in the way of a new one. */
  const [unfinished, setUnfinished] = useState<StockCount | null>(null);
  const [discarding, setDiscarding] = useState<StockCount | null>(null);
  /** What was pressed to count. */
  const pressed = useRef<Element | null>(null);
  /** Dropping a canceled count. The next one waits for it. */
  const closing = useRef<Promise<unknown>>(Promise.resolve());

  // The page is left with the sheet open: nobody can finish that count any more.
  const atWork = useRef<CountSession | null>(null);
  useEffect(() => () => void atWork.current?.discard(), []);

  const detail = load.data;
  const path = `/inventory/${encodeURIComponent(ingredientId)}`;
  const finalizes = owner.can('inventory.correct');
  const server = {
    send: (command: string, payload: Record<string, unknown>) => owner.command(command, payload),
    read: (before: number | null) => owner.get<IngredientDetail>(path, { limit: '200', ...(before === null ? {} : { beforeSequence: String(before) }) }),
  };
  const openIn = (counts: StockCount[]) => counts.find((c) => c.status === 'open' && !own?.covers(c)) ?? null;
  const open = detail ? openIn(detail.counts) : null;

  const show = (next: CountSession) => {
    atWork.current = next;
    setOwn(next);
    setSession(next);
  };
  /** The count is open on the server before its sheet is: from then on nothing that moves is missed. */
  const start = async (old: StockCount | null = null) => {
    await closing.current;
    const came: { started?: CountSession; taken?: StockCount | null } = {};
    await runner.run('open-count', async () => {
      try {
        came.started = await CountSession.start(ingredientId, finalizes, server, old?.id ?? null);
      } catch (error) {
        // Somebody opened it since this page was read.
        if (error instanceof ApiError && error.code === 'COUNT_ALREADY_OPEN') came.taken = openIn((await server.read(null)).counts);
        if (!came.taken) throw error;
      }
    });
    // The button is drawn as one that can be pressed again before it is given the keyboard.
    flushSync(() => {});
    giveBack(pressed.current);
    if (came.started) show(came.started);
    if (came.taken) {
      setUnfinished(came.taken);
      void load.reload();
    }
  };
  const begin = () => {
    pressed.current = document.activeElement;
    if (!open) return void start();
    // Their own, with nothing typed: the page was closed in the middle of it. There is nothing to lose.
    if (open.observedQuantity === null && open.openedBy === owner.state.session?.user.displayName) void start(open);
    else setUnfinished(open);
  };
  /** The sheet is gone: say what came of it, and drop the count if nothing did. */
  const close = (end: End | null) => {
    const unit = detail?.ingredient.baseUnit ?? '';
    const over = session;
    atWork.current = null;
    setSession(null);
    if (end?.kind === 'saved') {
      const result = { adjustment: end.adjustment, onHand: end.onHand };
      const what = end.earlier ? t('Your first amount, %@, was already saved. To change it, count again.', end.earlier) : countSaved(result, unit);
      runner.confirm(end.waits ? t('Counted amount saved. An owner or manager finalizes it.') : withOnHand(what, result, unit));
    } else if (end) runner.fail(new Error(againText(end.why)), t('Nothing was saved'));
    closing.current = (async () => {
      // If it could not be dropped, it is shown as the count it is: still open.
      if (over && !(await over.discard())) setOwn(null);
    })();
  };
  const finalize = async (count: StockCount) => {
    let result: Record<string, unknown> | undefined;
    const ok = await runner.run('finalize', async () => {
      result = (await owner.command('inventory.finalizeCount', { countId: count.id })).result;
    });
    if (ok) runner.confirm(countFinalized(result, detail?.ingredient.baseUnit ?? ''));
  };

  return {
    begin,
    pending: runner.isPending('open-count'),
    section:
      open && detail ? (
        <OpenCount
          count={open}
          unit={detail.ingredient.baseUnit}
          finalizing={runner.isPending('finalize')}
          onFinalize={() => void finalize(open)}
          onEnter={() => show(CountSession.resume(open, ingredientId, finalizes, server))}
          onDiscard={() => setDiscarding(open)}
        />
      ) : null,
    sheets: detail ? (
      <>
        {session ? <CountSheet session={session} detail={detail} onClose={close} /> : null}
        {unfinished ? (
          <ConfirmSheet
            title={t('This count isn’t finished')}
            message={unfinishedCount(unfinished.openedBy, unfinished.observedQuantity === null ? null : display(unfinished.observedQuantity, detail.ingredient.baseUnit))}
            confirm={t('Start over')}
            act={() => {}}
            done={() => void start(unfinished)}
            onClose={() => setUnfinished(null)}
          />
        ) : null}
        {discarding ? (
          <ConfirmSheet
            title={t('Discard this count?')}
            message={t('On hand stays as it is. Relay doesn’t use what you counted.')}
            confirm={t('Discard count')}
            cancel={t('Keep counting')}
            act={() => owner.command('inventory.voidCount', { countId: discarding.id, reason: DISCARDED })}
            done={() => runner.confirm(t('Count discarded. On hand stays as it was.'))}
            onClose={() => setDiscarding(null)}
          />
        ) : null}
      </>
    ) : null,
  };
}

/**
 * Type what is on the shelf and save. If something moved this ingredient meanwhile, it asks once
 * whether that is in the amount. Nobody has to know beforehand that it would.
 */
function CountSheet({ session, detail, onClose }: { session: CountSession; detail: IngredientDetail; onClose: (end: End | null) => void }) {
  const { ingredient, conversions } = detail;
  const runner = useActions();
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState(ingredient.baseUnit);
  const [asked, setAsked] = useState<StockMoves | null>(null);
  const end = useRef<End | null>(null);
  const typed = parseInput(quantity);
  const save = async () => {
    if (typed === null) return false;
    await runner.run('count', async () => {
      const step = await session.save(typed, unit);
      if (step.kind === 'ask') setAsked(step.moves);
      else end.current = step;
    });
    return end.current !== null;
  };
  const answered = (step: Step) => {
    if (step.kind === 'ask') return setAsked(step.moves);
    // The question first, then the sheet under it: the keyboard goes back the way it came.
    flushSync(() => setAsked(null));
    onClose(step);
  };
  const units = entryUnits(
    ingredient.baseUnit,
    conversions.map((c) => c.fromUnit),
  );
  return (
    <>
      <FormSheet title={t('Count')} confirm={t('Save')} disabled={typed === null} runner={runner} submit={save} onClose={() => onClose(end.current)} testId="stock-sheet">
        <p className="s-about">{ingredient.name}</p>
        <AmountField label={t('Quantity')} value={quantity} onChange={setQuantity} unit={unit} units={units} onUnit={setUnit} hint={t('Count everything on the shelf. What is held for tickets is part of it.')} testId="quantity-field" />
      </FormSheet>
      {asked ? <MovedQuestion question={movesText(asked, ingredient.baseUnit)} answer={(answer) => session.answer(answer)} done={answered} /> : null}
    </>
  );
}

/** Whether what moved is in the amount or not. Closing it without an answer is not knowing. */
function MovedQuestion({ question, answer, done }: { question: string; answer: (answer: Answer) => Promise<Step>; done: (step: Step) => void }) {
  const runner = useActions();
  const refusal = runner.feedback?.kind === 'error' ? runner.feedback.message : null;
  const busy = runner.pending.size > 0;
  const notSure = () => {
    if (!busy) done({ kind: 'again', why: 'notSure' });
  };
  const choose = async (which: Answer) => {
    const button = document.activeElement;
    const came: { step?: Step } = {};
    await runner.run(which, async () => {
      came.step = await answer(which);
    });
    if (came.step) return done(came.step);
    // It did not get through: the same button is where to try again.
    flushSync(() => {});
    giveBack(button);
  };
  return (
    <Sheet title={question} alert onClose={notSure} testId="count-moved" describedBy="count-moved-question">
      {refusal ? <Banner tone="critical" text={refusal} testId="form-refusal" /> : null}
      <p id="count-moved-question">{t('Did you count before or after?')}</p>
      <div className="s-answers">
        <ActionButton title={t('Before')} pending={runner.isPending('before')} disabled={busy} onClick={() => void choose('before')} testId="count-before" />
        <ActionButton title={t('After')} pending={runner.isPending('after')} disabled={busy} onClick={() => void choose('after')} testId="count-after" />
        <ActionButton title={t('Not sure')} kind="plain" disabled={busy} onClick={notSure} testId="count-not-sure" />
      </div>
      <SlowNote on={busy} />
    </Sheet>
  );
}

function OpenCount({ count, unit, finalizing, onFinalize, onEnter, onDiscard }: { count: StockCount; unit: string; finalizing: boolean; onFinalize: () => void; onEnter: () => void; onDiscard: () => void }) {
  const owner = useOwner();
  const counted = count.observedQuantity;
  const finalizes = counted !== null && owner.can('inventory.correct');
  return (
    <Section title={t('Count in progress')} testId="count-open" footer={counted === null ? undefined : t('Relay keeps what you received or used after the count started.')}>
      {counted !== null ? <Row title={t('Counted')} value={display(counted, unit)} testId="count-observed" /> : null}
      {counted !== null && count.timing === 'ambiguous' ? <Remark icon="question" tone="warning">{t('Stock moved during the count and it’s unclear whether it was included.')}</Remark> : null}
      {count.openedBy ? <Row title={t('Counted by')} value={count.openedBy} testId="count-by" /> : null}
      {counted !== null && !finalizes ? <Remark icon="info">{t('An owner or manager finalizes this count.')}</Remark> : null}
      {owner.can('inventory.manage') ? (
        <div className="s-inset s-inset-row">
          {finalizes ? <ActionButton title={t('Finalize count')} icon="seal" pending={finalizing} onClick={onFinalize} testId="count-finalize" /> : null}
          <ActionButton title={counted === null ? t('Enter counted amount') : t('Change counted amount')} icon="pencil" kind={counted === null ? 'action' : 'plain'} onClick={onEnter} testId="count-record" />
        </div>
      ) : null}
      {/* Last, and apart from the two that people come here for. */}
      {owner.can('inventory.manage') ? (
        <div className="s-inset">
          <ActionButton title={t('Discard this count')} kind="plain" onClick={onDiscard} testId="count-discard" />
        </div>
      ) : null}
    </Section>
  );
}
