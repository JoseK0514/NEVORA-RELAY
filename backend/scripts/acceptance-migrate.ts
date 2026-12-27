// A separate one-off operation. Never invoked by the build, start, or release preflight.
import { database } from '../src/acceptance/config.ts';
import { migrate, migrateControl } from '../src/db/migrate.ts';

const app = database(process.env, 'relay_owner');
const control = database(process.env, 'relay_registry');
if (new URL(app).hostname === new URL(control).hostname) throw new Error('The registry must use a separate instance.');
await migrateControl(control);
const result = await migrate(app);
console.log({ applied: result.applied, alreadyApplied: result.alreadyApplied });
