// One-off only, with credentials supplied through a private job environment.
import { acceptanceConfig } from '../src/acceptance/config.ts';
import { acceptanceProbe } from '../src/acceptance/readiness.ts';
import { prepareReviewer } from '../src/acceptance/reviewer.ts';
import { buildRuntime } from '../src/compose.ts';

const runtime = buildRuntime(acceptanceConfig(process.env));
try {
  const checkAcceptance = acceptanceProbe(runtime.pool, runtime.registry);
  await checkAcceptance();
  const demo = await prepareReviewer(runtime.deps, process.env.RELAY_REVIEW_EMAIL ?? '', process.env.RELAY_REVIEW_PASSWORD ?? '', process.env.RELAY_REVIEW_RECOVERY === 'yes');
  console.log(demo.created ? 'Created fictional review restaurant.' : 'Existing review restaurant preserved.');
} finally {
  await runtime.close();
}
