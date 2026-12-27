import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../config.ts';

type Entry = { name: string; checksum: string };

export function migrationFiles() {
  const dir = join(REPO_ROOT, 'backend', 'migrations');
  const names = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  if (!names.length) throw new Error('No reviewed migrations found.');
  return names.map((name) => {
    const sql = readFileSync(join(dir, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
}

// A migrator may append to an exact prefix. A serving or restored database must have every file.
export function verifyHistory(rows: Entry[], files: Entry[], mode: 'upgrade' | 'current') {
  if (rows.length > files.length || (mode === 'current' && rows.length !== files.length)) throw new Error('Database does not match the reviewed migration set.');
  for (const [i, row] of rows.entries()) {
    if (row.name !== files[i].name) throw new Error('Unknown migration or gap in the database history.');
    if (row.checksum !== files[i].checksum) throw new Error(`Migration ${files[i].name} changed after it was applied. Add a new migration instead of editing history.`);
  }
}
