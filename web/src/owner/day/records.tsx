// The records kept of everything: problems, the audit log, exports, and recovery after a restore.
import { type ReactNode, useState } from 'react';
import { ActionButton, Icon, type IconName } from '../../ui/parts.tsx';
import { Field, FormSheet, LinkButton, type Loaded, ReasonField, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import { useOpenedFrom, useQuery } from '../router.tsx';
import { toSetup } from '../setup.ts';
import { Choices, EmptyCard, Fact, Note, useZone } from './parts.tsx';
import type { AuditLog, ExceptionItem, RecoveryStatus } from './shapes.ts';
import { amount, auditAction, dash, dateTime, decisionWords, humanize, join, joinPages, kitchenWords, parseAmount, reasonValid, resolutionName, unitLabel } from './words.ts';

// MARK: Exceptions

export function ProblemsScreen() {
  const zone = useZone();
  const owner = useOwner();
  const runner = useActions();
  const [query, setQuery] = useQuery();
  const status = query.get('show') === 'resolved' ? 'resolved' : 'open';
  const load = useLoad<{ exceptions: ExceptionItem[] }>('/exceptions', { status }, { keep: true });
  const back = useOpenedFrom((path) => path === '/today' || path === '/overview', toSetup);
  const [resolving, setResolving] = useState<ExceptionItem | null>(null);
  return (
    <Screen title="Exceptions" back={back} runner={runner} testId="problems">
      {/* biome-ignore lint/a11y/useSemanticElements: two buttons that filter the list below */}
      <div className="chips" role="group" aria-label="Show" data-testid="exceptions-filter">
        <button type="button" className="chip" aria-pressed={status === 'open'} onClick={() => setQuery({ show: '' })}>
          Open
        </button>
        <button type="button" className="chip" aria-pressed={status === 'resolved'} onClick={() => setQuery({ show: 'resolved' })} data-testid="exceptions-resolved">
          Resolved
        </button>
      </div>
      <Loading load={load}>
        {({ exceptions }) =>
          exceptions.length === 0 ? (
            <EmptyCard title={status === 'open' ? 'No open exceptions' : 'Nothing has been resolved yet'} icon="done" testId="exceptions-empty" />
          ) : (
            <>
              {exceptions.map((item) => (
                <Section key={item.id} title={humanize(item.type.toLowerCase())} testId="exception">
                  <div className="o-row d-stack">
                    <p>{item.summary}</p>
                    <p className="o-row-detail">Raised {dateTime(item.createdAt, zone)}</p>
                    {(item.orderId && item.orderReference && owner.can('orders.view')) || (item.status === 'open' && owner.can('exceptions.manage')) ? (
                      <div className="d-buttons">
                        {item.status === 'open' && owner.can('exceptions.manage') ? <ActionButton title="Resolve…" icon="check" small onClick={() => setResolving(item)} testId="resolve-exception" /> : null}
                        {item.orderId && item.orderReference && owner.can('orders.view') ? (
                          <LinkButton to={`/orders/${item.orderId}`} title={`Open order #${item.orderReference}`} small />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {item.status === 'open' ? null : (
                    <>
                      <Fact label="Resolution" value={resolutionName(item.resolution ?? item.status)} />
                      {item.resolutionNote ? <Fact label="Note" value={item.resolutionNote} /> : null}
                      {item.resolvedBy && item.resolvedAt ? <Fact label="Resolved by" value={`${item.resolvedBy} · ${dateTime(item.resolvedAt, zone)}`} /> : null}
                    </>
                  )}
                </Section>
              ))}
            </>
          )
        }
      </Loading>
      {resolving ? <ResolveSheet item={resolving} done={() => runner.confirm('Exception resolved')} onClose={() => setResolving(null)} /> : null}
    </Screen>
  );
}

/** For a screen whose own controls stay up while its content loads, or cannot. */
function Loading<T>({ load, children }: { load: Loaded<T>; children: (data: T) => ReactNode }) {
  if (load.data !== null) return children(load.data);
  if (load.error) {
    return (
      <EmptyCard title={load.refused ? 'No access' : 'Couldn’t load'} icon={load.refused ? 'lock' : 'alert'} testId={load.refused ? 'refused' : 'load-error'}>
        <p>{load.error}</p>
        {load.refused ? null : <ActionButton title="Try again" kind="plain" onClick={() => void load.reload()} />}
      </EmptyCard>
    );
  }
  return (
    <p className="quiet o-loading" role="status">
      <span className="spinner" aria-hidden="true" /> Loading…
    </p>
  );
}

const OUTCOMES = [
  ['fixed', 'Fixed the cause'],
  ['accepted', 'Accepted as is'],
  ['dismissed', 'Not a problem'],
] as const;

function ResolveSheet({ item, done, onClose }: { item: ExceptionItem; done: () => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [resolution, setResolution] = useState('fixed');
  const [note, setNote] = useState('');
  const submit = async () => {
    const ok = await runner.run('resolve', () => owner.command('exceptions.resolve', { exceptionId: item.id, resolution, note: note.trim() }));
    if (ok) done();
    return ok;
  };
  return (
    <FormSheet title="Resolve" confirm="Resolve" disabled={!reasonValid(note)} runner={runner} submit={submit} onClose={onClose} testId="resolve-sheet">
      <p>{item.summary}</p>
      <Choices legend="Outcome" options={OUTCOMES} value={resolution} onChange={setResolution} />
      <ReasonField label="What was done" hint="Write at least three characters. The outcome and note stay in the resolution history." value={note} onChange={setNote} />
    </FormSheet>
  );
}

// MARK: Audit log

interface OlderEvents {
  events: AuditLog['events'];
  next: string | null;
}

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
      setOlder({ events: joinPages(older?.events ?? load.data?.events ?? [], page.events), next: page.nextBefore });
    });
  return (
    <Screen title="Audit log" back={toSetup} runner={runner} load={load} testId="audit">
      {(log) => {
        if (log.events.length === 0) return <EmptyCard title="No activity recorded" icon="records" />;
        const next = older ? older.next : log.nextBefore;
        return (
          <>
            <Section testId="audit-list">
              {joinPages(log.events, older?.events ?? []).map((event) => (
                <Row
                  key={event.id}
                  title={auditAction(event.action)}
                  detail={
                    <>
                      {join([event.actor, event.device, dateTime(event.at, zone)])}
                      {event.reason ? <span className="d-reason">Reason: {event.reason}</span> : null}
                    </>
                  }
                />
              ))}
            </Section>
            {next ? <ActionButton title="Show older activity" kind="plain" pending={runner.isPending('older')} onClick={() => void showOlder(next)} testId="audit-older" /> : null}
          </>
        );
      }}
    </Screen>
  );
}

// MARK: Export

const EXPORTS: { kind: string; title: string; icon: IconName }[] = [
  { kind: 'orders', title: 'Orders', icon: 'receipt' },
  { kind: 'stock-movements', title: 'Stock movements', icon: 'package' },
  { kind: 'audit', title: 'Audit log', icon: 'records' },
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
  if (!owner.can('export.run')) {
    return (
      <Screen title="Export" back={toSetup}>
        <EmptyCard title="No access" icon="lock" testId="refused">
          Your role doesn’t include exporting records.
        </EmptyCard>
      </Screen>
    );
  }
  const create = (kind: string) =>
    runner.run(kind, async () => {
      const { name, blob } = await owner.download(`/exports/${kind}`);
      save(name, blob);
      setFile(name);
    });
  return (
    <Screen title="Export" back={toSetup} runner={runner} testId="export">
      <Section footer="Creates a CSV file for this location and saves it with your downloads. It covers the current service day. Who exported what, and when, is kept in the audit log.">
        {EXPORTS.map(({ kind, title, icon }) => (
          <Row
            key={kind}
            icon={icon}
            title={title}
            disabled={runner.pending.size > 0}
            onClick={() => void create(kind)}
            trailing={runner.isPending(kind) ? <span className="spinner" aria-hidden="true" /> : <span className="tone-info d-current"><Icon name="download" size={20} /></span>}
            testId={`export-${kind}`}
          />
        ))}
      </Section>
      <p role="status" className="d-file">
        {file ? (
          <span className="o-good" key={file} data-testid="export-filename">
            <Icon name="done" /> {file} is in your downloads
          </span>
        ) : null}
      </p>
    </Screen>
  );
}

// MARK: Recovery

type Balance = RecoveryStatus['balances'][number];
const reviewed = 'Reviewed after restore';

/** After a restore from backup, each open order and stock balance is reviewed before work resumes. */
export function RecoveryScreen() {
  const owner = useOwner();
  const zone = useZone();
  const runner = useActions();
  const load = useLoad<RecoveryStatus>('/recovery');
  const back = useOpenedFrom((path) => path === '/today' || path === '/overview', toSetup);
  const [counting, setCounting] = useState<Balance | null>(null);
  const busy = runner.pending.size > 0;
  const decide = (caseId: string, subjectType: 'order' | 'stock', subjectId: string, decision: string, said: string) =>
    void runner.run(`decide-${subjectId}`, () => owner.command('recovery.decide', { caseId, subjectType, subjectId, decision, note: reviewed }), said);
  const resume = async (caseId: string) => {
    if (await runner.run('resume', () => owner.command('recovery.resume', { caseId, note: reviewed }), 'Service resumed. The kitchen and stock are open again.')) await owner.resume();
  };
  return (
    <Screen title="Recovery" back={back} runner={runner} load={load} testId="recovery">
      {(status) => {
        const open = status.case?.status === 'open' ? status.case : null;
        return (
          <>
            {open ? (
              <>
                <Section footer="Devices that were signed in before the restore sign in again before they can change anything.">
                  <Note icon="firstAid" tone="critical" title="This location was restored from a backup.">
                    Anything done after the backup was taken may be missing. Confirm each order and stock balance below, then resume.
                  </Note>
                  <Fact label="Restored" value={dateTime(open.openedAt, zone)} />
                </Section>
                <Section title="Orders to confirm">
                  {status.orders.length === 0 ? <Row icon="done" title="All confirmed" /> : null}
                  {status.orders.map((order) => (
                    <div className="o-row d-wrap" key={order.id}>
                      <span className="o-words o-row-title">
                        #{order.displayReference} · {kitchenWords(order.kitchenState)}
                      </span>
                      <ActionButton title="Confirm this is the real state" kind="plain" small disabled={busy} pending={runner.isPending(`decide-${order.id}`)} onClick={() => decide(open.id, 'order', order.id, 'confirm_state', `Order #${order.displayReference} confirmed`)} />
                    </div>
                  ))}
                </Section>
                <Section title="Stock to confirm">
                  {status.balances.length === 0 ? <Row icon="done" title="All confirmed" /> : null}
                  {status.balances.map((balance) => (
                    <div className="o-row d-wrap" key={balance.ingredientId}>
                      <span className="o-words">
                        <span className="o-row-title">{balance.name}</span>
                        <span className="o-row-detail">Restored balance: {amount(balance.onHand, balance.baseUnit)} on hand</span>
                      </span>
                      <span className="d-buttons">
                        <ActionButton title="Accept" kind="plain" small disabled={busy} pending={runner.isPending(`decide-${balance.ingredientId}`)} label={`Accept ${balance.name}`} onClick={() => decide(open.id, 'stock', balance.ingredientId, 'accept_balance', `${balance.name} confirmed at ${amount(balance.onHand, balance.baseUnit)} on hand`)} />
                        <ActionButton title="Enter a count" kind="plain" small disabled={busy} label={`Enter a count for ${balance.name}`} onClick={() => setCounting(balance)} />
                      </span>
                    </div>
                  ))}
                </Section>
                {owner.canAny(['business.manage', 'exceptions.manage']) ? (
                  <div className="d-block-action">
                    <ActionButton title="Resume service" icon="play" disabled={status.orders.length > 0 || status.balances.length > 0} pending={runner.isPending('resume')} onClick={() => void resume(open.id)} />
                    <p className="o-foot">Kitchen and stock actions stay paused until everything above is confirmed.</p>
                  </div>
                ) : null}
                {counting ? <CountSheet caseId={open.id} balance={counting} done={(counted) => runner.confirm(`${counting.name} set to ${amount(counted, counting.baseUnit)} on hand`)} onClose={() => setCounting(null)} /> : null}
              </>
            ) : (
              <EmptyCard title="No recovery in progress" icon="shield" testId="recovery-none">
                If this location is ever restored from a backup, the orders and stock to review appear here.
              </EmptyCard>
            )}
            {status.decisions && status.decisions.length > 0 ? (
              <Section title="Decisions recorded">
                {status.decisions.map((decision) => (
                  <Row key={`${decision.at} ${decision.decision} ${decision.note}`} title={decisionWords(decision.subjectType, decision.decision)} detail={join([decision.actor ?? dash, dateTime(decision.at, zone), decision.note])} />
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
    <FormSheet title="Counted amount" confirm="Save" disabled={counted === null} runner={runner} submit={submit} onClose={onClose}>
      <p>What is actually on the shelf for {balance.name}.</p>
      <Field label={`Amount in ${unitLabel(balance.baseUnit)}`} error={text.trim() !== '' && counted === null ? `“${text}” isn’t an amount. Enter a number, such as 4.5, for ${balance.name}.` : null}>
        {(id, describedBy) => <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </FormSheet>
  );
}
