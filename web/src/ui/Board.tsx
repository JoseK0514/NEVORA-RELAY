import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { clock, counted, change as changeText, displayName, humanize, modifier, oneLine, quantity, remakeReason, serviceType } from '../format.ts';
import { t } from '../i18n.ts';
import { contributes, defaultTargetMinutes, missing, passGroups, type PassGroup, shownNote, spansStations, type StationGroup, stationGroups, type Total, totals, undoable, visibleOrders, type Entry } from '../kitchen.ts';
import type { LiveState, LiveStore } from '../live.ts';
import { ActionRunner, type Commander, SKIPPED, type Workspace } from '../model.ts';
import type { BoardOrder, Change, Portion, Task } from '../types.ts';
import { ActionButton, Badge, Banner, Elapsed, EnvironmentBadge, Icon, type IconName, Sheet, TicketTarget, type Tone, useNow, useStore } from './parts.tsx';
import { DecisionSheet, decisionTitle, MistakeSheet, RemakeSheet, ReplacementSheet, type SheetContext } from './Sheets.tsx';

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
  lock?: () => void;
}

export function Board({ model, live, workspace, mode, environment, lock }: BoardProps) {
  const state = useStore(live, live.getState);
  const [runner] = useState(() => new ActionRunner());
  useStore(runner, runner.getVersion);
  const [sheet, setSheet] = useState<BoardSheet | null>(null);
  const [showsHandedOff, setShowsHandedOff] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const known = useRef<Set<string> | null>(null);

  const board = state.board;
  const orders = useMemo(() => (board ? visibleOrders(board.orders, mode) : []), [board, mode]);
  const done = useMemo(() => (board && mode === 'expediter' ? board.orders.filter((o) => o.readiness === 'handed_off') : []), [board, mode]);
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
    if (added.length === 1) setAnnouncement(t('New ticket %@', added[0] ?? ''));
    else if (added.length > 1) setAnnouncement(t('%lld new tickets', added.length));
  }, [board, orders]);

  // A confirmation is read once, then leaves on its own.
  const feedback = runner.feedback;
  useEffect(() => {
    if (feedback?.kind !== 'success') return;
    const timer = setTimeout(() => runner.dismiss(), 3500);
    return () => clearTimeout(timer);
  }, [feedback, runner]);

  function send(type: string, orderId: string, taskId: string) {
    // Taking a Start back is the one step a cook should see confirmed in words.
    const reference = live.getState().board?.orders.find((o) => o.id === orderId)?.displayReference;
    const success = type === 'kitchen.undoStart' && reference ? t('Start undone on ticket %@', reference) : undefined;
    void runner.enqueue(
      orderId,
      taskId,
      async () => {
      const now = live.getState().board?.orders.find((o) => o.id === orderId);
      const portion = now?.portions.find((p) => p.tasks.some((task) => task.id === taskId));
      if (!now?.run || !portion) {
        // The ticket left the board while this waited its turn: nothing to send.
        await live.refresh();
        throw SKIPPED;
      }
      try {
        await model.command(type, { taskId, expectedOrderVersion: now.version, expectedRunVersion: now.run.version, expectedAttemptVersion: portion.version });
      } finally {
        // Whatever the outcome, show what the server now holds before the next action is sent.
        await live.refresh();
      }
      },
      success,
    );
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
  const title = mode === 'expediter' ? t('Pass · %@', workspace.userName) : stations ? `${stations} · ${workspace.userName}` : workspace.userName;
  // The page around an embedded board has its own <main>.
  const Tickets = lock ? 'main' : 'div';
  const ctx: SheetContext = { model, live, board: runner, close: () => setSheet(null) };
  const grid = (list: BoardOrder[]) => (
    <div className="grid">
      {list.map((order) =>
        mode === 'station' ? (
          <StationTicket
            key={order.id}
            order={order}
            runner={runner}
            highlighted={highlighted !== null && contributes(order, highlighted)}
            canReport={workspace.can('kitchen.work')}
            clockOffset={state.serverClockOffset}
            act={(task, type) => send(type, order.id, task.id)}
            report={(portion) => setSheet({ kind: 'mistake', order, portion })}
          />
        ) : (
          <PassTicket key={order.id} order={order} workspace={workspace} runner={runner} handoff={() => handoff(order)} present={setSheet} />
        ),
      )}
    </div>
  );

  return (
    <TicketTarget value={board?.targetTicketMinutes ?? defaultTargetMinutes}>
      <div className="board">
        <div className="board-top">
          {lock ? (
            <header className={title.length > 48 ? 'bar bar-long' : 'bar'}>
              <button type="button" className="button button-plain button-small" onClick={lock} data-testid="lock-device">
                <Icon name="lock" />
                <span>{t('Lock')}</span>
              </button>
              <h1 data-testid="board-title">{title}</h1>
              {environment ? <EnvironmentBadge label={environment} /> : <span />}
            </header>
          ) : null}
          <StatusBar state={state} live={live} timeZone={workspace.location.timezone} totals={stationTotals} highlighted={highlighted} setHighlighted={setHighlighted} />
        </div>
        <Tickets className="tickets">
          {!board ? (
            !state.boardAvailable ? (
              <Empty title={t('No kitchen access')} text={t('Your role doesn’t include the kitchen board.')} icon="lock" />
            ) : state.boardError ? (
              <div className="empty" role="alert">
                <h2>{t('Couldn’t load')}</h2>
                <p>{state.boardError}</p>
                <ActionButton title={t('Try again')} kind="plain" onClick={() => void live.refresh()} />
              </div>
            ) : (
              <p className="empty quiet" role="status">
                <span className="spinner" aria-hidden="true" /> {t('Loading tickets…')}
              </p>
            )
          ) : orders.length === 0 && done.length === 0 ? (
            <Empty title={mode === 'station' ? t('No tickets for this station') : t('Nothing at the pass')} text={t('New tickets appear here on their own when the POS releases them.')} icon="done" testId="board-empty" />
          ) : (
            <>
              {mode === 'expediter' ? (
                orders.length === 0 ? (
                  <p className="quiet" data-testid="board-clear">
                    <Icon name="done" /> {t('Nothing waiting at the pass')}
                  </p>
                ) : (
                  <PassSummary orders={orders} />
                )
              ) : null}
              {grid(orders)}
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
                  {showsHandedOff ? grid(done) : null}
                </>
              ) : null}
            </>
          )}
        </Tickets>
        <div className="sr-only" role="status" aria-live="polite" data-testid="announcement">
          {announcement}
        </div>
        {feedback?.kind === 'success' ? (
          <div className="toast" role="status" data-testid="toast">
            <Icon name="done" /> {feedback.message}
          </div>
        ) : null}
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
  timeZone: string;
  totals: Total[];
  highlighted: string | null;
  setHighlighted: (key: string | null) => void;
}

