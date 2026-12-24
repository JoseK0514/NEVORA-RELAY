// Client for the Simulated POS control API. Development and verification environments only:
// the composition root never creates one anywhere else.
import type { Services } from './executor.ts';

export interface SimulatorClient {
  control(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
  services: NonNullable<Services['simulator']>;
}

export function makeSimulatorClient(baseUrl: string, controlToken: string, fetchImpl: typeof fetch = fetch): SimulatorClient {
  const root = baseUrl.replace(/\/$/, '');
  const control: SimulatorClient['control'] = async (method, path, body) => {
    let res: Response;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method,
        headers: { 'x-sim-control-token': controlToken, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return { status: 503, body: { error: 'The Simulated POS service is not running.' } };
    }
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text.slice(0, 200) };
    }
    return { status: res.status, body: parsed };
  };
  return {
    control,
    services: {
      async provision(name, webhookUrl) {
        const r = await control('POST', '/control/merchants', { name, webhookUrl });
        if (r.status !== 200) throw new Error(`Simulated POS could not create a merchant (${r.status}).`);
        const b = r.body as { merchantId: string; apiKey: string; signingSecret: string };
        return { merchantId: b.merchantId, apiKey: b.apiKey, signingSecret: b.signingSecret };
      },
      async registerWebhook(merchantId, webhookUrl) {
        const r = await control('POST', `/control/merchants/${merchantId}/settings`, { webhookUrl });
        if (r.status !== 200) throw new Error(`Simulated POS could not register the webhook (${r.status}).`);
      },
    },
  };
}
