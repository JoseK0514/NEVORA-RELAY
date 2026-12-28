// Operator-only preparation. No request handler imports this module.
// Create a third sample in the parked state atomically, before a worker can claim it.
import { resolveSession, signIn, signOut, signUp } from '../app/auth.ts';
import { openDemo, putSampleOrder } from '../app/demo.ts';
import { openException } from '../app/exceptions.ts';
import type { AppDeps } from '../app/executor.ts';
import { runLocationTx } from '../app/location-tx.ts';
import { RelayError } from '../errors.ts';

export async function prepareReviewer(runtime: AppDeps, email: string, password: string, recovery: boolean) {
  if (runtime.config.env !== 'acceptance' || !/^[a-z0-9._-]{1,64}@relay\.example\.test$/.test(email) || password.length < 20)
    throw new Error('Supply a dedicated fictional review account.');
  const deps = { ...runtime, mail: null };
  const login = await signUp(deps, { email, password, displayName: 'Restaurant reviewer' }).catch((err) => {
    if (err instanceof RelayError && err.code === 'EMAIL_IN_USE') return signIn(deps, { email, password });
    throw err;
  });
  const session = await resolveSession(deps, login.token);
  try {
    const demo = await openDemo(runtime, deps, session, { timezone: 'America/Puerto_Rico' });
    if (!recovery) return demo;
    const actor = { userId: session.userId, deviceId: null, label: session.userName, requestId: null };
    await runLocationTx(runtime, { ...demo, actor }, async (ctx) => {
      await ctx.tx.one("SELECT id FROM businesses WHERE id = $1 AND demo_for = $2 AND status = 'active'", [ctx.businessId, session.userId]);
      if (await ctx.tx.maybeOne("SELECT 1 FROM audit_events WHERE location_id = $1 AND action = 'demo.review.parked' LIMIT 1", [ctx.locationId])) return;
      const { orderNumber, externalOrderId } = await putSampleOrder(ctx);
      if (orderNumber !== '103') throw new Error('Use a fresh two-order demo for the recovery exercise.');
      const message = 'The connection was interrupted';
      const inbox = await ctx.tx.one(
        "UPDATE provider_inbox SET processing_state = 'failed', outcome = $3, processed_at = now() WHERE location_id = $1 AND external_order_id = $2 AND processing_state = 'pending' RETURNING id",
        [ctx.locationId, externalOrderId, message],
      );
      const job = await ctx.tx.one(
        "UPDATE jobs SET state = 'needs_review', attempts = max_attempts, last_error = $3, finished_at = now() WHERE location_id = $1 AND type = 'ingest' AND state = 'pending' AND payload->>'inboxId' = $2 RETURNING id, attempts",
        [ctx.locationId, inbox.id, message],
      );
      await openException(ctx, {
        type: 'ORDER_INTAKE_FAILED',
        dedupeKey: `job:${job.id}`,
        summary: `An order update from the POS could not be read: ${message}`,
        sourceType: 'job',
        sourceId: job.id,
        detail: { attempts: job.attempts, reference: orderNumber },
      });
      ctx.audit('demo.review.parked', 'job', job.id, { reference: orderNumber });
    });
    return demo;
  } finally {
    await signOut(deps, session.sessionId);
  }
}