/** Shown only while there is something to say: a connection notice, and what is left to make. */
function StatusBar({ state, live, timeZone, totals: list, highlighted, setHighlighted }: StatusBarProps) {
  const stale = state.connection !== 'live';
  if (!stale && !state.authorityNotice && list.length === 0) return null;
  // While the link is down the tickets on screen are old, and the banner says how old.
  let connectionText = t('Reconnecting. Showing the last known tickets; they may be out of date.');
  if (!state.board) connectionText = t('Connecting to the kitchen…');
  else if (state.lastSyncedAt) connectionText = t('Reconnecting. These tickets were last updated at %@.', clock(new Date(state.lastSyncedAt).toISOString(), timeZone));
  return (
    <div className="status">
      {stale ? <Banner text={connectionText} tone="warning" testId="connection-banner" /> : null}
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
      ) : null}
    </div>
  );
}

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
  runner: ActionRunner;
  highlighted: boolean;
  canReport: boolean;
  /** How far the server's clock is ahead of this device's; the time left to undo is the server's. */
  clockOffset: number;
  act: (task: Task, type: string) => void;
  report: (portion: Portion) => void;
}

/**
 * A ticket as a cook reads it: one row for each different thing to make, with how many. One tap
 * starts or finishes the whole row; opening it shows each portion, and where a mistake is reported.
 */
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

