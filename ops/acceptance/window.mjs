// An absolute, operator-supplied UTC deadline survives a Render restart.
export function trialWindow(env, now = Date.now()) {
  const commit = env.RELAY_ACCEPTANCE_COMMIT;
  if (env.RELAY_ENV !== 'acceptance' || env.RELAY_DATA_MODE !== 'synthetic' ||
      !/^[a-f0-9]{40}$/.test(commit ?? '') || env.RENDER_GIT_COMMIT !== commit ||
      env.RELAY_ACCEPTANCE_OWNER_URL || env.RELAY_ACCEPTANCE_RESTORED_OWNER_URL ||
      env.RELAY_REVIEW_EMAIL || env.RELAY_REVIEW_PASSWORD) {
    throw new Error('Refusing unexpected release or service configuration.');
  }
  const end = Date.parse(env.RELAY_ACCEPTANCE_UNTIL);
  const remaining = end - now;
  if (!Number.isFinite(end) || new Date(end).toISOString() !== env.RELAY_ACCEPTANCE_UNTIL ||
      remaining <= 15_000 || remaining > 72 * 3_600_000) {
    throw new Error('Outside the approved trial window.');
  }
  return remaining;
}
