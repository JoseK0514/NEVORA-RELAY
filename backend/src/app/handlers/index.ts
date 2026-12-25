// Single registration point for every command the location command endpoint accepts.
import { demoHandlers } from '../demo.ts';
import { registerHandlers } from '../executor.ts';
import { accessHandlers } from './access.ts';
import { configHandlers } from './config.ts';
import { integrationHandlers } from './integration.ts';
import { inventoryHandlers } from './inventory.ts';
import { kitchenHandlers } from './kitchen.ts';

let registered = false;

export function registerAllHandlers(): void {
  if (registered) return;
  registered = true;
  registerHandlers([...kitchenHandlers, ...inventoryHandlers, ...configHandlers, ...accessHandlers, ...integrationHandlers, ...demoHandlers]);
}
