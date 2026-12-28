// The records kept of everything: problems, the audit log, exports, and recovery after a restore.
import { useEffect, useState } from 'react';
import { t } from '../../i18n.ts';
import { type ActionRunner, SKIPPED } from '../../model.ts';
import { ActionButton, Icon, type IconName } from '../../ui/parts.tsx';
import { Field, FormSheet, LinkButton, LoadGate, ReasonField, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { useOpenedFrom, useQuery } from '../router.tsx';
import { toMore } from '../setup.ts';
import type { Part } from '../skeleton.tsx';
import { Segments, StationSwitches } from '../stock/parts.tsx';
import { type Dish, RecipeEditor } from '../stock/RecipeEditor.tsx';
import { Counted } from '../stock/StockSheets.tsx';
import type { MenuCatalog, Recipe, RecipeList, Station } from '../stock/types.ts';
import { inOrder, itemTitle } from '../stock/words.ts';
import { Choices, EmptyCard, Fact, Note, useUnits, useZone } from './parts.tsx';
import { fixFor, isJob, jobToRetry, mayRoute, ordersSentText, outcomesOf, plainSummary, problemText, problemTitle, resolvable, unconfirmed } from './problems.ts';
import type { AuditLog, DailyReview, ExceptionItem, IntegrationStatus, RecoveryStatus } from './shapes.ts';
import { actorName, amount, auditAction, dash, dateTime, decisionWords, jobRunning, jobStateName, join, joinPages, kitchenWords, knownReason, parseAmount, REVIEWED as reviewed, reasonValid, resolutionName, serviceDay, unitLabel, whyNotDay } from './words.ts';

// MARK: Problems

const PROBLEMS_SHAPE: Part[] = [
  { title: true, rows: 1, detail: 2 },
  { title: true, rows: 1, detail: 2 },
];
const AUDIT_SHAPE: Part[] = [{ rows: 8, detail: 1 }];

export function ProblemsScreen() {
  const owner = useOwner();
  const zone = useZone();
  const runner = useActions();
  const [query, setQuery] = useQuery();
  const status = query.get('show') === 'resolved' ? 'resolved' : 'open';
  const load = useLoad<{ exceptions: ExceptionItem[] }>('/exceptions', { status }, ({ exceptions }) => exceptions.some((item) => jobRunning(item.jobState)));
  const back = useOpenedFrom((path) => path === '/today' || path === '/overview', toMore);
  const [resolving, setResolving] = useState<ExceptionItem | null>(null);
  const fixes = useFixes(runner);
  const unitOf = useUnits();
  // Also after a refusal: someone else may have tried it again first.
  const retry = async (jobId: string) => {
    await runner.run(`retry-${jobId}`, () => owner.command('pos.retryJob', { jobId }));
    await load.reload();
  };
  return (
    <Screen title={t('Problems')} back={back} runner={runner} testId="problems">
      <Segments label={t('Show')} value={status} onChange={(value) => setQuery({ show: value === 'resolved' ? value : '' })} options={[{ value: 'open', label: t('Not solved') }, { value: 'resolved', label: t('Solved') }]} testId="exceptions" />
      <LoadGate load={load} waiting={PROBLEMS_SHAPE}>
        {({ exceptions }) =>
          exceptions.length === 0 ? (
            <EmptyCard title={status === 'open' ? t('No open problems') : t('Nothing has been solved yet')} icon="done" testId="exceptions-empty" />
          ) : (
            <>
              {exceptions.map((item) => (
                <Section key={item.id} title={problemTitle(item)} testId="exception">
                  <div className="o-row d-stack">
                    {isJob(item) && item.orderReference ? <strong>{t('Order #%@', item.orderReference)}</strong> : null}
                    <p>{problemText(item, unitOf)}</p>
                    <JobState item={item} />
                    <ProblemActions item={item} fixes={fixes} resolve={() => setResolving(item)} retry={retryOf(item, exceptions)} again={retry} busy={runner} />
                  </div>
                  {item.status === 'open' ? null : (
                    <>
                      {unconfirmed(item) || byServer(item) ? null : <Fact label={t('Resolution')} value={resolutionName(item.resolution ?? item.status)} />}
                      {item.resolutionNote && !byServer(item) ? <Fact label={t('Note')} value={knownReason(item.resolutionNote)} /> : null}
                      {item.resolvedBy && item.resolvedAt ? <Fact label={t('Resolved by')} value={`${item.resolvedBy} · ${dateTime(item.resolvedAt, zone)}`} /> : null}
                    </>
                  )}
                </Section>
              ))}
            </>
          )
        }
      </LoadGate>
      {resolving ? <ResolveSheet item={resolving} done={() => runner.confirm(isJob(resolving) ? t('Notice closed. The update still needs review.') : t('Problem closed'))} onClose={() => setResolving(null)} /> : null}
      {fixes.sheet}
    </Screen>
  );
}

/** The sentence above already says it. */
const byServer = (item: ExceptionItem): boolean => isJob(item) && item.resolution === 'reprocessed';

/** The same work can have closed notices behind it. One button for it is enough. */
const retryOf = (item: ExceptionItem, all: ExceptionItem[]): string | null => {
  const jobId = jobToRetry(item);
  return jobId !== null && all.find((other) => jobToRetry(other) === jobId) === item ? jobId : null;
};

/** Where a retry has come to, and on a closed notice that the update itself is still not made. */
function JobState({ item }: { item: ExceptionItem }) {
  if (!isJob(item) || unconfirmed(item) || !(jobRunning(item.jobState) || (item.status !== 'open' && item.jobState === 'needs_review'))) return null;
  return (
    <p className="d-state" role="status" data-testid="job-state">
      <Icon name={jobRunning(item.jobState) ? 'again' : 'alert'} size={18} /> {jobStateName(item.jobState)}
    </p>
  );
}

interface ProblemActionsProps {
  item: ExceptionItem;
  fixes: ReturnType<typeof useFixes>;
  resolve: () => void;
  /** The failed work this problem can try again. */
  retry: string | null;
  again: (jobId: string) => Promise<void>;
  busy: ActionRunner;
}

/** What fixes the problem first, with the way to its order. Last, apart from the repair: since when it is open, and closing it by hand. */
function ProblemActions({ item, fixes, resolve, retry, again, busy }: ProblemActionsProps) {
  const owner = useOwner();
  const zone = useZone();
  const open = item.status === 'open';
  const fix = open ? fixFor(item, owner.canAny) : null;
  const resolves = open && resolvable(item) && owner.can('exceptions.manage');
  const order = item.orderId && item.orderReference && owner.can('orders.view') ? `/orders/${item.orderId}` : null;
  const sameOrder = fix?.kind === 'open' && fix.to === order;
  const name = item.orderReference ? `#${item.orderReference}` : undefined;
  const retries = retry !== null && owner.can('exceptions.manage') ? retry : null;
  // Beside a retry it comes last: the two short buttons then share one line on a phone.
  const wayThere = fix?.kind === 'open' ? <LinkButton to={fix.to} named={sameOrder ? name : undefined} title={fix.title} kind={retries ? 'plain' : 'action'} small testId="fix-problem" /> : null;
  return (
    <>
      {fix?.kind === 'ask' ? (
        <p className="o-row-detail" data-testid="fix-ask">
          <Icon name="info" size={16} /> {fix.text}
        </p>
      ) : null}
      {(fix && fix.kind !== 'ask') || order || retries ? (
        <div className="d-buttons">
          {retries ? <ActionButton title={t('Try again')} icon="again" small pending={busy.isPending(`retry-${retries}`)} onClick={() => void again(retries)} testId="retry-job" /> : null}
          {retries ? null : wayThere}
          {fix && fix.kind !== 'ask' && fix.kind !== 'open' ? <ActionButton title={fix.title} small pending={fixes.pending(item)} disabled={fixes.busy} onClick={() => void fixes.start(item, fix.kind)} testId="fix-problem" /> : null}
          {retries ? wayThere : null}
          {order && !sameOrder ? <LinkButton to={order} named={name} title={t('Open order %@', name ?? '')} small /> : null}
        </div>
      ) : null}
      <div className="d-raised">
        <p className="o-row-detail">{t('Raised %@', dateTime(item.createdAt, zone))}</p>
        {resolves ? <ActionButton title={isJob(item) ? t('Close notice…') : t('Close problem…')} icon="check" kind="plain" small onClick={resolve} testId="resolve-exception" /> : null}
      </div>
    </>
  );
}

type FixSheet = { kind: 'route'; item: ExceptionItem; dish: Dish; stationIds: string[]; stations: Station[] } | { kind: 'recipe'; dish: Dish; recipe: Recipe | null; modifiers: boolean };

/** Starts a fix: reads what its sheet needs, then opens the sheet here, over the problem it is about. */
export function useFixes(runner: ReturnType<typeof useActions>) {
  const owner = useOwner();
  const [sheet, setSheet] = useState<FixSheet | null>(null);
  const close = () => setSheet(null);
  /** The step cannot be taken, and why: said in place of the usual refusal. */
  const stop = (title: string, message: string): never => {
    runner.fail(new Error(message), title);
    throw SKIPPED;
  };
  const keyOf = (item: ExceptionItem) => `fix-${item.id}`;
  const route = async (item: ExceptionItem) => {
    const { items, stations } = await owner.get<MenuCatalog>('/menu');
    setSheet({ kind: 'route', item, dish: dishOf(item, items), stationIds: items.find((m) => m.id === item.menuItemId)?.stationIds ?? [], stations });
  };
  const begin: Record<'route' | 'menu' | 'recipe', (item: ExceptionItem) => Promise<void>> = {
    route,
    /** The menu is read from the POS, and the item that was missing goes straight on to its stations. */
    menu: async (item) => {
      const { connection } = await owner.get<IntegrationStatus>('/integration');
      if (!connection) return stop(t('The POS is not connected'), t('Connect it under Setup, then Restaurant. The menu comes from there.'));
      await owner.command('pos.importMenu', { connectionId: connection.id });
      const { exceptions } = await owner.get<{ exceptions: ExceptionItem[] }>('/exceptions', { status: 'open' });
      const now = exceptions.find((e) => e.id === item.id);
      if (!now) return runner.confirm(t('Menu updated'));
      if (now.menuItemId === null) return stop(t('Still not in the menu'), t('The menu is up to date, and the POS doesn’t list this item in it. Check the item in the POS, then update the menu again.'));
      if (owner.canAny(mayRoute)) await route(now);
      else runner.confirm(t('Menu updated'));
    },
    recipe: async (item) => {
      const [{ items }, { recipes }] = await Promise.all([owner.get<MenuCatalog>('/menu'), owner.get<RecipeList>('/recipes')]);
      const recipeId = items.find((m) => m.id === item.menuItemId)?.recipeId ?? item.recipeId;
      setSheet({ kind: 'recipe', dish: dishOf(item, items), recipe: recipes.find((r) => r.id === recipeId) ?? null, modifiers: item.type === 'UNMAPPED_MODIFIER' });
    },
  };
  return {
    busy: runner.pending.size > 0,
    pending: (item: ExceptionItem) => runner.isPending(keyOf(item)),
    start: (item: ExceptionItem, kind: 'route' | 'menu' | 'recipe') => runner.run(keyOf(item), () => begin[kind](item)),
    sheet:
      sheet?.kind === 'route' ? (
        <RouteSheet {...sheet} done={(sent) => runner.confirm(ordersSentText(sheet.dish.name, sent))} onClose={close} />
      ) : sheet?.kind === 'recipe' ? (
        <RecipeEditor existing={sheet.recipe} menuItem={sheet.dish} atModifiers={sheet.modifiers} done={() => runner.confirm(t('Recipe published. Portions nobody has started use it from now on.'))} onClose={close} />
      ) : null,
  };
}

/**
 * The dish a problem is about. The menu lists only what the POS still sells, but orders for a dish
 * it has dropped are still waiting, and its stations and recipe can still be set.
 */
function dishOf(item: ExceptionItem, items: MenuCatalog['items']): Dish {
  const listed = items.find((m) => m.id === item.menuItemId);
  if (listed) return { id: listed.id, name: itemTitle(listed) };
  if (!item.menuItemId) throw new Error(t('Item not in the menu yet'));
  return { id: item.menuItemId, name: item.itemName ?? t('The item'), sold: false };
}

/** Where an item is prepared, and with the same tap the orders waiting for it. */
function RouteSheet({ item, dish, stationIds: current, stations, done, onClose }: { item: ExceptionItem; dish: Dish; stationIds: string[]; stations: Station[]; done: (sent: number) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(current));
  const stationIds = inOrder(chosen, stations);
  const submit = async () => {
    let sent = 0;
    const ok = await runner.run('route', async () => {
      sent = Number((await owner.command('exceptions.routeItem', { exceptionId: item.id, stationIds })).result?.ordersSent ?? 0);
    });
    if (ok) done(sent);
    return ok;
  };
  return (
    <FormSheet title={t('Where is %@ made?', dish.name)} confirm={t('Send')} disabled={stationIds.length === 0} runner={runner} submit={submit} onClose={onClose} testId="route-sheet">
      <StationSwitches stations={stations} chosen={chosen} onChange={setChosen} hint={dish.sold === false ? t('The POS no longer sells this item. Waiting orders go to the kitchen now.') : t('Waiting orders go to the kitchen now.')} testId="route-station" />
    </FormSheet>
  );
}

function ResolveSheet({ item, done, onClose }: { item: ExceptionItem; done: () => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const unitOf = useUnits();
  // A dish still without a station can’t be closed as fixed: choosing its station closes the problem.
  const stuck = item.type === 'UNROUTED_ITEM';
  const job = isJob(item);
  const outcomes = outcomesOf(item);
  const [resolution, setResolution] = useState(outcomes[0] ?? 'accepted');
  const [note, setNote] = useState('');
  const submit = async () => {
    const ok = await runner.run('resolve', () => owner.command('exceptions.resolve', { exceptionId: item.id, resolution, note: note.trim() }));
    if (ok) done();
    return ok;
  };
  return (
    <FormSheet title={job ? t('Close notice') : t('Close problem')} confirm={job ? t('Close notice') : t('Close problem')} disabled={!reasonValid(note)} runner={runner} submit={submit} onClose={onClose} testId="resolve-sheet">
      <p>{plainSummary(item, unitOf)}</p>
      <Choices legend={t('Outcome')} options={outcomes.map((each) => [each, resolutionName(each)] as const)} value={resolution} onChange={setResolution} />
      {job ? <p>{t('This closes only the notice. The update stays in Failed work, under POS connection, until someone retries it.')}</p> : null}
      {stuck ? <p>{t('The kitchen will not make this dish for this order.')}</p> : null}
      <ReasonField label={t('What was done')} hint={t('At least three characters.')} value={note} onChange={setNote} />
    </FormSheet>
  );
}

// MARK: Audit log

interface OlderEvents {
  events: AuditLog['events'];
  next: string | null;
}

const happenedAt = (event: AuditLog['events'][number]): string => event.at;

export function AuditScreen() {
  const owner = useOwner();
  const zone = useZone();
  const runner = useActions();
  const load = useLoad<AuditLog>('/audit', { limit: '100' });
  const [older, setOlder] = useState<OlderEvents | null>(null);
  const showOlder = (before: string) =>
    runner.run('older', async () => {
      const page = await owner.get<AuditLog>('/audit', { limit: '100', before });
      // The rows on screen are kept too: as new events push them off the first page, none goes missing.
      setOlder({ events: joinPages(older?.events ?? load.data?.events ?? [], true, page.events, happenedAt), next: page.nextBefore });
    });
  // Each new first page takes its place in what was read, so a burst of events leaves no gap.
  const log = load.data;
  useEffect(() => {
    if (log) setOlder((now) => now && { ...now, events: joinPages(log.events, log.nextBefore !== null, now.events, happenedAt) });
  }, [log]);
  return (
    <Screen title={t('Audit log')} back={toMore} runner={runner} load={load} waiting={AUDIT_SHAPE} testId="audit">
      {(log) => {
        if (log.events.length === 0) return <EmptyCard title={t('No activity recorded')} icon="records" />;
        const next = older ? older.next : log.nextBefore;
        return (
          <>
            <Section testId="audit-list">
              {joinPages(log.events, log.nextBefore !== null, older?.events ?? [], happenedAt).map((event) => (
                <Row
                  key={event.id}
                  title={auditAction(event.action)}
                  detail={
                    <>
                      {join([actorName(event.actor), event.device, dateTime(event.at, zone)])}
                      {event.reason ? <span className="d-reason">{t('Reason: %@', knownReason(event.reason))}</span> : null}
                    </>
                  }
                />
              ))}
            </Section>
            {next ? <ActionButton title={t('Show older activity')} kind="plain" pending={runner.isPending('older')} onClick={() => void showOlder(next)} testId="audit-older" /> : null}
          </>
        );
      }}
    </Screen>
  );
}

// MARK: Export

const exportKinds = (): { kind: string; title: string; icon: IconName }[] => [
  { kind: 'orders', title: t('Orders'), icon: 'receipt' },
  { kind: 'stock-movements', title: t('Stock movements'), icon: 'package' },
  { kind: 'audit', title: t('Audit log'), icon: 'records' },
];

/** Hands a file to the browser, which saves it where its downloads go. */
function save(name: string, blob: Blob): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

export function ExportScreen() {
  const owner = useOwner();
  const runner = useActions();
  const [file, setFile] = useState<string | null>(null);
  /** What the field holds, half typed or not. `null`: untouched, so it follows today. */
  const [typed, setTyped] = useState<string | null>(null);
  const [settled, setSettled] = useState(true);
  // Which day it is now is the restaurant's to say: its day does not start at midnight.
  const review = useLoad<DailyReview>(owner.can('export.run') ? '/daily-review' : null);
  const today = review.data?.serviceDay ?? null;
  const chosen = typed ?? today;
  const refusal = today === null || chosen === null ? null : whyNotDay(chosen, today);
  // On the way to a date every key makes another one, so what is wrong with it is said after a pause.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each key starts the pause again.
  useEffect(() => {
    if (settled) return;
    const pause = setTimeout(() => setSettled(true), 1200);
    return () => clearTimeout(pause);
  }, [typed, settled]);
  if (!owner.can('export.run')) {
    return (
      <Screen title={t('Export')} back={toMore}>
        <EmptyCard title={t('No access')} icon="lock" testId="refused">
          {t('Your role doesn’t include exporting records.')}
        </EmptyCard>
      </Screen>
    );
  }
  const create = (kind: string) =>
    runner.run(kind, async () => {
      const { name, blob } = await owner.download(`/exports/${kind}`, { serviceDay: chosen });
      save(name, blob);
      setFile(name);
    });
  return (
    <Screen title={t('Export')} back={toMore} runner={runner} testId="export">
      <div className="o-card d-form d-export-day">
        <Field label={t('Service day')} error={settled ? refusal : null} hint={refusal ? t('Finish typing the date.') : today === null && review.error ? t('Today’s date couldn’t be read, so only today can be exported.') : chosen === null ? '\u00a0' : chosen === today ? t('Today so far · %@', serviceDay(chosen)) : serviceDay(chosen)}>
          {(id, describedBy) => (
            <input
              id={id}
              type="date"
              value={chosen ?? ''}
              max={today ?? undefined}
              disabled={today === null}
              aria-describedby={describedBy}
              aria-invalid={settled && refusal ? true : undefined}
              onChange={(e) => {
                // Kept as typed: a date changed half way would send the keys that follow somewhere else.
                setTyped(e.target.value);
                setSettled(false);
                setFile(null);
              }}
              onBlur={() => setSettled(true)}
              data-testid="export-day"
            />
          )}
        </Field>
      </div>
      <Section footer={t('Saves a CSV file with your downloads. The audit log records who exported it.')}>
        {exportKinds().map(({ kind, title, icon }) => (
          <Row
            key={kind}
            icon={icon}
            title={title}
            disabled={runner.pending.size > 0 || refusal !== null}
            onClick={() => void create(kind)}
            trailing={runner.isPending(kind) ? <span className="spinner" aria-hidden="true" /> : <span className="tone-info d-current"><Icon name="download" size={20} /></span>}
            testId={`export-${kind}`}
          />
        ))}
      </Section>
      <p role="status" className="d-file o-held">
        {file ? (
          <span className="o-good" key={file} data-testid="export-filename">
            <Icon name="done" /> {t('%@ is in your downloads', file)}
          </span>
        ) : null}
      </p>
    </Screen>
  );
}

// MARK: Recovery

type Balance = RecoveryStatus['balances'][number];

/** After a restore from backup, each open order and stock balance is reviewed before work resumes. */
export function RecoveryScreen() {
  const owner = useOwner();
  const zone = useZone();
  const runner = useActions();
  const load = useLoad<RecoveryStatus>('/recovery');
  const back = useOpenedFrom((path) => path === '/today' || path === '/overview', toMore);
  const [counting, setCounting] = useState<Balance | null>(null);
  const busy = runner.pending.size > 0;
  const decide = (caseId: string, subjectType: 'order' | 'stock', subjectId: string, decision: string, said: string) =>
    void runner.run(`decide-${subjectId}`, () => owner.command('recovery.decide', { caseId, subjectType, subjectId, decision, note: reviewed }), said);
  const resume = async (caseId: string) => {
    if (await runner.run('resume', () => owner.command('recovery.resume', { caseId, note: reviewed }), t('Service resumed. The kitchen and stock are open again.'))) await owner.resume();
  };
  return (
    <Screen title={t('Backup recovery')} back={back} runner={runner} load={load} testId="recovery">
      {(status) => {
        const open = status.case?.status === 'open' ? status.case : null;
        // The server takes these decisions only from someone who corrects stock or closes problems.
        const mayDecide = owner.canAny(['inventory.correct', 'exceptions.manage']);
        return (
          <>
            {open ? (
              <>
                <Section footer={t('Devices that were signed in before the restore sign in again before they can change anything.')}>
                  <Note icon="firstAid" tone="critical" title={t('This location was restored from a backup.')}>
                    {t('Anything done after the backup was taken may be missing. Confirm each order and stock balance below, then resume.')}
                  </Note>
                  <Fact label={t('Restored')} value={dateTime(open.openedAt, zone)} />
                </Section>
                <Section title={t('Orders to confirm')}>
                  {status.orders.length === 0 ? <Row icon="done" title={t('All confirmed')} /> : null}
                  {status.orders.map((order) => (
                    <div className="o-row d-wrap" key={order.id}>
                      <span className="o-words o-row-title">
                        #{order.displayReference} · {kitchenWords(order.kitchenState)}
                      </span>
                      {mayDecide ? <ActionButton title={t('Confirm this is the real state')} label={`${t('Confirm this is the real state')}, #${order.displayReference}`} kind="plain" small disabled={busy} pending={runner.isPending(`decide-${order.id}`)} onClick={() => decide(open.id, 'order', order.id, 'confirm_state', t('Order #%@ confirmed', order.displayReference))} /> : null}
                    </div>
                  ))}
                </Section>
                <Section title={t('Stock to confirm')}>
                  {status.balances.length === 0 ? <Row icon="done" title={t('All confirmed')} /> : null}
                  {status.balances.map((balance) => (
                    <div className="o-row d-wrap" key={balance.ingredientId}>
                      <span className="o-words">
                        <span className="o-row-title">{balance.name}</span>
                        <span className="o-row-detail">{t('Restored balance: %@ on hand', amount(balance.onHand, balance.baseUnit))}</span>
                      </span>
                      {mayDecide ? <span className="d-buttons">
                        <ActionButton title={t('Accept')} kind="plain" small disabled={busy} pending={runner.isPending(`decide-${balance.ingredientId}`)} label={t('Accept %@', balance.name)} onClick={() => decide(open.id, 'stock', balance.ingredientId, 'accept_balance', t('%@ confirmed at %@ on hand', balance.name, amount(balance.onHand, balance.baseUnit)))} />
                        <ActionButton title={t('Enter a count')} kind="plain" small disabled={busy} label={t('Enter a count for %@', balance.name)} onClick={() => setCounting(balance)} />
                      </span> : null}
                    </div>
                  ))}
                </Section>
                {owner.canAny(['business.manage', 'exceptions.manage']) ? (
                  <div className="d-block-action">
                    <ActionButton title={t('Resume service')} icon="play" disabled={status.orders.length > 0 || status.balances.length > 0} pending={runner.isPending('resume')} onClick={() => void resume(open.id)} />
                    <p className="o-foot">{t('Kitchen and stock actions stay paused until everything above is confirmed.')}</p>
                  </div>
                ) : null}
                {counting ? <CountSheet caseId={open.id} balance={counting} done={(counted) => runner.confirm(t('%@ set to %@ on hand', counting.name, amount(counted, counting.baseUnit)))} onClose={() => setCounting(null)} /> : null}
              </>
            ) : (
              <EmptyCard title={t('No recovery in progress')} icon="shield" testId="recovery-none">
                {t('If this location is ever restored from a backup, the orders and stock to review appear here.')}
              </EmptyCard>
            )}
            {status.decisions && status.decisions.length > 0 ? (
              <Section title={t('Decisions recorded')}>
                {status.decisions.map((decision) => (
                  <Row key={`${decision.at} ${decision.decision} ${decision.note}`} title={decisionWords(decision.subjectType, decision.decision)} detail={join([decision.actor ? actorName(decision.actor) : dash, dateTime(decision.at, zone), knownReason(decision.note)])} />
                ))}
              </Section>
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

function CountSheet({ caseId, balance, done, onClose }: { caseId: string; balance: Balance; done: (counted: string) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [text, setText] = useState('');
  const counted = parseAmount(text);
  const submit = async () => {
    const ok = await runner.run('count', () => owner.command('recovery.decide', { caseId, subjectType: 'stock', subjectId: balance.ingredientId, decision: 'set_counted', countedQuantity: counted, note: reviewed }));
    if (ok && counted !== null) done(counted);
    return ok;
  };
  return (
    <FormSheet title={t('Record count')} confirm={t('Record count')} disabled={counted === null} runner={runner} submit={submit} onClose={onClose}>
      <p>{t('What is actually on the shelf for %@.', balance.name)}</p>
      <Field label={t('Amount in %@', unitLabel(balance.baseUnit))} error={text.trim() !== '' && counted === null ? t('“%@” isn’t an amount. Enter a number, such as 4.5, for %@.', text, balance.name) : null}>
        {(id, describedBy) => <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} value={text} onChange={(e) => setText(e.target.value)} data-testid="recovery-count" />}
      </Field>
      <Counted name={balance.name} amount={counted === null ? null : amount(counted, balance.baseUnit)} sets />
    </FormSheet>
  );
}
