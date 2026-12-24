// Runs one admin SQL script against the project-owned local cluster and prints the first column of
// each row. Used synchronously by pg.mjs so no psql binary is needed (embedded builds ship none).
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'backend', 'package.json'));
const pg = require('pg');
const [db, sql] = process.argv.slice(2);
const client = new pg.Client({ host: '127.0.0.1', port: Number(process.env.RELAY_PG_PORT), user: 'relay_admin', password: process.env.PGPASSWORD, database: db });
try {
  await client.connect();
  const res = await client.query(sql);
  const last = Array.isArray(res) ? res[res.length - 1] : res;
  const out = (last.rows ?? []).map((r) => String(Object.values(r)[0] ?? '')).join('\n');
  if (out) console.log(out);
  await client.end();
} catch (e) {
  console.error(String(e.message ?? e));
  process.exit(1);
}
