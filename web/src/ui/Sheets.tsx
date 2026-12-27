import { useState } from 'react';
import { change as changeText, details, displayName, disposition as dispositionName, remakeReason } from '../format.ts';
import { t } from '../i18n.ts';
import { decisionCheck, REPLACEMENT, replacementCheck, type ReplacementLine, replacementLines, shownNote } from '../kitchen.ts';
import { ActionRunner, type Commander, SKIPPED } from '../model.ts';
import type { LiveStore } from '../live.ts';
import type { BoardOrder, Change, Portion } from '../types.ts';
import { ChangeWords, DishWords } from './Dish.tsx';
import { ActionButton, type IconName, Sheet, useStore } from './parts.tsx';
import { SlowNote } from './wait.tsx';

export interface SheetContext {
  model: Commander;
  live: LiveStore;
  /** The board's own runner, for the words that confirm an action after its sheet has closed. */
  board: ActionRunner;
  /** The replacements sent from this screen: the ticket, and the run it had before. They are not news here. */
  ownRuns?: Map<string, number>;
  close: () => void;
}

const DISPOSITIONS = ['waste', 'comped', 'staff_meal', 'served_anyway'];
const reasonValid = (text: string) => text.trim().length >= 3;

function useRunner(): ActionRunner {
  const [runner] = useState(() => new ActionRunner());
  useStore(runner, runner.getVersion);
  return runner;
}

function Refusal({ runner }: { runner: ActionRunner }) {
  const feedback = runner.feedback;
  if (!feedback || feedback.kind !== 'error') return null;
  return (
    <p className="error" role="alert" data-testid="sheet-error">
      <strong>{feedback.title}</strong> {feedback.message}
    </p>
  );
}

/** Says in the sheet why nothing was sent. What was typed stays. */
function refuse(runner: ActionRunner, message: string): never {
  runner.fail(new Error(message), t('Nothing was sent'));
  throw SKIPPED;
}

/** The ticket as the board holds it now, not as it was when a sheet opened. */
const onBoard = (ctx: SheetContext, id: string) => ctx.live.getState().board?.orders.find((o) => o.id === id);

function ReasonField({ value, onChange, suggestions }: { value: string; onChange: (next: string) => void; suggestions: string[] }) {
  return (
    <div className="reason">
      <label className="field">
        <span>{t('Reason')}</span>
        <input value={value} onChange={(event) => onChange(event.target.value)} maxLength={200} aria-describedby="reason-help" data-testid="reason" />
      </label>
      <div className="chips">
        {suggestions.map((suggestion) => (
          <button type="button" key={suggestion} className="chip" aria-pressed={value === suggestion} onClick={() => onChange(suggestion)}>
            {suggestion}
          </button>
        ))}
      </div>
      <p id="reason-help" className="quiet small">
        {t('At least three characters. The reason is kept in the history.')}
      </p>
    </div>
  );
}

function DispositionPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <fieldset className="choices" data-testid="disposition-picker">
      <legend>{t('What happened to the food already made?')}</legend>
      {DISPOSITIONS.map((choice) => (
        <label key={choice} className="choice">
          <input type="radio" name="disposition" value={choice} checked={value === choice} onChange={() => onChange(choice)} />
          <span>{dispositionName(choice)}</span>
        </label>
      ))}
    </fieldset>
  );
}

function FormActions({ confirm, disabled, pending, onConfirm, onCancel }: { confirm: string; disabled: boolean; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="sheet-actions">
      <ActionButton title={t('Cancel')} kind="plain" disabled={pending} onClick={onCancel} />
      <ActionButton title={confirm} pending={pending} disabled={disabled} testId="sheet-confirm" onClick={onConfirm} />
      <SlowNote on={pending} />
    </div>
  );
}

export function decisionTitle(decision: string): string {
  switch (decision) {
    case 'retain':
      return t('Keep as made');
    case 'cancel':
      return t('Stop this item');
    case 'replace':
      return t('Remake with change');
    case 'dismiss':
      return t('Acknowledge');
    case REPLACEMENT:
      return t('Open replacement');
    default:
      return decision;
  }
}

