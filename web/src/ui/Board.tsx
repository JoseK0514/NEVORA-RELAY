import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { clock, counted, change as changeText, displayName, humanize, modifier, oneLine, quantity, remakeReason, serviceType } from '../format.ts';
import { t } from '../i18n.ts';
import { contributes, defaultTargetMinutes, isReplacement, missing, passGroups, type PassGroup, shownNote, spansStations, type StationGroup, stationGroups, type Total, totals, tripName, undoable, visibleOrders, type Entry } from '../kitchen.ts';
import type { LiveState, LiveStore } from '../live.ts';
import { ActionRunner, type Commander, SKIPPED, type Workspace } from '../model.ts';
import type { Slot } from '../slots.ts';
import type { BoardOrder, Change, Portion, Task } from '../types.ts';
import { Messages, Toast, useConfirmations, useMessages } from './messages.tsx';
import { ActionButton, Badge, Banner, Elapsed, EnvironmentBadge, Icon, type IconName, Sheet, TicketTarget, type Tone, useNow, useStore } from './parts.tsx';
import { DecisionSheet, decisionTitle, MistakeSheet, RemakeSheet, ReplacementSheet, type SheetContext } from './Sheets.tsx';
import { Bar, Loading, Retry, SlowNote, useGlide, useInterrupted, useSlots, useSteadyHeight } from './wait.tsx';

type BoardSheet =
  | { kind: 'decision'; order: BoardOrder; change: Change; decision: string }
  | { kind: 'mistake'; order: BoardOrder; portion: Portion }
  | { kind: 'remake'; order: BoardOrder; portion: Portion }
  | { kind: 'replacement'; order: BoardOrder };

interface BoardProps {
  model: Commander;
  live: LiveStore;
  workspace: Workspace;
  mode: 'station' | 'expediter';
  environment: string | null;
  /** On a shared screen: hands it to the next person. Left out where the board is one part of a page. */
  lock?: () => Promise<void>;
}