function StationTicket({ order, runner, highlighted, canReport, clockOffset, act, report }: StationTicketProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const groups = stationGroups(order);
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
      onClick={() => act(entry.task, 'kitchen.recallTask')}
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
        undo={(open) => {
          for (const entry of open) act(entry.task, 'kitchen.undoStart');
        }}
      />
    ) : null;

  /** One button for the whole row. A row of one keeps the single portion's own identifier. */
  function groupControl(group: StationGroup) {
    const name = displayName(group.portion);
    const id = `${group.count > 1 ? 'group-' : ''}${ref}-${group.portion.portionNo}`;
    const pending = group.entries.some((entry) => runner.isPending(entry.task.id));
    const all = (type: string) => () => {
      for (const entry of group.entries) act(entry.task, type);
    };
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
        return <ActionButton title={t('Start')} icon="flame" kind="plain" small pending={pending} label={t('Start %@, portion %lld', name, n)} testId={`start-${ref}-${n}`} onClick={() => act(entry.task, 'kitchen.startTask')} />;
      case 'preparing':
        return (
          <span className="row-end">
            {undoStart([entry], name, `${ref}-${n}`)}
            <ActionButton title={t('Ready')} icon="check" kind="plain" small pending={pending} label={t('Mark %@, portion %lld ready', name, n)} testId={`ready-${ref}-${n}`} onClick={() => act(entry.task, 'kitchen.readyTask')} />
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

  /** What another station has finished on the same food, so a cook knows it is waiting on them. */
  function otherStations(group: StationGroup): string | null {
    const ready = new Map<string, number>();
    for (const entry of group.entries) {
      for (const task of entry.portion.tasks) {
        if (!task.mine && task.state === 'ready') ready.set(task.stationLabel, (ready.get(task.stationLabel) ?? 0) + 1);
      }
    }
    if (ready.size === 0) return null;
    return [...ready].map(([label, n]) => (n === group.count ? t('%@ ready', label) : t('%@ ready: %lld of %lld', label, n, group.count))).join(' · ');
  }

  return (
    <article className={`ticket${highlighted ? ' ticket-highlighted' : ''}`} aria-label={t('Ticket %@', ref)} data-testid={`ticket-${ref}`}>
      <TicketHeader order={order} />
      {groups.map((group) => {
        const isOpen = open.has(group.id) && canOpen(group);
        const summary = <Preparation portion={group.portion} count={group.count} station={namesStation ? group.stationLabel : undefined} />;
        const others = otherStations(group);
        return (
          <div className="row" key={group.id}>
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
  return (
    <div className="badges" data-testid="pass-summary">
      {ready > 0 ? <Badge text={t('Ready to hand off: %lld', ready)} tone="good" /> : null}
      {decisions > 0 ? <Badge text={t('Needs a decision: %lld', decisions)} tone="warning" icon="pencil" /> : null}
      {making > 0 ? <Badge text={t('Being made: %lld', making)} tone="neutral" icon="hourglass" /> : null}
      {held > 0 ? <Badge text={t('Held: %lld', held)} tone="neutral" icon="pause" /> : null}
    </div>
  );
}

const replacementName = (generation: number) => (generation > 2 ? t('Replacement %lld', generation - 1) : t('Replacement'));

interface PassTicketProps {
  order: BoardOrder;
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
function PassTicket({ order, workspace, runner, handoff, present }: PassTicketProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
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
  const notReadyHint = missingLines[0] ? t('Missing: %@', missingLines[0]) : order.changes.length > 0 ? t('Needs a decision') : t('Not ready yet');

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
    <article className="ticket" aria-label={t('Ticket %@', ref)} data-testid={`ticket-${ref}`}>
      <TicketHeader order={order} />
      <div className="badges">
        <Badge text={status[0]} tone={status[1]} icon={status[2]} testId={`readiness-${ref}`} />
        {order.run && order.run.generation > 1 ? <Badge text={replacementName(order.run.generation)} tone="info" icon="again" /> : null}
      </div>
      {order.run?.reason && order.run.generation > 1 ? <p className="quiet">{t('Reason: %@', order.run.reason)}</p> : null}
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
          <Icon name="alert" size={16} /> {t('%@ %@ is not sent to any station. A manager needs to give it one.', quantity(line.quantity), line.name)}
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
            return (
              <li key={`${entry.generation}-${entry.committedAt}`}>
                <Icon name="done" size={16} /> {entry.generation > 1 ? t('%@ handed off at %@ by %@', replacementName(entry.generation), time, who) : t('Handed off at %@ by %@', time, who)}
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