/** What the decision did, for the pass to read once the sheet has closed. */
function decisionDone(decision: string, ticket: string): string {
  switch (decision) {
    case 'retain':
      return t('Ticket %@: kept as made', ticket);
    case 'cancel':
      return t('Ticket %@: item stopped', ticket);
    case 'replace':
      return t('Remake sent for ticket %@', ticket);
    default:
      return t('Ticket %@: change acknowledged', ticket);
  }
}

function decisionReasons(decision: string): string[] {
  switch (decision) {
    case 'retain':
      return [t('Guest is happy to keep it'), t('Already plated')];
    case 'cancel':
      return [t('Guest cancelled it'), t('Out of stock'), t('Entered by mistake')];
    case 'replace':
      return [t('Guest changed the order'), t('Allergy'), t('Entered by mistake')];
    default:
      return [t('Seen, nothing to change')];
  }
}

/** Resolves a change that arrived after cooking started. The server applies the decision. */
export function DecisionSheet({ order, change: opened, decision, ctx }: { order: BoardOrder; change: Change; decision: string; ctx: SheetContext }) {
  const runner = useRunner();
  const [reason, setReason] = useState('');
  const [disposition, setDisposition] = useState('waste');
  /** The change as it reads in the sheet, and the ticket it was read on. A decision is only about these. */
  const [change, setChange] = useState(opened);
  const [saw, setSaw] = useState(order);
  const needsDisposition = decision === 'cancel' || decision === 'replace';

  async function send() {
    let check = decisionCheck(onBoard(ctx, order.id), saw, change, decision);
    if (check.state !== 'send') {
      await ctx.live.refresh();
      check = decisionCheck(onBoard(ctx, order.id), saw, change, decision);
    }
    setSaw(onBoard(ctx, order.id) ?? saw);
    switch (check.state) {
      case 'closed':
        return refuse(runner, t('This change is no longer open, so there was nothing to decide.'));
      case 'remade':
        return refuse(runner, t('This item was remade while this was open. Send again if the change still needs a decision.'));
      case 'changed':
        setChange(check.change);
        return refuse(runner, t('This item changed again while this was open. Read the change, then send your decision.'));
      case 'send': {
        const payload: Record<string, unknown> = { changeId: check.changeId, decision, reason: reason.trim(), expectedOrderVersion: check.version };
        if (needsDisposition) payload.disposition = disposition;
        return ctx.model.command('kitchen.resolveChange', payload);
      }
    }
  }

  async function submit() {
    const ok = await runner.run('decision', send);
    await ctx.live.refresh();
    if (ok) {
      ctx.board.confirm(decisionDone(decision, order.displayReference));
      ctx.close();
    }
  }

  return (
    <Sheet title={decisionTitle(decision)} onClose={() => runner.pending.size === 0 && ctx.close()} testId="decision-sheet">
      <h3>{t('Change on ticket %@', order.displayReference)}</h3>
      <div className="change-words">
        <ChangeWords change={change} />
      </div>
      {needsDisposition ? <DispositionPicker value={disposition} onChange={setDisposition} /> : null}
      <ReasonField value={reason} onChange={setReason} suggestions={decisionReasons(decision)} />
      <p className="quiet small">{t('The reason is kept with the order history.')}</p>
      <Refusal runner={runner} />
      <FormActions confirm={decisionTitle(decision)} disabled={!reasonValid(reason)} pending={runner.isPending('decision')} onConfirm={() => void submit()} onCancel={ctx.close} />
    </Sheet>
  );
}

interface Choice {
  id: string;
  /** What is kept with the order history. Always the same words, whatever language is shown. */
  stored: string;
  icon: IconName;
}

/**
 * One tap says what went wrong with a portion and sends its remake. The spoiled portion is
 * recorded as waste and stays used; the new one uses stock when it is started. A cook sees the
 * two mistakes a cook can report. The pass also has a guest's change, and a way to the full form.
 */