export function Board({ model, live, workspace, mode, environment, lock }: BoardProps) {
  const state = useStore(live, live.getState);
  const [runner] = useState(() => new ActionRunner());
  useStore(runner, runner.getVersion);
  const [sheet, setSheet] = useState<BoardSheet | null>(null);
  const [showsHandedOff, setShowsHandedOff] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState({ text: '', id: 0 });
  const announce = (text: string) => setAnnouncement((last) => ({ text, id: last.id + 1 }));
  const [locking, setLocking] = useState(false);
  const known = useRef<Set<string> | null>(null);

  const board = state.board;
  const orders = useMemo(() => (board ? visibleOrders(board.orders, mode) : []), [board, mode]);
  const done = useMemo(() => (board && mode === 'expediter' ? board.orders.filter((o) => o.readiness === 'handed_off') : []), [board, mode]);
  const slots = useSlots(orders);
  const doneSlots = useMemo(() => done.map((item) => ({ item, gone: false })), [done]);
  const stationTotals = useMemo(() => (mode === 'station' ? totals(orders) : []), [orders, mode]);

  // A total that reached zero has no tickets left to point at.
  useEffect(() => {
    if (highlighted && !stationTotals.some((total) => total.key === highlighted)) setHighlighted(null);
  }, [highlighted, stationTotals]);

  // A ticket that was not on the board a moment ago is announced, so it is noticed without
  // watching the screen. The tickets already there when the board first loads are not.
  useEffect(() => {
    if (!board) return;
    const now = orders.map((o) => o.displayReference);
    const before = known.current;
    known.current = new Set(now);
    if (!before) return;
    const added = now.filter((reference) => !before.has(reference));
    if (added.length === 0) return;
    const text = added.length === 1 ? t('New ticket %@', added[0] ?? '') : t('%lld new tickets', added.length);
    setAnnouncement((last) => ({ text, id: last.id + 1 }));
  }, [board, orders]);

  // On a kitchen screen its bar says what an action did; inside the owner's page, the page does.
  const page = useMessages();
  const [own] = useState(() => new Messages());
  useConfirmations(runner, page ?? own);
  const feedback = runner.feedback;

  /** One tap, for one portion or for a whole row: every portion is sent, and the result is said once. */
  function send(type: string, order: BoardOrder, tasks: Task[], name: string) {
    let sent = 0;
    const answers = tasks.map((task) =>
      runner.enqueue(order.id, task.id, async () => {
        const now = live.getState().board?.orders.find((o) => o.id === order.id);
        const portion = now?.portions.find((p) => p.tasks.some((other) => other.id === task.id));
        if (!now?.run || !portion) {
          // The ticket left the board while this waited its turn: nothing to send.
          await live.refresh();
          throw SKIPPED;
        }
        try {
          await model.command(type, { taskId: task.id, expectedOrderVersion: now.version, expectedRunVersion: now.run.version, expectedAttemptVersion: portion.version });
          sent += 1;
        } finally {
          // Whatever the outcome, show what the server now holds before the next action is sent.
          await live.refresh();
        }
      }),
    );
    void Promise.all(answers).then(() => {
      if (sent < tasks.length) return;
      keepFocus(tasks[0]?.id);
      // Taking a Start back is the one step a cook should see confirmed in words. The others show
      // on the row itself, at once; a screen reader is told.
      if (type === 'kitchen.undoStart') runner.confirm(t('Start undone on ticket %@', order.displayReference));
      else if (type === 'kitchen.startTask') announce(t('Ticket %@: %@ started', order.displayReference, name));
      else if (type === 'kitchen.readyTask') announce(t('Ticket %@: %@ ready', order.displayReference, name));
      else if (type === 'kitchen.recallTask') announce(t('Ticket %@: %@ not ready', order.displayReference, name));
    });
  }

  function handoff(order: BoardOrder) {
    void runner.enqueue(
      order.id,
      `handoff-${order.id}`,
      async () => {
        const now = live.getState().board?.orders.find((o) => o.id === order.id);
        if (!now?.run) {
          await live.refresh();
          throw SKIPPED;
        }
        try {
          await model.command('kitchen.handoff', { runId: now.run.id, expectedOrderVersion: now.version, expectedRunVersion: now.run.version });
        } finally {
          await live.refresh();
        }
      },
      t('Order %@ handed off', order.displayReference),
    );
  }

  const stations = board?.stations.map((s) => s.label).join(' + ') ?? '';
  // The station's name comes with the board: until then its place is held, not filled with half a title.
  const waiting = !board && state.boardAvailable && !state.boardError;
  const title = mode === 'expediter' ? t('Pass · %@', workspace.userName) : stations ? `${stations} · ${workspace.userName}` : workspace.userName;
  // The page around an embedded board has its own <main>.
  const Tickets = lock ? 'main' : 'div';
  const ctx: SheetContext = { model, live, board: runner, close: () => setSheet(null) };
  const grid = (list: Slot<BoardOrder>[]) => (
    <TicketGrid slots={list}>
      {list.map(({ item: order, gone }) =>
        mode === 'station' ? (
          <StationTicket
            key={order.id}
            order={order}
            gone={gone}
            runner={runner}
            highlighted={highlighted !== null && contributes(order, highlighted)}
            canReport={workspace.can('kitchen.work')}
            clockOffset={state.serverClockOffset}
            act={(tasks, type, name) => send(type, order, tasks, name)}
            report={(portion) => setSheet({ kind: 'mistake', order, portion })}
          />
        ) : (
          <PassTicket key={order.id} order={order} gone={gone} workspace={workspace} runner={runner} handoff={() => handoff(order)} present={setSheet} />
        ),
      )}
    </TicketGrid>
  );
  // Nothing to show only once the last ticket has been seen leaving.
  const empty = slots.length === 0 && done.length === 0;
  const leave = () => {
    setLocking(true);
    void lock?.();
  };

  return (
    <TicketTarget value={board?.targetTicketMinutes ?? defaultTargetMinutes}>
      <div className="board">
        <div className="board-top">
          {lock ? (
            <TopBar live={live} timeZone={workspace.location.timezone} title={title} known={mode === 'expediter' || !waiting} environment={environment} toast={page ? null : <Toast messages={own} rises />}>
              <ActionButton title={t('Lock')} icon="lock" kind="plain" small pending={locking} testId="lock-device" onClick={leave} />
            </TopBar>
          ) : null}
          <StatusBar state={state} live={live} strip={mode === 'station' && (waiting || slots.length > 0)} totals={stationTotals} highlighted={highlighted} setHighlighted={setHighlighted} />
        </div>
        <Tickets className="tickets">
          {!board ? (
            !state.boardAvailable ? (
              <Empty title={t('No kitchen access')} text={t('Your role doesn’t include the kitchen board.')} icon="lock" />
            ) : state.boardError ? (
              <div className="empty" role="alert">
                <h2>{t('Couldn’t load')}</h2>
                <p>{state.boardError}</p>
                <Retry again={() => live.refresh()} />
              </div>
            ) : (
              <BoardSkeleton pass={mode === 'expediter'} />
            )
          ) : empty ? (
            <Empty title={mode === 'station' ? t('No tickets for this station') : t('Nothing at the pass')} text={t('New tickets appear here on their own when the POS releases them.')} icon="done" testId="board-empty" />
          ) : (
            <>
              {mode === 'expediter' ? (
                slots.length === 0 ? (
                  <p className="quiet" data-testid="board-clear">
                    <Icon name="done" /> {t('Nothing waiting at the pass')}
                  </p>
                ) : (
                  <PassSummary orders={orders} />
                )
              ) : null}
              {grid(slots)}
              {done.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="button button-plain button-small"
                    aria-expanded={showsHandedOff}
                    title={t('Handed-off tickets stay here for replacements')}
                    onClick={() => setShowsHandedOff((shown) => !shown)}
                    data-testid="handed-off-toggle"
                  >
                    <span className={showsHandedOff ? 'turned' : ''}>
                      <Icon name="chevron" />
                    </span>
                    <span>{showsHandedOff ? t('Hide handed off (%lld)', done.length) : t('Show handed off (%lld)', done.length)}</span>
                  </button>
                  {showsHandedOff ? grid(doneSlots) : null}
                </>
              ) : null}
            </>
          )}
        </Tickets>
        <div className="sr-only" role="status" aria-live="polite" data-testid="announcement">
          <span key={announcement.id}>{announcement.text}</span>
        </div>
        <SlowNote on={runner.pending.size > 0 || locking} />
        {feedback?.kind === 'error' ? (
          <Sheet title={feedback.title ?? t('Couldn’t do that')} onClose={() => runner.dismiss()} testId="refusal" alert>
            <p data-testid="refusal-message">{feedback.message}</p>
            <div className="sheet-actions">
              <ActionButton title={t('OK')} onClick={() => runner.dismiss()} testId="refusal-ok" />
            </div>
          </Sheet>
        ) : null}
        {sheet?.kind === 'decision' ? <DecisionSheet order={sheet.order} change={sheet.change} decision={sheet.decision} ctx={ctx} /> : null}
        {sheet?.kind === 'mistake' ? (
          <MistakeSheet order={sheet.order} portion={sheet.portion} atPass={mode === 'expediter'} other={() => setSheet({ kind: 'remake', order: sheet.order, portion: sheet.portion })} ctx={ctx} />
        ) : null}
        {sheet?.kind === 'remake' ? <RemakeSheet order={sheet.order} portion={sheet.portion} ctx={ctx} /> : null}
        {sheet?.kind === 'replacement' ? <ReplacementSheet order={sheet.order} ctx={ctx} /> : null}
      </div>
    </TicketTarget>
  );
}

