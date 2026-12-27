import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { arrivals, type Seen } from '../arrivals.ts';
import { clock, counted, details, displayName, elapsed, humanize, quantity, serviceType, toMake } from '../format.ts';
import { t } from '../i18n.ts';
import { closedByManager, contributes, defaultTargetMinutes, isReplacement, lateWarnings, missing, offered, openChange, owed, passGroups, type PassGroup, REPLACEMENT, spansStations, type StationGroup, stationGroups, type Total, totals, tripName, undoable, undoableReady, visibleOrders, wait, warns, type Entry } from '../kitchen.ts';
import type { LiveState, LiveStore } from '../live.ts';
import { changed, type Places, since } from '../places.ts';
import { ActionRunner, changedElsewhere, type Commander, refusalTitle, SKIPPED, type Workspace } from '../model.ts';
import type { Slot } from '../slots.ts';
import type { Board as BoardData, BoardOrder, Change, Portion, Task } from '../types.ts';
import { useAwake } from './awake.ts';
import { ChangeWords, DishDetails, hasDetails } from './Dish.tsx';
import { chime, makeReady, setSound, soundIsOn, soundSleeps, soundStore, wasWaking } from './chime.ts';
import { Messages, Toast, useConfirmations, useMessages } from './messages.tsx';
import { ActionButton, Badge, Banner, Elapsed, EnvironmentBadge, Guarded, Icon, type IconName, ServerClock, Sheet, TicketTarget, type Tone, useNow, useStore } from './parts.tsx';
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

/** What was tapped before a PIN was typed is sent as it was tapped, or not at all: this one is left, and the board shows the ticket as it is now. */
const leftAsItIs = (error: unknown): boolean => error === SKIPPED || (error instanceof ApiError && error.afterPin && changedElsewhere(error));

/** Which tickets have come since the last board. Worked out while rendering, so a new one never shows without its mark. */
function useArrivals(state: LiveState, tickets: BoardOrder[], others: BoardOrder[], own: ReadonlyMap<string, number>): Seen | null {
  const [last, setLast] = useState<{ board: BoardData | null; seen: Seen | null }>({ board: null, seen: null });
  const { board, reader } = state;
  if (!board || board === last.board) return last.seen;
  const seen = arrivals(last.seen, { tickets, others, own, reader, serverTime: board.serverTime }, Date.now());
  setLast({ board, seen });
  return seen;
}

