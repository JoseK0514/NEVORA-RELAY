// Apply schema migrations to the configured development database (never an operating one).
import { loadConfig } from '../src/config.ts';
import { migrate, migrateControl } from '../src/db/migrate.ts';

const config = loadConfig();
const applied = await migrate(config.database.owner);
await migrateControl(config.database.control);
console.log(applied.applied.length ? `Applied: ${applied.applied.join(', ')}` : 'Schema is up to date.');