/** Start turns into Ready under the same finger; for a keyboard, the row's next step takes the focus the last one had. */
function keepFocus(taskId: string | undefined): void {
  requestAnimationFrame(() => {
    if (!taskId || document.activeElement !== document.body) return;
    const row = document.querySelector(`[data-tasks~="${CSS.escape(taskId)}"]`);
    (row?.querySelector<HTMLElement>('.button:not(.undo, :disabled)') ?? row?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
  });
}

function Empty({ title, text, icon, testId }: { title: string; text: string; icon: IconName; testId?: string }) {
  return (
    <div className="empty" data-testid={testId}>
      <span className="empty-mark" aria-hidden="true">
        <Icon name={icon} size={34} />
      </span>
      <h2>{title}</h2>
      <p className="quiet">{text}</p>
    </div>
  );
}

interface StatusBarProps {
  state: LiveState;
  live: LiveStore;
  /** Whether there is a list of what is left to make; it keeps its place when nothing is. */
  strip: boolean;
  totals: Total[];
  highlighted: string | null;
  setHighlighted: (key: string | null) => void;
}

/**
 * Who is working here. While the link is down the tickets are old, and this says how old in room
 * that is always there, so that no ticket moves when the connection comes and goes.
 */
function TopBar({ live, timeZone, title, known, environment, toast, children }: { live: LiveStore; timeZone: string; title: string; known: boolean; environment: string | null; toast: ReactNode; children: ReactNode }) {
  const { board, lastSyncedAt } = useStore(live, live.getState);
  const old = useInterrupted(live);
  // “12:50 a. m.” brings its own full stop.
  const text = !board ? t('Connecting to the kitchen…') : lastSyncedAt ? t('Reconnecting. Last updated at %@.', clock(new Date(lastSyncedAt).toISOString(), timeZone)).replace(/\.\.$/, '.') : t('Reconnecting…');
  return (
    <header className={`bar${old ? ' bar-old' : ''}${title.length > 48 ? ' bar-long' : ''}`}>
      {children}
      <div className="bar-title">
        <h1 data-testid="board-title">
          {known ? (
            title
          ) : (
            <>
              <span className="sr-only">{title}</span>
              <span className="loading" aria-hidden="true">
                <Bar width="8em" />
              </span>
            </>
          )}
        </h1>
        {old ? (
          <p className="bar-notice" role="status" data-testid="connection-banner">
            <Icon name="alert" size={15} /> {text}
          </p>
        ) : null}
      </div>
      {environment ? <EnvironmentBadge label={environment} /> : <span />}
      {toast}
    </header>
  );
}

/** What is left to make, and a warning when the kitchen's records were recovered. */
function StatusBar({ state, live, strip, totals: list, highlighted, setHighlighted }: StatusBarProps) {
  if (!strip && !state.authorityNotice) return null;
  return (
    <div className="status">
      {state.authorityNotice ? <Banner text={state.authorityNotice} tone="critical" action={t('OK')} onAction={() => live.dismissAuthorityNotice()} /> : null}
      {list.length > 0 ? (
        <section className="totals" aria-label={t('To make')} data-testid="totals-strip">
          <h2>{t('To make')}</h2>
          <ul>
            {list.map((total, index) => (
              <li key={total.key}>
                <button
                  type="button"
                  className="total"
                  aria-pressed={highlighted === total.key}
                  aria-label={t('%@ to make', counted(total.count, oneLine(total.portion)))}
                  title={t('Outlines the tickets with this item')}
                  onClick={() => setHighlighted(highlighted === total.key ? null : total.key)}
                  data-testid={`total-${index}`}
                >
                  <span className="count">{total.count}</span>
                  <span>
                    <span className="total-name">{displayName(total.portion)}</span>
                    {total.portion.modifiers.length > 0 || shownNote(total.portion) ? (
                      <span className="total-detail">{[...total.portion.modifiers.map(modifier), shownNote(total.portion)].filter(Boolean).join(' · ')}</span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : strip && !state.board ? (
        <div className="totals loading" aria-hidden="true">
          <Bar width="5em" />
          <ul>
            {['8em', '10em', '7em'].map((width) => (
              <li className="total" key={width}>
                <span className="count" />
                <Bar width={width} />
              </li>
            ))}
          </ul>
        </div>
      ) : strip ? (
        <p className="totals-clear" data-testid="totals-clear">
          <Icon name="done" /> {t('Nothing left to make')}
        </p>
      ) : null}
    </div>
  );
}

/** The tickets, gliding to their places when one before them has left. */
function TicketGrid({ slots, children }: { slots: Slot<BoardOrder>[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useGlide(ref, slots);
  return (
    <div className="grid" ref={ref}>
      {children}
    </div>
  );
}

/** Tickets that are still to come, in the size of an ordinary one. */
function BoardSkeleton({ pass }: { pass: boolean }) {
  return (
    <Loading className="board-loading" label={t('Loading tickets…')}>
      {pass ? (
        <div className="badges" aria-hidden="true">
          <Bar width="11em" />
        </div>
      ) : null}
      <div className="grid" aria-hidden="true">
        {[2, 1, 3, 2].map((rows, ticket) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
          <div className="ticket" key={ticket}>
            <div className="ticket-header">
              <div>
                <p className="sk-reference">
                  <Bar width="3.4em" />
                </p>
                <p className="quiet">
                  <Bar width="8em" />
                </p>
              </div>
            </div>
            {Array.from({ length: rows }, (_, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: drawn once, never reordered
              <div className="row" key={row}>
                <div className="row-main">
                  <span className="prep">
                    <span className="count" />
                    <span className="prep-body">
                      <span className="prep-name">
                        <Bar width={row % 2 === 0 ? '7em' : '5em'} />
                      </span>
                    </span>
                  </span>
                  {pass ? null : <span className="sk sk-button" />}
                </div>
              </div>
            ))}
            {pass ? <span className="sk sk-button sk-wide" /> : null}
          </div>
        ))}
      </div>
    </Loading>
  );
}

/** A ticket that has left keeps its place for a moment, out of reach of taps and screen readers. */
const ticketProps = (order: BoardOrder, gone: boolean) =>
  gone ? { inert: true, 'aria-hidden': true } : { 'aria-label': t('Ticket %@', order.displayReference), 'data-testid': `ticket-${order.displayReference}` };

function TicketHeader({ order }: { order: BoardOrder }) {
  const parts = [serviceType(order.serviceType)];
  if (order.tableRef) parts.push(t('Table %@', order.tableRef));
  if (order.pickupRef) parts.push(t('Pickup %@', order.pickupRef));
  return (
    <div className="ticket-header">
      <div>
        <h3>
          <span aria-hidden="true">#{order.displayReference}</span>
          <span className="sr-only">{t('Ticket %@', order.displayReference)}</span>
        </h3>
        <p className="quiet">{parts.join(' · ')}</p>
      </div>
      {order.firstReleasedAt && order.readiness !== 'handed_off' ? <Elapsed since={order.firstReleasedAt} /> : null}
    </div>
  );
}

/** How many, of what, made how. The count leads because it is what a cook reads first. */
function Preparation({ portion, count, station, atPass = false }: { portion: Portion; count: number; station?: string; atPass?: boolean }) {
  const note = shownNote(portion);
  return (
    <span className={displayName(portion).length > 26 ? 'prep prep-long' : 'prep'}>
      <span className="count">{count}</span>
      <span className="prep-body">
        {station ? <span className="prep-station">{station}</span> : null}
        <span className="prep-name">{displayName(portion)}</span>
        {portion.modifiers.map((m, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: modifiers have no identity of their own and never reorder
          <span className="prep-detail" key={index}>
            <Icon name="modifier" size={15} /> {modifier(m)}
          </span>
        ))}
        {note ? (
          <span className="prep-detail">
            <Icon name="note" size={15} /> {note}
          </span>
        ) : null}
        {portion.isRemake ? <Badge text={portion.remakeReason ? t('Remake · %@', remakeReason(portion.remakeReason)) : t('Remake')} tone="warning" icon="undo" /> : null}
        {portion.hasOpenChange ? <Badge text={atPass ? t('Changed · needs a decision') : t('Changed · waiting for the pass')} tone="warning" icon="pencil" /> : null}
      </span>
    </span>
  );
}

/** A row that opens to show what is under it. */
function Disclosure({ open, toggle, hint, testId, children }: { open: boolean; toggle: () => void; hint: string; testId: string; children: ReactNode }) {
  return (
    <button type="button" className="disclosure" aria-expanded={open} title={hint} onClick={toggle} data-testid={testId}>
      {children}
      <span className={open ? 'turned' : ''}>
        <Icon name="chevron" />
      </span>
    </button>
  );
}

const runIsOpen = (order: BoardOrder) => order.run?.state === 'active' || order.run?.state === 'ready';

interface StationTicketProps {
  order: BoardOrder;
  gone: boolean;
  runner: ActionRunner;
  highlighted: boolean;
  canReport: boolean;
  /** How far the server's clock is ahead of this device's; the time left to undo is the server's. */
  clockOffset: number;
  act: (tasks: Task[], type: string, name: string) => void;
  report: (portion: Portion) => void;
}

/**
 * Shown for the short time a Start can be taken back, then gone. It sits before Ready and is the
 * quieter of the two, so the step a cook means most of the time stays the obvious one. Ready keeps
 * its place while Undo comes and goes: on a narrow ticket Undo is its symbol alone.
 */
function UndoStart({ entries, clockOffset, pending, label, testId, undo }: { entries: Entry[]; clockOffset: number; pending: boolean; label: string; testId: string; undo: (entries: Entry[]) => void }) {
  const open = undoable(entries, useNow(1000) + clockOffset);
  if (open.length === 0) return null;
  return (
    <button type="button" className="button button-plain button-small undo" disabled={pending} aria-label={label} title={t('Undo')} onClick={() => undo(open)} data-testid={testId}>
      <Icon name="undo" size={18} />
      <span>{t('Undo')}</span>
    </button>
  );
}

/** The portions one tap was for, and the step they were at. */
interface Batch {
  taskIds: string[];
  state: string;
}

const asBefore = (order: BoardOrder, batch: Batch): BoardOrder => ({
  ...order,
  portions: order.portions.map((portion) => ({ ...portion, tasks: portion.tasks.map((task) => (batch.taskIds.includes(task.id) ? { ...task, state: batch.state } : task)) })),
});

/**
 * A ticket as a cook reads it: one row for each different thing to make, with how many. One tap
 * starts or finishes the whole row; opening it shows each portion, and where a mistake is reported.
 */
function StationTicket({ order, gone, runner, highlighted, canReport, clockOffset, act, report }: StationTicketProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<Batch | null>(null);
  const card = useRef<HTMLElement>(null);
  useGlide(card, order);
  // The portions of a row are sent one after another. The row stays one row until the last is
  // through, instead of splitting in two and closing again.
  const groups = stationGroups(batch?.taskIds.some((id) => runner.isPending(id)) ? asBefore(order, batch) : order);
  const together = (entries: Entry[], type: string, name: string) => {
    if (entries.length > 1) setBatch({ taskIds: entries.map((entry) => entry.task.id), state: entries[0]?.task.state ?? '' });
    act(entries.map((entry) => entry.task), type, name);
  };
  const namesStation = spansStations(groups);
  const ref = order.displayReference;
  const canReportMistake = (group: StationGroup) => canReport && runIsOpen(order) && group.state !== 'queued';
  const canOpen = (group: StationGroup) => group.count > 1 || canReportMistake(group);
  const toggle = (id: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const notReady = (entry: Entry) => (
    <button
      type="button"
      className="button button-plain button-small"
      disabled={runner.isPending(entry.task.id)}
      aria-label={t('Mark %@, portion %lld not ready', displayName(entry.portion), entry.portion.portionNo)}
      onClick={() => act([entry.task], 'kitchen.recallTask', displayName(entry.portion))}
      data-testid={`recall-${ref}-${entry.portion.portionNo}`}
    >
      {t('Not ready')}
    </button>
  );

  /** Mounted only while the server offers the undo, so a board of old tickets keeps no clock running. */
  const undoStart = (entries: Entry[], name: string, id: string) =>
    entries.some((entry) => entry.task.undoStartUntil) ? (
      <UndoStart
        entries={entries}
        clockOffset={clockOffset}
        pending={entries.some((entry) => runner.isPending(entry.task.id))}
        label={t('Undo Start for %@', name)}
        testId={`undo-${id}`}
        undo={(entries) => together(entries, 'kitchen.undoStart', name)}
      />
    ) : null;

  /** One button for the whole row. A row of one keeps the single portion's own identifier. */
  function groupControl(group: StationGroup) {
    const name = displayName(group.portion);
    const id = `${group.count > 1 ? 'group-' : ''}${ref}-${group.portion.portionNo}`;
    const pending = group.entries.some((entry) => runner.isPending(entry.task.id));
    const all = (type: string) => () => together(group.entries, type, counted(group.count, name));
    switch (group.state) {
      case 'queued':
        return <ActionButton title={t('Start')} icon="flame" pending={pending} label={t('Start %@', counted(group.count, name))} testId={`start-${id}`} onClick={all('kitchen.startTask')} />;
      case 'preparing':
        return (
          <span className="row-end">
            {undoStart(group.entries, counted(group.count, name), id)}
            <ActionButton title={t('Ready')} icon="check" kind="ready" pending={pending} label={t('Mark %@ ready', counted(group.count, name))} testId={`ready-${id}`} onClick={all('kitchen.readyTask')} />
          </span>
        );
      case 'ready': {
        const only = group.count === 1 ? group.entries[0] : undefined;
        return (
          <span className="row-end">
            <Badge text={t('Ready')} tone="good" testId={`done-${id}`} />
            {/* Undoing a whole row at once is rarely what is meant; several are undone one by one. */}
            {only && runIsOpen(order) ? notReady(only) : null}
          </span>
        );
      }
      default:
        return <Badge text={humanize(group.state)} tone="neutral" />;
    }
  }

  /** The same step for one portion of an opened row. */
  function singleControl(entry: Entry) {
    const name = displayName(entry.portion);
    const n = entry.portion.portionNo;
    const pending = runner.isPending(entry.task.id);
    switch (entry.task.state) {
      case 'queued':
        return <ActionButton title={t('Start')} icon="flame" kind="plain" small pending={pending} label={t('Start %@, portion %lld', name, n)} testId={`start-${ref}-${n}`} onClick={() => act([entry.task], 'kitchen.startTask', name)} />;
      case 'preparing':
        return (
          <span className="row-end">
            {undoStart([entry], name, `${ref}-${n}`)}
            <ActionButton title={t('Ready')} icon="check" kind="plain" small pending={pending} label={t('Mark %@, portion %lld ready', name, n)} testId={`ready-${ref}-${n}`} onClick={() => act([entry.task], 'kitchen.readyTask', name)} />
          </span>
        );
      case 'ready':
        return (
          <span className="row-end">
            <Badge text={t('Ready')} tone="good" testId={`done-${ref}-${n}`} />
            {runIsOpen(order) ? notReady(entry) : null}
          </span>
        );
      default:
        return <Badge text={humanize(entry.task.state)} tone="neutral" />;
    }
  }

  /**
   * How far another station is with the same food, so a cook knows it is waiting on them. The line
   * is there from the start: it would push the rows under it down if it came with the first Ready.
   */
  function otherStations(group: StationGroup): string | null {
    const stations = new Map<string, { ready: number; started: boolean }>();
    for (const entry of group.entries) {
      for (const task of entry.portion.tasks) {
        if (task.mine) continue;
        const station = stations.get(task.stationLabel) ?? { ready: 0, started: false };
        if (task.state === 'ready') station.ready += 1;
        if (task.state === 'preparing') station.started = true;
        stations.set(task.stationLabel, station);
      }
    }
    if (stations.size === 0) return null;
    return [...stations]
      .map(([label, { ready, started }]) => {
        if (ready === group.count) return t('%@ ready', label);
        if (ready > 0) return t('%@ ready: %lld of %lld', label, ready, group.count);
        return started ? t('%@ started', label) : t('%@ not started', label);
      })
      .join(' · ');
  }

  return (
    <article className={`ticket${highlighted ? ' ticket-highlighted' : ''}${gone ? ' ticket-gone' : ''}`} ref={card} {...ticketProps(order, gone)}>
      <TicketHeader order={order} />
      {groups.map((group) => {
        const isOpen = open.has(group.id) && canOpen(group);
        const summary = <Preparation portion={group.portion} count={group.count} station={namesStation ? group.stationLabel : undefined} />;
        const others = otherStations(group);
        return (
          <div className="row" key={group.id} data-tasks={group.entries.map((entry) => entry.task.id).join(' ')}>
            <div className="row-main">
              {canOpen(group) ? (
                <Disclosure open={isOpen} toggle={() => toggle(group.id)} hint={group.count > 1 ? t('Shows each portion') : t('Shows more for this item')} testId={`each-${ref}-${group.portion.portionNo}`}>
                  {summary}
                </Disclosure>
              ) : (
                summary
              )}
              {groupControl(group)}
            </div>
            {others ? <p className="quiet small">{others}</p> : null}
            {isOpen ? (
              <div className="row-open">
                {group.count > 1
                  ? group.entries.map((entry) => (
                      <div className="portion" key={entry.task.id}>
                        <span>{t('Portion %lld', entry.portion.portionNo)}</span>
                        {singleControl(entry)}
                      </div>
                    ))
                  : null}
                {canReportMistake(group) ? (
                  <button type="button" className="button button-plain button-small" onClick={() => report(group.portion)} data-testid={`mistake-${ref}-${group.portion.portionNo}`}>
                    <Icon name="alertCircle" />
                    <span>{t('Report a mistake')}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </article>
  );
}

/** What the pass has in front of it, in one line. */
function PassSummary({ orders }: { orders: BoardOrder[] }) {
  const ready = orders.filter((o) => o.readiness === 'ready').length;
  const decisions = orders.filter((o) => o.changes.length > 0).length;
  const held = orders.filter((o) => o.readiness === 'held').length;
  const making = orders.length - ready - held;
  const line = useRef<HTMLDivElement>(null);
  useSteadyHeight(line);
  return (
    <div className="badges" ref={line} data-testid="pass-summary">
      {ready > 0 ? <Badge text={t('Ready to hand off: %lld', ready)} tone="good" /> : null}
      {decisions > 0 ? <Badge text={t('Needs a decision: %lld', decisions)} tone="warning" icon="pencil" /> : null}
      {making > 0 ? <Badge text={t('Being made: %lld', making)} tone="neutral" icon="hourglass" /> : null}
      {held > 0 ? <Badge text={t('Held: %lld', held)} tone="neutral" icon="pause" /> : null}
    </div>
  );
}

/** A released item that no station makes. It holds up the handoff even when all other food is ready. */
const blockedText = (line: BoardOrder['blockedLines'][number]) => t('%@ %@ is not sent to any station. A manager needs to give it one.', quantity(line.quantity), line.name);

interface PassTicketProps {
  order: BoardOrder;
  gone: boolean;
  workspace: Workspace;
  runner: ActionRunner;
  handoff: () => void;
  present: (sheet: BoardSheet) => void;
}

/**
 * A ticket as the pass reads it. The first line answers the pass's question: can this go, and if
 * not, which station still owes what. Opening a row shows every portion's progress and where a
 * remake is ordered.
 */
function PassTicket({ order, gone, workspace, runner, handoff, present }: PassTicketProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const card = useRef<HTMLElement>(null);
  useGlide(card, order);
  const ref = order.displayReference;
  const timeZone = workspace.location.timezone;
  const missingLines = runIsOpen(order) ? missing(order, displayName).map((station) => t('%@ at %@', station.items.map((item) => counted(item.count, displayName(item.portion))).join(', '), station.stationLabel)) : [];
  const canRemake = workspace.can('kitchen.remake') && order.run?.state !== 'handed_off';
  const canOpen = (group: PassGroup) => group.portions.some((portion) => portion.tasks.some((task) => task.state !== 'queued'));
  const toggle = (id: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** The one word that says where the order stands. */
  let status: [string, Tone, IconName];
  switch (order.readiness) {
    case 'held':
      status = [t('Held'), 'neutral', 'pause'];
      break;
    case 'blocked':
      if (order.recoveryRequired) status = [t('On hold: a manager must check this order'), 'critical', 'stop'];
      else if (order.changes.length > 0) status = [t('Needs a decision'), 'warning', 'pencil'];
      else status = [t('Blocked'), 'critical', 'stop'];
      break;
    case 'waiting':
      status = [t('Missing'), 'warning', 'hourglass'];
      break;
    case 'ready':
      status = [t('Ready to hand off'), 'good', 'done'];
      break;
    case 'handed_off':
      status = [t('Handed off'), 'info', 'done'];
      break;
    default:
      status = [t('Nothing to prepare'), 'neutral', 'circle'];
  }
  const notReadyHint = missingLines[0] ? t('Missing: %@', missingLines[0]) : order.changes.length > 0 ? t('Needs a decision') : order.blockedLines[0] ? blockedText(order.blockedLines[0]) : t('Not ready yet');
  const runName = order.run ? tripName(order.run, order.handoffs) : null;

  function taskChips(portion: Portion) {
    if (portion.tasks.length > 0 && portion.tasks.every((task) => task.state === 'ready')) return <Badge text={t('Ready')} tone="good" />;
    return portion.tasks.map((task) =>
      task.state === 'ready' ? (
        <Badge key={task.id} text={t('%@ ready', task.stationLabel)} tone="good" />
      ) : task.state === 'preparing' ? (
        <Badge key={task.id} text={t('%@ started', task.stationLabel)} tone="warning" icon="flame" />
      ) : (
        <Badge key={task.id} text={t('%@ not started', task.stationLabel)} tone="neutral" />
      ),
    );
  }

  return (
    <article className={gone ? 'ticket ticket-gone' : 'ticket'} ref={card} {...ticketProps(order, gone)}>
      <TicketHeader order={order} />
      <div className="badges">
        <Badge text={status[0]} tone={status[1]} icon={status[2]} testId={`readiness-${ref}`} />
        {order.run && runName ? <Badge text={runName} tone="info" icon={isReplacement(order.run) ? 'again' : 'list'} /> : null}
      </div>
      {order.run?.reason && isReplacement(order.run) ? <p className="quiet">{t('Reason: %@', order.run.reason)}</p> : null}
      {order.readiness !== 'handed_off' && missingLines.length > 0 ? (
        <ul className="missing" data-testid={`reasons-${ref}`}>
          {missingLines.map((line) => (
            <li key={line}>
              <Icon name="hourglass" size={16} /> {line}
            </li>
          ))}
        </ul>
      ) : null}
      {order.changes.map((change) => (
        <div className="change" key={change.id} data-testid={`change-${ref}`}>
          <p>
            <Icon name="pencil" size={16} /> {changeText(change)}
          </p>
          {workspace.can('kitchen.resolve') ? (
            <div className="badges">
              {change.allowedDecisions.map((decision) => (
                <button type="button" key={decision} className="button button-plain button-small" onClick={() => present({ kind: 'decision', order, change, decision })} data-testid={`decision-${decision}-${ref}`}>
                  {decisionTitle(decision)}
                </button>
              ))}
            </div>
          ) : (
            <p className="quiet small">{t('A manager needs to decide what happens to this item.')}</p>
          )}
        </div>
      ))}
      {order.blockedLines.map((line) => (
        <p className="tone-warning small" key={line.orderLineId}>
          <Icon name="alert" size={16} /> {blockedText(line)}
        </p>
      ))}
      {passGroups(order).map((group) => {
        const isOpen = open.has(group.id) && canOpen(group);
        const summary = <Preparation portion={group.portion} count={group.count} atPass />;
        return (
          <div className="row" key={group.id}>
            <div className="row-main">
              {canOpen(group) ? (
                <Disclosure open={isOpen} toggle={() => toggle(group.id)} hint={t('Shows each portion')} testId={`each-${ref}-${group.portion.portionNo}`}>
                  {summary}
                </Disclosure>
              ) : (
                summary
              )}
            </div>
            {isOpen ? (
              <div className="row-open">
                {group.portions.map((portion) => (
                  <div className="portion portion-pass" key={portion.attemptId}>
                    {group.count > 1 ? <strong>{t('Portion %lld', portion.portionNo)}</strong> : null}
                    <span className="badges">{taskChips(portion)}</span>
                    {canRemake && (portion.state === 'preparing' || portion.state === 'ready') ? (
                      <button
                        type="button"
                        className="button button-plain button-small"
                        aria-label={t('Remake %@, portion %lld', displayName(portion), portion.portionNo)}
                        onClick={() => present({ kind: 'mistake', order, portion })}
                        data-testid={`remake-${ref}-${portion.portionNo}`}
                      >
                        <Icon name="undo" />
                        <span>{t('Remake')}</span>
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
      {order.heldLines.map((line) => (
        <p className="quiet" key={line.orderLineId}>
          <Icon name="pause" size={16} />{' '}
          {line.scheduledFor && line.hold === 'scheduled' ? t('Scheduled for %@ · %@ %@', clock(line.scheduledFor, timeZone), quantity(line.heldQuantity), line.name) : t('Held · %@ %@', quantity(line.heldQuantity), line.name)}
        </p>
      ))}
      {order.handoffs.length > 0 ? (
        <ul className="handoffs" data-testid={`handoffs-${ref}`}>
          {order.handoffs.map((entry) => {
            const who = entry.by ?? t('someone');
            const time = clock(entry.committedAt, timeZone);
            const name = tripName(entry, order.handoffs);
            return (
              <li key={`${entry.generation}-${entry.committedAt}`}>
                <Icon name="done" size={16} /> {name ? t('%@ handed off at %@ by %@', name, time, who) : t('Handed off at %@ by %@', time, who)}
              </li>
            );
          })}
        </ul>
      ) : null}
      {workspace.can('kitchen.handoff') && runIsOpen(order) ? (
        <ActionButton
          title={t('Hand off')}
          icon="handoff"
          pending={runner.isPending(`handoff-${order.id}`)}
          disabled={order.readiness !== 'ready'}
          hint={order.readiness === 'ready' ? t('Hands the whole order to the guest or server') : notReadyHint}
          testId={`handoff-${ref}`}
          onClick={handoff}
        />
      ) : null}
      {workspace.can('kitchen.remake') && order.readiness === 'handed_off' && order.portions.length > 0 ? (
        <ActionButton title={t('Open replacement')} icon="again" kind="plain" testId={`replacement-${ref}`} onClick={() => present({ kind: 'replacement', order })} />
      ) : null}
    </article>
  );
}
