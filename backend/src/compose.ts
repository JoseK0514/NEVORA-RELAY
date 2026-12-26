// Composition root: builds the dependencies every process shares. The simulated provider is
// wired only in development and verification environments (config refuses any other).
import { SampleOrdersAdapter } from './adapters/sample.ts';
import { SimulatedPosAdapter } from './adapters/simulated.ts';
import type { AppDeps } from './app/executor.ts';
import { registerHandlers } from './app/executor.ts';
import { registerAllHandlers } from './app/handlers/index.ts';
import type { IntegrationDeps } from './app/integration.ts';
import { TestMailbox } from './app/mail.ts';
import { openRegistry, type Registry, recoveryHandlers } from './app/recovery.ts';
import { makeSimulatorClient, type SimulatorClient } from './app/simulator-client.ts';
import type { Config } from './config.ts';
import { makePool, type Pool } from './db/pool.ts';

export interface Runtime {
  config: Config;
  pool: Pool;
  registry: Registry;
  simulatorClient: SimulatorClient;
  deps: AppDeps;
  integration: IntegrationDeps;
  /** Mail stays here: config refuses every environment but development and test. */
  mailbox: TestMailbox;
  close(): Promise<void>;
}

let registered = false;
export function registerEverything(): void {
  registerAllHandlers();
  if (!registered) {
    registerHandlers(recoveryHandlers);
    registered = true;
  }
}

export function buildRuntime(config: Config, opts: { poolSize?: number; faultHook?: ((point: string) => void) | null } = {}): Runtime {
  registerEverything();
  const pool = makePool(config.database.app, opts.poolSize ?? 16);
  const registry = openRegistry(config.database.control);
  const simulatorClient = makeSimulatorClient(config.simBaseUrl, config.simControlToken);
  const adapters = { simulated: new SimulatedPosAdapter(config.simBaseUrl), sample: new SampleOrdersAdapter() };
  // Every committed sequence is acknowledged outside the operational database, so a later
  // restore can tell how much acknowledged history the restored copy is missing.
  const onCommitted = (locationId: string, businessId: string, epoch: number, sequence: number) => registry.acknowledge(locationId, businessId, epoch, sequence);
  const deps: AppDeps = { pool, config, services: { adapters, simulator: simulatorClient.services }, faultHook: opts.faultHook ?? null, onCommitted };
  const integration: IntegrationDeps = { pool, config, adapters, faultHook: opts.faultHook ?? null, onCommitted };
  return {
    config,
    pool,
    registry,
    simulatorClient,
    deps,
    integration,
    mailbox: new TestMailbox(),
    async close() {
      await pool.end();
      await registry.close();
    },
  };
}
