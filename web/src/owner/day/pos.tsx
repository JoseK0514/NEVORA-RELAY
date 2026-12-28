// The POS connection, saying exactly how far it has been proven: connected, mapped, verified or
// degraded. Connecting, choosing a location and bringing in the menu are separate steps on the
// server, so a failure in one never hides that the one before it succeeded.
import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ApiError } from '../../api.ts';
import { posSaid } from '../../names.ts';
import { TESTING_TOOLS } from '../../tools.ts';
import { ActionButton, Icon } from '../../ui/parts.tsx';
import { Field, FormSheet, ReasonSheet, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { OwnerModel } from '../model.ts';
import { Retry } from '../../ui/wait.tsx';
import { toRestaurant, toSetup, useBackToSetup } from '../setup.ts';
import { type Part, SkeletonRows } from '../skeleton.tsx';
import { mayLeadSetup } from './attention.ts';
import { EmptyCard, Fact, IntegrationBadge, useZone } from './parts.tsx';
import type { Connection, IntegrationStatus, ProviderLocations } from './shapes.ts';
import { connectionExplanation, dateTime, dayAwareTime, jobName, jobRunning, jobStateName, join, posEvent, posOutcome, providerName, supportLevel } from './words.ts';

const retryMenu = () => t('The POS location is saved. Use “Update the menu from the POS” to try the menu again.');
const menuTitle = () => t('Location chosen. Menu not imported.');

/** Everything the server refused, except the end of the session, which is handled for every screen. */
const refusedBy = (error: unknown): ApiError => {
  if (error instanceof ApiError && !error.sessionEnded && !error.locked) return error;
  throw error;
};

const POS_SHAPE: Part[] = [{ as: 'facts', rows: 5 }, { rows: 1, detail: 2 }];

export function PosScreen() {
  const owner = useOwner();
  const zone = useZone();
  const runner = useActions();
  const load = useLoad<IntegrationStatus>('/integration', undefined, ({ failedWork }) => failedWork.some((job) => jobRunning(job.state)));
  const [sheet, setSheet] = useState<'connect' | 'disconnect' | null>(null);
  const manages = owner.can('pos.manage');
  const back = useBackToSetup(owner.canAny(mayLeadSetup) ? toRestaurant : toSetup);
  const close = () => setSheet(null);
  // Also after a refusal: someone else may have tried it again first.
  const retry = async (jobId: string) => {
    await runner.run(`retry-${jobId}`, () => owner.command('pos.retryJob', { jobId }));
    await load.reload();
  };

  /** The location, then its menu. */
  const choose = async (connection: Connection, externalLocationId: string) => {
    const key = `map-${externalLocationId}`;
    if (!(await runner.run(key, () => owner.command('pos.mapLocation', { connectionId: connection.id, externalLocationId })))) return;
    let failed: ApiError | null = null;
    const done = await runner.run(key, () =>
      owner.command('pos.importMenu', { connectionId: connection.id }).catch((error: unknown) => {
        failed = refusedBy(error);
      }),
    );
    if (failed) runner.fail(`${(failed as ApiError).message} ${retryMenu()}`, menuTitle());
    else if (done) runner.confirm(t('POS location chosen and menu imported'));
  };

  const updateMenu = async (connection: Connection) => {
    let added: unknown;
    const ok = await runner.run('import-menu', async () => {
      added = (await owner.command('pos.importMenu', { connectionId: connection.id })).result?.added;
    });
    if (ok) runner.confirm(added === 0 ? t('Menu updated. No new items.') : added === 1 ? t('Menu updated. 1 new item.') : typeof added === 'number' ? t('Menu updated. %lld new items.', added) : t('Menu updated'));
  };

  const connected = (outcome: Outcome) => {
    if (outcome === 'ready') runner.confirm(t('POS connected and menu imported'));
    else if (outcome === 'menuNotImported') runner.fail(retryMenu(), menuTitle());
    else runner.confirm(t('POS connected. Choose its location.'));
  };

  return (
    <Screen title={t('POS connection')} back={back} runner={runner} load={load} waiting={POS_SHAPE} testId="pos">
      {(status) => {
        const connection = status.connection;
        // What the server notes about the POS that Relay brings along is for whoever builds Relay.
        const practice = status.capabilities?.supportLevel === 'simulated';
        return (
          <>
            {connection ? (
              <>
                <Section testId="integration-status">
                  <div className="o-row d-stack">
                    <div className="d-head">
                      <strong>{providerName(connection.displayName)}</strong>
                      <IntegrationBadge status={connection.status} />
                    </div>
                    <p className="quiet">{connectionExplanation(connection.status)}</p>
                    {connection.lastError ? (
                      <p className="tone-warning">
                        <Icon name="alert" size={18} /> {posSaid(connection.lastError)}
                      </p>
                    ) : null}
                  </div>
                  {connection.externalLocationName ? <Fact label={t('POS location')} value={connection.externalLocationName} /> : null}
                  {connection.lastEventAt ? <Fact label={t('Last event received')} value={dateTime(connection.lastEventAt, zone)} /> : null}
                  {connection.lastAppliedAt ? <Fact label={t('Last ticket received')} value={dateTime(connection.lastAppliedAt, zone)} /> : null}
                  {connection.lastReconciledAt ? <Fact label={t('Last full check')} value={dateTime(connection.lastReconciledAt, zone)} /> : null}
                </Section>
                {manages && connection.externalLocationId === null ? <LocationChoice busy={runner.pending.size > 0} pendingKey={(id) => runner.isPending(`map-${id}`)} choose={(id) => void choose(connection, id)} /> : null}
                <div className="d-tools">
                  {owner.canAny(['pos.manage', 'config.manage']) && connection.externalLocationId !== null ? (
                    <Tool
                      title={t('Update the menu from the POS')}
                      icon="download"
                      note={t('Adds new items. Your recipes and stations stay.')}
                      pending={runner.isPending('import-menu')}
                      act={() => void updateMenu(connection)}
                      testId="import-menu"
                    />
                  ) : null}
                  {owner.canAny(['pos.manage', 'exceptions.manage']) ? (
                    <Tool
                      title={t('Check for missed tickets')}
                      icon="again"
                      note={t('Looks for orders that didn’t arrive.')}
                      pending={runner.isPending('reconcile')}
                      act={() => void runner.run('reconcile', () => owner.command('pos.reconcile', { connectionId: connection.id }), t('Check requested'))}
                      testId="reconcile"
                    />
                  ) : null}
                </div>
                {status.failedWork.length > 0 ? (
                  <Section title={t('Failed work')}>
                    {status.failedWork.map((job) => (
                      <div className="o-row d-wrap" key={job.id}>
                        <span className="o-words">
                          <span className="o-row-title">{jobName(job.type)}</span>
                          {job.lastError ? <span className="o-row-detail">{posSaid(job.lastError)}</span> : null}
                          <span className="o-row-detail">
                            {t('Tried %lld of %lld times', job.attempts, job.maxAttempts)}
                          </span>
                        </span>
                        {job.state !== 'needs_review' ? (
                          <span className="d-state" role="status" data-testid="job-state">
                            <Icon name="again" size={18} /> {jobStateName(job.state)}
                          </span>
                        ) : owner.can('exceptions.manage') ? (
                          <ActionButton title={t('Try again')} kind="plain" small pending={runner.isPending(`retry-${job.id}`)} onClick={() => void retry(job.id)} testId="retry-job" />
                        ) : (
                          <span className="o-row-detail">{t('Ask a manager to try it again.')}</span>
                        )}
                      </div>
                    ))}
                  </Section>
                ) : null}
                {status.intake ? (
                  <Section title={t('Events from the POS')}>
                    <Fact label={t('Applied')} value={status.intake.applied} testId="intake-applied" />
                    <Fact label={t('Repeated deliveries ignored')} value={status.intake.duplicate} />
                    <Fact label={t('Out-of-date deliveries ignored')} value={status.intake.stale} />
                    <Fact label={t('Waiting')} value={status.intake.pending} />
                    <Fact label={t('Failed')} value={status.intake.failed} tone={status.intake.failed > 0 ? 'critical' : 'neutral'} />
                  </Section>
                ) : null}
                {status.recentEvents.length > 0 ? (
                  <Section title={t('Recent events')}>
                    {status.recentEvents.map((event) => (
                      <Row key={event.id} title={join([posEvent(event.eventType), event.externalOrderId])} detail={`${posOutcome(event.outcome ?? event.state)} · ${dayAwareTime(event.receivedAt, zone)}`} />
                    ))}
                  </Section>
                ) : null}
              </>
            ) : (
              <EmptyCard title={t('No POS connected')} icon="unplugged">
                <p>{t('Tickets reach the kitchen through a POS connection.')}</p>
                {manages ? <ActionButton title={t('Connect')} onClick={() => setSheet('connect')} testId="connect-pos" /> : null}
              </EmptyCard>
            )}
            {status.capabilities ? (
              <Section title={t('What this connection can do')}>
                <Fact label={t('Provider')} value={providerName(status.capabilities.displayName)} />
                {practice ? null : <Fact label={t('Support level')} value={supportLevel(status.capabilities.supportLevel)} />}
                <Fact label={t('Sends readiness back to the POS')} value={status.capabilities.fulfillmentWriteBack ? t('Yes') : t('No')} />
                {!practice && status.capabilities.limitations.length > 0 ? (
                  <ul className="d-limits">
                    {status.capabilities.limitations.map((limitation) => (
                      <li key={limitation}>
                        <Icon name="info" size={18} />
                        <span>{limitation}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Section>
            ) : null}
            {connection && manages ? (
              <Section>
                <Row icon="unplugged" tone="critical" title={<span className="tone-critical">{t('Disconnect')}</span>} onClick={() => setSheet('disconnect')} testId="disconnect-pos" />
              </Section>
            ) : null}
            {sheet === 'connect' ? <ConnectSheet done={connected} onClose={close} /> : null}
            {sheet === 'disconnect' && connection ? (
              <ReasonSheet
                title={t('Disconnect the POS?')}
                message={t('New tickets stop arriving in this kitchen until a POS is connected again.')}
                confirm={t('Disconnect')}
                danger
                suggestions={[t('Changing POS'), t('Connected the wrong account'), t('Closing this location')]}
                submit={(reason) => owner.command('pos.disconnect', { connectionId: connection.id, reason })}
                done={() => runner.confirm(t('POS disconnected. New tickets no longer arrive.'))}
                onClose={close}
                testId="disconnect-sheet"
              />
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

function Tool({ title, icon, note, pending, act, testId }: { title: string; icon: 'download' | 'again'; note: string; pending: boolean; act: () => void; testId: string }) {
  return (
    <div className="o-card d-tool">
      <p className="quiet">{note}</p>
      <ActionButton title={title} icon={icon} kind="plain" pending={pending} onClick={act} testId={testId} />
    </div>
  );
}

/** Shown until a POS location is chosen: tickets only arrive for the location picked here. */
function LocationChoice({ busy, pendingKey, choose }: { busy: boolean; pendingKey: (id: string) => boolean; choose: (externalLocationId: string) => void }) {
  const load = useLoad<ProviderLocations>('/integration/provider-locations');
  return (
    <Section title={t('Choose the POS location')} footer={t('Its tickets arrive in this kitchen, and its menu is imported.')} testId="pos-locations">
      {load.data ? (
        <>
          {load.data.locations.length === 0 ? <p className="quiet d-inset">{t('The POS account has no locations yet.')}</p> : null}
          {load.data.locations.map((location) => (
            <Row
              key={location.externalLocationId}
              icon="place"
              title={location.name}
              disabled={busy}
              onClick={() => choose(location.externalLocationId)}
              trailing={pendingKey(location.externalLocationId) ? <span className="spinner" aria-hidden="true" /> : <Icon name="chevron" size={16} />}
              testId={`pos-location-${location.name}`}
            />
          ))}
        </>
      ) : load.error ? (
        <div className="d-inset" data-testid="pos-locations-error">
          <p className="tone-warning">
            <Icon name="alert" size={18} /> {t('The POS didn’t send its locations.')} {posSaid(load.error)}
          </p>
          <Retry again={load.reload} small />
        </div>
      ) : (
        <SkeletonRows rows={2} icon />
      )}
    </Section>
  );
}

/** How far connecting got. Only `ready` means nothing is left to do. */
type Outcome = 'ready' | 'needsLocation' | 'menuNotImported';

async function connect(owner: OwnerModel, credentials: Record<string, string>): Promise<Outcome> {
  const receipt = await owner.command('pos.connect', { provider: 'simulated', ...credentials });
  // From here the connection exists: sending "Connect" again would only be refused, and what is
  // left to do has its own buttons on the POS connection screen.
  const connectionId = receipt.result?.connectionId;
  const locations = receipt.result?.locations as { externalLocationId?: string }[] | undefined;
  const only = locations?.length === 1 ? locations[0]?.externalLocationId : undefined;
  if (typeof connectionId !== 'string' || !only) return 'needsLocation';
  try {
    await owner.command('pos.mapLocation', { connectionId, externalLocationId: only });
  } catch (error) {
    refusedBy(error);
    return 'needsLocation';
  }
  try {
    await owner.command('pos.importMenu', { connectionId });
    return 'ready';
  } catch (error) {
    refusedBy(error);
    return 'menuNotImported';
  }
}

function ConnectSheet({ done, onClose }: { done: (outcome: Outcome) => void; onClose: () => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [existing, setExisting] = useState(false);
  const [merchantId, setMerchantId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const submit = async () => {
    let outcome: Outcome | null = null;
    const ok = await runner.run('connect', async () => {
      outcome = await connect(owner, existing ? { merchantId: merchantId.trim(), apiKey, signingSecret } : {});
    });
    if (outcome) done(outcome);
    return ok;
  };
  return (
    <FormSheet title={t('Connect POS')} confirm={t('Connect')} disabled={existing && !(merchantId.trim() && apiKey && signingSecret)} runner={runner} submit={submit} onClose={onClose} testId="connect-sheet">
      <div>
        {/* Only the practice POS can be connected so far, and it has no account of its own. */}
        {TESTING_TOOLS && owner.state.meta?.developmentControls === true ? (
          <label className="choice">
            <input type="checkbox" checked={existing} onChange={(e) => setExisting(e.target.checked)} data-testid="connect-existing" />
            <span>{t('Use an existing account')}</span>
          </label>
        ) : null}
        <p className="o-note">{existing ? t('Relay stores these encrypted and never shows them again.') : t('Connects Relay’s practice POS, with a ready menu. Your own POS comes later.')}</p>
      </div>
      {existing ? (
        <>
          <Field label={t('Merchant ID')}>{(id) => <input id={id} autoComplete="off" autoCapitalize="none" spellCheck={false} value={merchantId} onChange={(e) => setMerchantId(e.target.value)} />}</Field>
          <Field label={t('API key')}>{(id) => <input id={id} type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />}</Field>
          <Field label={t('Signing secret')}>{(id) => <input id={id} type="password" autoComplete="off" value={signingSecret} onChange={(e) => setSigningSecret(e.target.value)} />}</Field>
        </>
      ) : null}
    </FormSheet>
  );
}