/** When each place on a ticket last changed what it offers. Worked out while rendering, like the above. */
function usePlaces(now: [place: string, step: string][]): Places {
  const [last, setLast] = useState<Places>(() => changed(null, now, performance.now()));
  const next = changed(last, now, performance.now());
  if (next !== last) setLast(next);
  return next;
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

  const board = state.board;
  const { serverClockOffset } = state;
  /** Counts the times a Hand off could no longer be undone: its ticket leaves for the others then. */
  const [handoffsOver, setHandoffsOver] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is shown also depends on the time
  const [orders, done] = useMemo(() => {
    const here = board ? visibleOrders(board.orders, mode, Date.now() + serverClockOffset) : [];
    return [here, board && mode === 'expediter' ? board.orders.filter((o) => o.readiness === 'handed_off' && !here.includes(o)) : []];
  }, [board, mode, serverClockOffset, handoffsOver]);
  useEffect(() => {
    const ends = orders.flatMap((o) => (o.readiness === 'handed_off' && o.run?.undoHandoffUntil ? [Date.parse(o.run.undoHandoffUntil)] : []));
    if (ends.length === 0) return;
    const timer = setTimeout(() => setHandoffsOver((n) => n + 1), Math.max(0, Math.min(...ends) - Date.now() - serverClockOffset) + 50);
    return () => clearTimeout(timer);
  }, [orders, serverClockOffset]);
  /** The replacements sent from this screen. */
  const [ownRuns] = useState(() => new Map<string, number>());
  const seen = useArrivals(state, orders, done, ownRuns);
  useAwake();
  const slots = useSlots(orders);
  const doneSlots = useMemo(() => done.map((item) => ({ item, gone: false })), [done]);
  const stationTotals = useMemo(() => (mode === 'station' ? totals(orders) : []), [orders, mode]);

  // A total that reached zero has no tickets left to point at.
  useEffect(() => {
    if (highlighted && !stationTotals.some((total) => total.key === highlighted)) setHighlighted(null);
  }, [highlighted, stationTotals]);

  // A ticket that was not here before is heard once, so it is noticed without watching the screen.
  // The tickets already there when the board first loads are not.
  useEffect(() => {
    const added = seen?.arrived ?? [];
    if (added.length === 0) return;
    const text = added.length === 1 ? t('New ticket %@', added[0]?.displayReference ?? '') : t('%lld new tickets', added.length);
    setAnnouncement((last) => ({ text, id: last.id + 1 }));
    if (soundIsOn()) chime();
  }, [seen]);

  // On a kitchen screen its bar says what an action did; inside the owner's page, the page does.
  const page = useMessages();
  const [own] = useState(() => new Messages());
  useConfirmations(runner, page ?? own);
  const feedback = runner.feedback;

  /** One tap, for one portion or for a whole row: every portion is sent, and the result is said once. */
  function send(type: string, order: BoardOrder, tasks: Task[], name: string, undo: boolean) {
    let sent = 0;
    /** The PIN was not typed, or the ticket changed before it was: the rest of the row is not sent either. */
    let over = false;
    let refused: { error: unknown } | null = null;
    const answers = tasks.map((task) =>
      runner.enqueue(order.id, task.id, async () => {
        if (over) throw SKIPPED;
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
        } catch (error) {
          if (leftAsItIs(error)) over = true;
          else refused ??= { error };
          // Said once for the whole row, below.
          throw SKIPPED;
        } finally {
          // Whatever the outcome, show what the server now holds before the next action is sent.
          await live.refresh();
        }
      }),
    );
    void Promise.all(answers).then(() => {
      if (refused) runner.fail(refused.error, undo && sent > 0 ? t('Only %lld of %lld undone', sent, tasks.length) : refusalTitle(refused.error));
      if (sent < tasks.length) return;
      keepFocus(tasks[0]?.id);
      // Taking a step back is what a cook should see confirmed in words. The others show on the row
      // itself, at once; a screen reader is told.
      if (type === 'kitchen.undoStart') runner.confirm(t('Start undone on ticket %@', order.displayReference));
      else if (undo) runner.confirm(t('Ready undone on ticket %@', order.displayReference));
      else if (type === 'kitchen.startTask') announce(t('Ticket %@: %@ started', order.displayReference, name));
      else if (type === 'kitchen.readyTask') announce(t('Ticket %@: %@ ready', order.displayReference, name));
      else if (type === 'kitchen.recallTask') announce(t('Ticket %@: %@ not ready', order.displayReference, name));
    });
  }

  /** Hands the order off, or takes that back. */
  function handoff(order: BoardOrder, undo = false) {
    const key = `${undo ? 'undo-' : ''}handoff-${order.id}`;
    const send = async () => {
      const now = live.getState().board?.orders.find((o) => o.id === order.id);
      if (!now?.run) {
        await live.refresh();
        throw SKIPPED;
      }
      try {
        await model.command(undo ? 'kitchen.undoHandoff' : 'kitchen.handoff', { runId: now.run.id, expectedOrderVersion: now.version, expectedRunVersion: now.run.version });
      } catch (error) {
        throw leftAsItIs(error) ? SKIPPED : error;
      } finally {
        await live.refresh();
      }
    };
    const said = undo ? t('Hand off undone on ticket %@', order.displayReference) : t('Order %@ handed off', order.displayReference);
    void runner.enqueue(order.id, key, send, said).then(() => keepFocusAtPass(order.id));
  }

  const stations = board?.stations.map((s) => s.label).join(' + ') ?? '';
  // The station's name comes with the board: until then its place is held, not filled with half a title.
  const waiting = !board && state.boardAvailable && !state.boardError;
  // Nobody is named while the server cannot say who it is.
  const who = workspace.userName;
  const station = mode === 'expediter' ? t('Pass') : stations;
  // The page around an embedded board has its own <main>.
  const Tickets = lock ? 'main' : 'div';
  const ctx: SheetContext = { model, live, board: runner, ownRuns, close: () => setSheet(null) };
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
            isNewUntil={seen?.marks.get(order.id)}
            act={(tasks, type, name, undo = false) => send(type, order, tasks, name, undo)}
            report={(portion) => setSheet({ kind: 'mistake', order, portion })}
          />
        ) : (
          <PassTicket
            key={order.id}
            order={order}
            gone={gone}
            workspace={workspace}
            runner={runner}
            isNewUntil={seen?.marks.get(order.id)}
            leaving={order.readiness === 'handed_off' && list !== doneSlots}
            handoff={(undo) => handoff(order, undo)}
            present={setSheet}
          />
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
    <Timing target={board?.targetTicketMinutes ?? defaultTargetMinutes} offset={serverClockOffset}>
      <div className="board">
        <div className="board-top">
          {lock ? (
            <TopBar live={live} timeZone={workspace.location.timezone} station={station} who={who} known={mode === 'expediter' || !waiting} environment={environment} toast={page ? null : <Toast messages={own} rises />}>
              <span className="bar-start">
                <ActionButton title={t('Lock')} icon="lock" kind="plain" small pending={locking} testId="lock-device" onClick={leave} />
                <SoundSwitch />
              </span>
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
              {mode === 'expediter' ? <PassSummary orders={orders} /> : null}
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
    </Timing>
  );
}

/** What every wait on the board is measured by: the restaurant's target, and the server's clock. */
function Timing({ target, offset, children }: { target: number; offset: number; children: ReactNode }) {
  return (
    <TicketTarget value={target}>
      <ServerClock value={offset}>{children}</ServerClock>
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

/** The same at the pass, where Undo takes the place of Hand off, and gives it back. */
function keepFocusAtPass(orderId: string): void {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-handoff="${CSS.escape(orderId)}"] .button:not(:disabled)`)?.focus({ preventScroll: true });
  });
}

/** Turns the sound of new tickets off on this screen, and on again. */
function SoundSwitch() {
  const [on, setOn] = useState(soundIsOn);
  const asleep = useStore(soundStore, soundSleeps) && on;
  useEffect(() => void makeReady(), []);
  const change = () => {
    // The tap that the browser waited for: it was on, and now it can be heard.
    if (on && wasWaking()) return void makeReady().then(chime);
    setSound(!on);
    setOn(!on);
    if (!on) chime();
  };
  const now = asleep ? t('Tap once for sound') : on ? t('Sound for new tickets is on') : t('Sound for new tickets is off');
  return (
    <button type="button" className="button button-plain button-small button-icon" aria-pressed={on} aria-label={t('Sound for new tickets')} title={now} onClick={change} data-testid="sound">
      <Icon name={asleep ? 'soundless' : on ? 'sound' : 'silent'} />
    </button>
  );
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
 * Who is working here. Under it is room that is always there, so that no ticket moves: while the link
 * is down it says how old the tickets are, on a screen that was left alone, that acting takes a PIN, and
 * on a page that was just opened, that the browser waits for a tap before it makes a sound.
 */
function TopBar({ live, timeZone, station, who, known, environment, toast, children }: { live: LiveStore; timeZone: string; station: string; who: string; known: boolean; environment: string | null; toast: ReactNode; children: ReactNode }) {
  const { board, lastSyncedAt, serverClockOffset, pinRequired } = useStore(live, live.getState);
  const asleep = useStore(soundStore, soundSleeps) && soundIsOn();
  const old = useInterrupted(live);
  const title = [station, who].filter(Boolean).join(' · ');
  // “12:50 a. m.” brings its own full stop.
  const text = !board ? t('Connecting to the kitchen…') : lastSyncedAt ? t('Reconnecting. Last updated at %@.', clock(new Date(lastSyncedAt + serverClockOffset).toISOString(), timeZone)).replace(/\.\.$/, '.') : t('Reconnecting…');
  return (
    <header className={`bar${old ? ' bar-noted bar-old' : pinRequired || asleep ? ' bar-noted' : ''}${title.length > 48 ? ' bar-long' : ''}`}>
      {children}
      <div className="bar-title">
        <h1 data-testid="board-title">
          {known ? (
            // The station stands out from the name, and has a line of its own above a long one.
            <>
              {station ? <span className="bar-station">{station}</span> : null}
              {station && who ? <span className="bar-dot"> · </span> : null}
              {who ? <span className="bar-who">{who}</span> : null}
            </>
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
        ) : pinRequired || asleep ? (
          <p className="bar-notice" role="status">
            {pinRequired ? (
              <span data-testid="pin-notice">
                <Icon name="lock" size={15} /> {t('The next step asks for a PIN')}
              </span>
            ) : null}{' '}
            {asleep ? (
              <span data-testid="sound-notice">
                <Icon name="soundless" size={15} /> {t('Tap once for sound')}
              </span>
            ) : null}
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
                  aria-label={t('%@ to make', counted(total.count, toMake(total.portion)))}
                  title={t('Outlines the tickets with this item')}
                  onClick={() => setHighlighted(highlighted === total.key ? null : total.key)}
                  data-testid={`total-${index}`}
                >
                  <span className="count">{total.count}</span>
                  <span>
                    <span className="total-name">{displayName(total.portion)}</span>
                    <TotalWords portion={total.portion} />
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

/** What makes a row of what is still to make different. With an allergy in it, it is marked as one. */
function TotalWords({ portion }: { portion: Portion }) {
  const words = [...details(portion.modifiers, portion.note).map((line) => line.text), ...lateWarnings(portion)].join(' · ');
  if (!words) return null;
  return warns(portion) ? (
    <span className="total-detail total-allergy">
      <Icon name="alert" size={14} /> {words}
    </span>
  ) : (
    <span className="total-detail">{words}</span>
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
                        <Bar width={row % 2 === 0 ? '6em' : '4.4em'} />
                      </span>
                    </span>
                  </span>
                </div>
                {pass ? null : <span className="sk sk-button sk-wide" />}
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

/** On a ticket that has just come, until somebody starts something on it or its time is over. */
function NewMark({ until }: { until: number }) {
  return useNow(1000) < until ? <span className="badge tone-info new-mark">{t('New')}</span> : null;
}

function TicketHeader({ order, isNewUntil }: { order: BoardOrder; isNewUntil?: number }) {
  const parts = [];
  if (order.tableRef) parts.push(t('Table %@', order.tableRef));
  if (order.pickupRef) parts.push(t('Pickup %@', order.pickupRef));
  return (
    <div className="ticket-header">
      <div>
        <div className="ticket-name">
          <h3>
            <span aria-hidden="true">#{order.displayReference}</span>
            <span className="sr-only">{t('Ticket %@', order.displayReference)}</span>
          </h3>
          {isNewUntil ? <NewMark until={isNewUntil} /> : null}
        </div>
        {/* To the table, to go or to a door: it decides how the food leaves, so it is not a side note. */}
        <p className="ticket-goes">
          <strong>{serviceType(order.serviceType)}</strong>
          {parts.map((part) => ` · ${part}`).join('')}
        </p>
      </div>
      {order.firstReleasedAt && order.readiness !== 'handed_off' ? <Elapsed since={order.firstReleasedAt} /> : null}
    </div>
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
  isNewUntil?: number;
  /** `undo`: a step taken back a moment later, which is said in words. */
  act: (tasks: Task[], type: string, name: string, undo?: boolean) => void;
  report: (portion: Portion) => void;
}

/**
 * Shown for the short time a Start or a Ready can be taken back, then gone. It is the quieter of the
 * two, so the step a cook means most of the time stays the obvious one, and it has a place of its own:
 * nothing moves when it comes and goes. On a narrow ticket Undo beside a dish is its symbol alone.
 * `after` is what takes its place when the time is up; its room is held from the start.
 */
function Undo({ entries, still, clockOffset, pending, label, testId, since: at, undo, after }: UndoProps) {
  const open = still(entries, useNow(1000) + clockOffset);
  if (open.length === 0) return after ?? null;
  const button = (
    <Guarded since={at} className="button button-plain button-small undo" disabled={pending} aria-label={label(open)} title={t('Undo')} onClick={() => undo(open)} data-testid={testId}>
      <Icon name="undo" size={18} />
      <span>{t('Undo')}</span>
    </Guarded>
  );
  if (!after) return button;
  return (
    <span className="either">
      <span className="button button-small" aria-hidden="true">
        {t('Not ready')}
      </span>
      {button}
    </span>
  );
}

interface UndoProps {
  entries: Entry[];
  /** Which of them can still be taken back. */
  still: (entries: Entry[], serverNow: number) => Entry[];
  clockOffset: number;
  pending: boolean;
  label: (entries: Entry[]) => string;
  testId: string;
  /** When it took the place of the step before. */
  since: number;
  undo: (entries: Entry[]) => void;
  after?: ReactNode;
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
function StationTicket({ order, gone, runner, highlighted, canReport, clockOffset, isNewUntil, act, report }: StationTicketProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<Batch | null>(null);
  const card = useRef<HTMLElement>(null);
  useGlide(card, order);
  // The portions of a row are sent one after another. The row stays one row until the last is
  // through, instead of splitting in two and closing again.
  const shown = batch?.taskIds.some((id) => runner.isPending(id)) ? asBefore(order, batch) : order;
  const groups = stationGroups(shown);
  const places = usePlaces(shown.portions.flatMap((portion) => portion.tasks.map((task): [string, string] => [task.id, task.state])));
  const sinceOf = (entries: Entry[]) => since(places, entries.map((entry) => entry.task.id));
  const together = (entries: Entry[], type: string, name: string, undo = false) => {
    if (entries.length > 1) setBatch({ taskIds: entries.map((entry) => entry.task.id), state: entries[0]?.task.state ?? '' });
    act(entries.map((entry) => entry.task), type, name, undo);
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
    <Guarded
      since={sinceOf([entry])}
      className="button button-plain button-small"
      disabled={runner.isPending(entry.task.id)}
      aria-label={t('Mark %@, portion %lld not ready', displayName(entry.portion), entry.portion.portionNo)}
      onClick={() => act([entry.task], 'kitchen.recallTask', displayName(entry.portion))}
      data-testid={`recall-${ref}-${entry.portion.portionNo}`}
    >
      {t('Not ready')}
    </Guarded>
  );

  /** Mounted only while the server offers the undo, so a board of old tickets keeps no clock running. */
  const undoStart = (entries: Entry[], nameOf: (entries: Entry[]) => string, id: string) =>
    entries.some((entry) => entry.task.undoStartUntil) ? (
      <Undo
        entries={entries}
        still={undoable}
        clockOffset={clockOffset}
        pending={entries.some((entry) => runner.isPending(entry.task.id))}
        label={(open) => t('Undo Start for %@', nameOf(open))}
        testId={`undo-${id}`}
        since={sinceOf(entries)}
        undo={(open) => together(open, 'kitchen.undoStart', nameOf(open), true)}
      />
    ) : null;

  /** The same after Ready, for the whole row. One portion can be marked not ready afterwards too, in the same place. */
  const undoReady = (entries: Entry[], nameOf: (entries: Entry[]) => string, id: string) => {
    const only = entries.length === 1 && runIsOpen(order) ? entries[0] : undefined;
    const later = only ? notReady(only) : null;
    return entries.some((entry) => entry.task.undoReadyUntil) ? (
      <Undo
        entries={entries}
        still={undoableReady}
        clockOffset={clockOffset}
        pending={entries.some((entry) => runner.isPending(entry.task.id))}
        label={(open) => t('Undo Ready for %@', nameOf(open))}
        testId={`undo-ready-${id}`}
        since={sinceOf(entries)}
        undo={(open) => together(open, 'kitchen.recallTask', nameOf(open), true)}
        after={later}
      />
    ) : (
      later
    );
  };

  const groupId = (group: StationGroup) => `${group.count > 1 ? 'group-' : ''}${ref}-${group.portion.portionNo}`;
  const nameSome = (group: StationGroup) => (entries: Entry[]) => counted(entries.length, displayName(group.portion));

  /** One button for the whole row, as wide as the ticket. A row of one keeps the single portion's own identifier. */
  function groupControl(group: StationGroup) {
    const name = displayName(group.portion);
    const id = groupId(group);
    const pending = group.entries.some((entry) => runner.isPending(entry.task.id));
    const all = (type: string) => () => together(group.entries, type, counted(group.count, name));
    switch (group.state) {
      case 'queued':
        return <ActionButton title={t('Start')} icon="flame" pending={pending} label={t('Start %@', counted(group.count, name))} testId={`start-${id}`} since={sinceOf(group.entries)} onClick={all('kitchen.startTask')} />;
      case 'preparing':
        return <ActionButton title={t('Ready')} icon="check" kind="ready" pending={pending} label={t('Mark %@ ready', counted(group.count, name))} testId={`ready-${id}`} since={sinceOf(group.entries)} onClick={all('kitchen.readyTask')} />;
      case 'ready':
        return <Badge text={t('Ready')} tone="good" testId={`done-${id}`} />;
      default:
        return <Badge text={humanize(group.state)} tone="neutral" />;
    }
  }

  /**
   * What takes the step of a row back. After Start it stands beside the dish, away from Ready, in a
   * place that is kept for it from the beginning. After Ready it stands at the end of the line where
   * the button was; later, several portions are marked not ready one by one, as a whole row is rarely meant then.
   */
  function groupUndo(group: StationGroup) {
    return (
      <>
        <span className="undo-place">
          <span className="button button-small undo undo-kept" aria-hidden="true">
            <Icon name="undo" size={18} />
            <span>{t('Undo')}</span>
          </span>
          {group.state === 'preparing' ? undoStart(group.entries, nameSome(group), groupId(group)) : null}
        </span>
        {group.state === 'ready' ? <span className="undo-ready">{undoReady(group.entries, nameSome(group), groupId(group))}</span> : null}
      </>
    );
  }

  /** The same step for one portion of an opened row. */
  function singleControl(entry: Entry) {
    const name = displayName(entry.portion);
    const n = entry.portion.portionNo;
    const pending = runner.isPending(entry.task.id);
    switch (entry.task.state) {
      case 'queued':
        return <ActionButton title={t('Start')} icon="flame" kind="plain" small pending={pending} label={t('Start %@, portion %lld', name, n)} testId={`start-${ref}-${n}`} since={sinceOf([entry])} onClick={() => act([entry.task], 'kitchen.startTask', name)} />;
      case 'preparing':
        return (
          <span className="row-end">
            {undoStart([entry], () => name, `${ref}-${n}`)}
            <ActionButton title={t('Ready')} icon="check" kind="plain" small pending={pending} label={t('Mark %@, portion %lld ready', name, n)} testId={`ready-${ref}-${n}`} since={sinceOf([entry])} onClick={() => act([entry.task], 'kitchen.readyTask', name)} />
          </span>
        );
      case 'ready':
        return (
          <span className="row-end">
            {undoReady([entry], () => name, `${ref}-${n}`)}
            <Badge text={t('Ready')} tone="good" testId={`done-${ref}-${n}`} />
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
      <TicketHeader order={order} isNewUntil={isNewUntil} />
      {groups.map((group) => {
        const isOpen = open.has(group.id) && canOpen(group);
        const dish = (
          <>
            <span className="count">{group.count}</span>
            <span className="dish-name">
              {namesStation ? <span className="prep-station">{group.stationLabel}</span> : null}
              <span className="prep-name">{displayName(group.portion)}</span>
            </span>
            {/* Its room is kept, so the name does not move when the row can be opened. */}
            <span className={isOpen ? 'arrow turned' : canOpen(group) ? 'arrow' : 'arrow arrow-none'}>
              <Icon name="chevron" />
            </span>
          </>
        );
        // Beside a short name there is room for the word Undo, also on a narrow ticket.
        const roomy = displayName(group.portion).length + t('Undo').length <= 15;
        const others = otherStations(group);
        return (
          <div className="row" key={group.id} data-tasks={group.entries.map((entry) => entry.task.id).join(' ')}>
            <div className={roomy ? 'row-cook row-roomy' : 'row-cook'} data-testid={`dish-${ref}-${group.portion.portionNo}`}>
              {canOpen(group) ? (
                <button type="button" className="dish" aria-expanded={isOpen} title={group.count > 1 ? t('Shows each portion') : t('Shows more for this item')} onClick={() => toggle(group.id)} data-testid={`each-${ref}-${group.portion.portionNo}`}>
                  {dish}
                </button>
              ) : (
                <div className="dish">{dish}</div>
              )}
              {groupUndo(group)}
              {hasDetails(group.portion) ? (
                <div className="dish-details">
                  <DishDetails portion={group.portion} changeKind={openChange(group.portion, order)?.kind} />
                </div>
              ) : null}
              <div className="step">{groupControl(group)}</div>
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
                    <span>{group.count > 1 ? t('Report a mistake with one') : t('Report a mistake')}</span>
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
  const making = orders.filter((o) => o.readiness !== 'handed_off').length - ready - held;
  const line = useRef<HTMLDivElement>(null);
  useSteadyHeight(line);
  return (
    <div className="badges pass-summary" ref={line} data-testid="pass-summary">
      {ready + decisions + making + held === 0 ? (
        <p className="quiet" data-testid="board-clear">
          <Icon name="done" /> {t('Nothing waiting at the pass')}
        </p>
      ) : null}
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
  isNewUntil?: number;
  /** Handed off a moment ago: it stays where it was while that can be undone. */
  leaving: boolean;
  handoff: (undo: boolean) => void;
  present: (sheet: BoardSheet) => void;
}

/**
 * A ticket as the pass reads it. The first line answers the pass's question: can this go. If not, each
 * item says which station still owes it. Opening a row shows every portion's progress and where a
 * remake is ordered.
 */
function PassTicket({ order, gone, workspace, runner, isNewUntil, leaving, handoff, present }: PassTicketProps) {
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

  // Food being made is nothing to worry about. It stands out once the order is late, as its time does.
  const target = useContext(TicketTarget);
  const now = useNow(15_000) + useContext(ServerClock);
  const making: Tone = order.firstReleasedAt && wait(elapsed(order.firstReleasedAt, now).minutes, target) !== 'onTime' ? 'warning' : 'neutral';

  // Hand off, its Undo and Open replacement stand in one place.
  const at = since(usePlaces([['handoff', `${order.run?.id}, ${runIsOpen(order) ? 'here' : leaving ? 'leaving' : 'gone'}`]]), ['handoff']);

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
      status = [t('Being made'), making, 'hourglass'];
      break;
    case 'ready':
      status = [t('Ready to hand off'), 'good', 'done'];
      break;
    case 'handed_off':
      status = closedByManager(order) ? [t('Closed by a manager'), 'neutral', 'done'] : [t('Handed off'), 'info', 'done'];
      break;
    default:
      status = [t('Nothing to prepare'), 'neutral', 'circle'];
  }
  const notReadyHint = missingLines[0] ? t('Missing: %@', missingLines[0]) : order.changes.length > 0 ? t('Needs a decision') : order.blockedLines[0] ? blockedText(order.blockedLines[0]) : t('Not ready yet');
  const runName = order.run ? tripName(order.run, order.handoffs) : null;

  // The one that can be undone is said beside its Undo, where Hand off was.
  const last = leaving ? order.handoffs.find((entry) => entry.generation === order.run?.generation) : undefined;
  const earlier = order.handoffs.filter((entry) => entry !== last);
  const handoffWords = (entry: BoardOrder['handoffs'][number]) => {
    const who = entry.by ?? t('someone');
    const time = clock(entry.committedAt, timeZone);
    const name = tripName(entry, order.handoffs);
    if (entry.closedByManager) return name ? t('%@ closed by a manager at %@: %@', name, time, who) : t('Closed by a manager at %@: %@', time, who);
    return name ? t('%@ handed off at %@ by %@', name, time, who) : t('Handed off at %@ by %@', time, who);
  };

  function taskChips(portion: Portion) {
    if (portion.tasks.length > 0 && portion.tasks.every((task) => task.state === 'ready')) return <Badge text={t('Ready')} tone="good" />;
    return portion.tasks.map((task) =>
      task.state === 'ready' ? (
        <Badge key={task.id} text={t('%@ ready', task.stationLabel)} tone="good" />
      ) : task.state === 'preparing' ? (
        <Badge key={task.id} text={t('%@ started', task.stationLabel)} tone={making} icon="flame" />
      ) : (
        <Badge key={task.id} text={t('%@ not started', task.stationLabel)} tone={making} icon="circle" />
      ),
    );
  }

  return (
    <article className={gone ? 'ticket ticket-gone' : 'ticket'} ref={card} {...ticketProps(order, gone)}>
      <TicketHeader order={order} isNewUntil={isNewUntil} />
      <div className="badges">
        <Badge text={status[0]} tone={status[1]} icon={status[2]} testId={`readiness-${ref}`} />
        {order.run && runName ? <Badge text={runName} tone="info" icon={isReplacement(order.run) ? 'again' : 'list'} /> : null}
      </div>
      {order.run?.reason && isReplacement(order.run) ? <p className="quiet">{t('Reason: %@', order.run.reason)}</p> : null}
      {order.changes.map((change) => (
        <div className="change" key={change.id} data-testid={`change-${ref}`}>
          <ChangeWords change={change} marked />
          {workspace.can('kitchen.resolve') ? (
            <div className="badges">
              {offered(change, workspace.can('kitchen.remake')).map((decision) => (
                <button type="button" key={decision} className="button button-plain button-small" onClick={() => present(decision === REPLACEMENT ? { kind: 'replacement', order } : { kind: 'decision', order, change, decision })} data-testid={`decision-${decision}-${ref}`}>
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
        const waiting = owed(group.portions);
        // The line is there from the start and stays: nothing under it moves when a station is through.
        const progress = !runIsOpen(order) && !leaving ? null : (
          <span className={`prep-owed tone-${waiting.length > 0 ? making : 'good'}`} data-testid={`owed-${ref}-${group.portion.portionNo}`}>
            <Icon name={waiting.length > 0 ? 'hourglass' : 'check'} size={15} />{' '}
            {waiting.length > 0 ? waiting.map((station) => (station.count === group.count ? station.label : t('%@ at %@', String(station.count), station.label))).join(' · ') : t('Ready')}
          </span>
        );
        const summary = (
          <span className="prep">
            <span className="count">{group.count}</span>
            <span className="prep-body">
              <span className="prep-name">{displayName(group.portion)}</span>
              <DishDetails portion={group.portion} changeKind={openChange(group.portion, order)?.kind} atPass />
              {progress}
            </span>
          </span>
        );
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
      {earlier.length > 0 ? (
        <ul className="handoffs" data-testid={`handoffs-${ref}`}>
          {earlier.map((entry) => (
            <li key={`${entry.generation}-${entry.committedAt}`}>
              <Icon name="done" size={16} /> {handoffWords(entry)}
            </li>
          ))}
        </ul>
      ) : null}
      {workspace.can('kitchen.handoff') && runIsOpen(order) ? (
        <div className="handoff" data-handoff={order.id}>
          <ActionButton
            title={t('Hand off')}
            icon="handoff"
            pending={runner.isPending(`handoff-${order.id}`)}
            disabled={order.readiness !== 'ready'}
            hint={order.readiness === 'ready' ? t('Hands the whole order to the guest or server') : notReadyHint}
            testId={`handoff-${ref}`}
            since={at}
            onClick={() => handoff(false)}
          />
        </div>
      ) : null}
      {leaving ? (
        <div className="handoff" data-handoff={order.id}>
          <ActionButton title={t('Undo')} icon="undo" kind="plain" pending={runner.isPending(`undo-handoff-${order.id}`)} label={t('Undo Hand off for ticket %@', ref)} testId={`undo-handoff-${ref}`} since={at} onClick={() => handoff(true)} />
          {last ? <p className="quiet small">{handoffWords(last)}</p> : null}
        </div>
      ) : null}
      {workspace.can('kitchen.remake') && order.readiness === 'handed_off' && !leaving && order.portions.length > 0 ? (
        <ActionButton title={t('Open replacement')} icon="again" kind="plain" testId={`replacement-${ref}`} since={at} onClick={() => present({ kind: 'replacement', order })} />
      ) : null}
    </article>
  );
}
