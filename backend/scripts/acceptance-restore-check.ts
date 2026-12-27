// Run only with the original fully recovered authority and its offline restore, both fenced.
import { database } from '../src/acceptance/config.ts';
import { makePool } from '../src/db/pool.ts';
import { verifyDeletions } from '../src/db/restore-check.ts';

const original = database(process.env, 'relay_owner');
const restored = database({ ...process.env, RELAY_ACCEPTANCE_OWNER_URL: process.env.RELAY_ACCEPTANCE_RESTORED_OWNER_URL }, 'relay_owner');
if (new URL(original).hostname === new URL(restored).hostname) throw new Error('Use a separate restore instance.');
const current = makePool(original, 1);
const candidate = makePool(restored, 1);
try {
  const verified = await verifyDeletions(current, candidate);
  console.log({ verified, scope: 'Account deletions only. Check ownership, closure, writer fencing and stock separately.' });
} finally {
  await Promise.all([current.end(), candidate.end()]);
}