export function MistakeSheet({ order, portion, atPass, other, ctx }: { order: BoardOrder; portion: Portion; atPass: boolean; other: () => void; ctx: SheetContext }) {
  const runner = useRunner();
  // A choice sends at once. It must be a decision, not the end of the tap or the key that opened this.
  const [opened] = useState(() => performance.now());
  const choices: Choice[] = [
    { id: 'dropped', stored: 'Dropped', icon: 'dropped' },
    { id: 'made_wrong', stored: 'Made wrong', icon: 'wrong' },
  ];
  if (atPass) choices.push({ id: 'guest_change', stored: 'Guest change', icon: 'pencil' });
  const busy = runner.pending.size > 0;

  async function send(choice: Choice) {
    // The versions sent are the ones the board holds now, not the ones this sheet opened with.
    const now = ctx.live.getState().board?.orders.find((o) => o.id === order.id);
    const current = now?.portions.find((p) => p.attemptId === portion.attemptId);
    if (!now?.run || !current) {
      // The portion left the board while this was open: there is nothing to remake any more.
      await ctx.live.refresh();
      ctx.close();
      ctx.board.fail(new Error(t('This item is no longer on the board, so there was nothing to remake.')), t('Nothing was sent'));
      return;
    }
    const payload: Record<string, unknown> = { attemptId: current.attemptId, expectedOrderVersion: now.version, expectedRunVersion: now.run.version, expectedAttemptVersion: current.version };
    if (atPass) {
      payload.reason = choice.stored;
      payload.disposition = 'waste';
    } else {
      payload.kind = choice.id;
    }
    const ok = await runner.run(choice.id, () => ctx.model.command(atPass ? 'kitchen.remake' : 'kitchen.reportMistake', payload));
    await ctx.live.refresh();
    if (ok) {
      ctx.board.confirm(t('Remake sent for ticket %@', order.displayReference));
      ctx.close();
    }
  }

  return (
    <Sheet title={t('Ticket %@', order.displayReference)} onClose={() => !busy && ctx.close()} testId="mistake-sheet">
      <h3>{t('What happened to 1 %@?', displayName(portion))}</h3>
      {portion.modifiers.length > 0 || shownNote(portion) ? (
        <div className="change-words">
          <DishWords modifiers={portion.modifiers} note={portion.note} />
        </div>
      ) : null}
      <div className="stack">
        {choices.map((choice) => (
          <ActionButton key={choice.id} title={remakeReason(choice.stored)} icon={choice.icon} kind="plain" pending={runner.isPending(choice.id)} disabled={busy} testId={`mistake-choice-${choice.id}`} since={opened} onClick={() => void send(choice)} />
        ))}
        {atPass ? <ActionButton title={t('Something else…')} icon="dots" kind="plain" disabled={busy} hint={t('Type a reason or choose what happened to the food')} testId="mistake-choice-other" since={opened} onClick={other} /> : null}
      </div>
      <p className="quiet small">{t('The first one is recorded as waste. A new one goes to the kitchen and uses stock when it is started.')}</p>
      <Refusal runner={runner} />
      <div className="sheet-actions">
        <ActionButton title={t('Cancel')} kind="plain" disabled={busy} onClick={ctx.close} />
      </div>
    </Sheet>
  );
}

/** The full remake form, for a reason or an outcome the one-tap choices do not cover. */
export function RemakeSheet({ order, portion, ctx }: { order: BoardOrder; portion: Portion; ctx: SheetContext }) {
  const runner = useRunner();
  const [reason, setReason] = useState('');
  const [disposition, setDisposition] = useState('waste');

  async function submit() {
    const now = ctx.live.getState().board?.orders.find((o) => o.id === order.id);
    const current = now?.portions.find((p) => p.attemptId === portion.attemptId);
    if (!now?.run || !current) {
      await ctx.live.refresh();
      ctx.close();
      ctx.board.fail(new Error(t('This item is no longer on the board, so there was nothing to remake.')), t('Nothing was sent'));
      return;
    }
    const ok = await runner.run('remake', () =>
      ctx.model.command('kitchen.remake', {
        attemptId: current.attemptId,
        reason: reason.trim(),
        disposition,
        expectedOrderVersion: now.version,
        expectedRunVersion: now.run?.version,
        expectedAttemptVersion: current.version,
      }),
    );
    await ctx.live.refresh();
    if (ok) {
      ctx.board.confirm(t('Remake sent for ticket %@', order.displayReference));
      ctx.close();
    }
  }

  return (
    <Sheet title={t('Remake')} onClose={() => runner.pending.size === 0 && ctx.close()} testId="remake-sheet">
      <h3>{t('Ticket %@', order.displayReference)}</h3>
      <div className="change-words">
        <strong>{displayName(portion)}</strong>
        <DishWords modifiers={portion.modifiers} note={portion.note} />
      </div>
      <DispositionPicker value={disposition} onChange={setDisposition} />
      <ReasonField value={reason} onChange={setReason} suggestions={[t('Dropped'), t('Overcooked'), t('Undercooked'), t('Made wrong'), t('Sent back by guest')]} />
      <p className="quiet small">{t('A new portion is queued and uses stock again when it is started.')}</p>
      <Refusal runner={runner} />
      <FormActions confirm={t('Remake')} disabled={!reasonValid(reason)} pending={runner.isPending('remake')} onConfirm={() => void submit()} onCancel={ctx.close} />
    </Sheet>
  );
}

/** Opens a new run for an order that was already handed off. The first handoff stays in the history. */
export function ReplacementSheet({ order, ctx }: { order: BoardOrder; ctx: SheetContext }) {
  const runner = useRunner();
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const lines = replacementLines(order);
  // Two lines may have one name: what tells them apart is said with it.
  const spoken = (line: ReplacementLine) => [line.name, ...details(line.modifiers, line.note).map((d) => d.text)].join(' · ');
  const reasons = order.changes.some((change) => change.lines?.length)
    ? [t('Guest changed the order'), t('Allergy'), t('Missing from the order')]
    : [t('Dropped by guest'), t('Sent back by guest'), t('Wrong item served'), t('Missing from the order')];
  /** The ticket as the person last saw it. */
  const [saw, setSaw] = useState(order);
  const total = Object.values(quantities).reduce((sum, n) => sum + n, 0);
  const set = (id: string, value: number) => setQuantities((q) => ({ ...q, [id]: value }));

  async function send() {
    const items = Object.entries(quantities)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([orderLineId, n]) => ({ orderLineId, quantity: String(n) }));
    const now = onBoard(ctx, order.id);
    const check = replacementCheck(now, saw);
    setSaw(now ?? saw);
    if (check.state === 'reopened') return refuse(runner, t('This ticket went back to the kitchen while this was open. Check it before you send more.'));
    if (check.state === 'changed') return refuse(runner, `${check.changes.map(changeText).join(' ')} ${t('Send again if the replacement is still right.')}`);
    // Noted before it is sent: the board may show it sooner than the answer is here.
    ctx.ownRuns?.set(order.id, now?.run?.generation ?? 0);
    try {
      return await ctx.model.command('kitchen.openReplacementRun', { orderId: order.id, items, reason: reason.trim(), expectedOrderVersion: check.version });
    } catch (error) {
      ctx.ownRuns?.delete(order.id);
      throw error;
    }
  }

  async function submit() {
    const ok = await runner.run('replacement', send);
    await ctx.live.refresh();
    if (ok) {
      ctx.board.confirm(t('Replacement for ticket %@ sent to the kitchen', order.displayReference));
      ctx.close();
    }
  }

  return (
    <Sheet title={t('Open replacement')} onClose={() => runner.pending.size === 0 && ctx.close()} testId="replacement-sheet">
      <h3>{t('What needs to be made again for ticket %@?', order.displayReference)}</h3>
      <ul className="steppers">
        {lines.map((line) => {
          const value = quantities[line.id] ?? 0;
          return (
            <li key={line.id} data-testid={`replacement-qty-${line.name}`}>
              <span className="stepper-words">
                <span aria-live="polite">{t('%lld × %@', value, line.name)}</span>
                <DishWords modifiers={line.modifiers} note={line.note} />
              </span>
              <span className="stepper">
                <button type="button" className="key key-quiet" aria-label={`${t('Fewer')}: ${spoken(line)}`} disabled={value <= 0} onClick={() => set(line.id, value - 1)}>
                  −
                </button>
                <button type="button" className="key key-quiet" aria-label={`${t('More')}: ${spoken(line)}`} disabled={value >= line.most} onClick={() => set(line.id, value + 1)}>
                  +
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      <ReasonField value={reason} onChange={setReason} suggestions={reasons} />
      <p className="quiet small">{t('The kitchen makes these again for the same sale, and they use stock again when started. The first handoff stays in the order history.')}</p>
      <Refusal runner={runner} />
      <FormActions confirm={t('Send')} disabled={total === 0 || !reasonValid(reason)} pending={runner.isPending('replacement')} onConfirm={() => void submit()} onCancel={ctx.close} />
    </Sheet>
  );
}
