// What an owner's sign-in leaves in the browser, and the account's own steps: a sign-in that ends with
// the tab unless it was asked to stay, codes by email, and an account that is gone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient } from '../src/api.ts';
import { OwnerModel } from '../src/owner/model.ts';
import { browserName, OwnerTokens } from '../src/owner/session.ts';

class Store {
  readonly kept = new Map<string, string>();
  getItem = (key: string) => this.kept.get(key) ?? null;
  setItem = (key: string, value: string) => void this.kept.set(key, value);
  removeItem = (key: string) => void this.kept.delete(key);
}
const stores = () => {
  const tab = new Store();
  const browser = new Store();
  return { tab, browser, open: () => ({ tab, browser }) as unknown as { tab: Storage; browser: Storage } };
};

test('a sign-in ends with the tab unless it was asked to stay, is never kept in both places, and leaves both', () => {
  const { tab, browser, open } = stores();
  const tokens = new OwnerTokens(open);
  tokens.set('session', 'one');
  assert.deepEqual([tab.getItem('relay.owner'), browser.getItem('relay.owner')], ['one', null], 'off by default');
  tokens.stay = true;
  tokens.set('session', 'two');
  assert.deepEqual([tab.getItem('relay.owner'), browser.getItem('relay.owner')], [null, 'two']);
  assert.equal(new OwnerTokens(open).get('session'), 'two', 'another tab, or the browser tomorrow');
  tokens.stay = false;
  tokens.set('session', 'three');
  assert.deepEqual([tab.getItem('relay.owner'), browser.getItem('relay.owner')], ['three', null]);
  tokens.stay = true;
  tokens.set('session', 'four');
  tokens.stay = false;
  tokens.set('session', null);
  assert.equal(tab.kept.size + browser.kept.size, 0, 'signing out');
});

test('a kitchen pairing in the same browser is not touched by the owner signing out', () => {
  const { browser, open } = stores();
  browser.setItem('relay.device', 'paired');
  const tokens = new OwnerTokens(open);
  tokens.stay = true;
  tokens.set('session', 'one');
  tokens.set('session', null);
  assert.deepEqual([...browser.kept], [['relay.device', 'paired']]);
});

test('where nothing can be stored, the sign-in lasts for this visit', () => {
  const tokens = new OwnerTokens(() => ({ tab: null, browser: null }));
  tokens.set('session', 'one');
  assert.equal(tokens.get('session'), 'one');
});

test('a browser is named the way its owner would', () => {
  const agents: [string, string | null][] = [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 'Chrome on Mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0', 'Edge on Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'Firefox on Linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1', 'Chrome on iPhone'],
    ['Node.js/22', null],
  ];
  for (const [agent, name] of agents) assert.equal(browserName(agent), name);
});

/** A server with one person and no restaurant. `answers` replaces what a path answers; an error is thrown. */
function fakeServer(answers: Record<string, () => Response | Promise<Response>>) {
  const { tab, browser, open } = stores();
  const sent: { path: string; body: unknown }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/v1', '');
    if (init?.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) });
    if (answers[path]) return answers[path]();
    if (path === '/meta') return Response.json({ apiVersion: 1 });
    if (path === '/session') return Response.json({ user: { id: 'u1', displayName: 'Nico', email: 'nico@example.test', emailConfirmed: false, hasPassword: false }, businesses: [] });
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const tokens = new OwnerTokens(open);
  return { tab, browser, sent, answers, model: new OwnerModel(new ApiClient('/api/v1', tokens, fetcher), tokens) };
}
const refusal = (status: number, code: string) => () => Response.json({ error: { code, message: code } }, { status });

test('what the person chose decides where a sign-in is kept, and signing out clears it', async () => {
  const server = fakeServer({ '/auth/signin': () => Response.json({ token: 't1' }), '/auth/signout': () => Response.json({}) });
  await server.model.signIn('nico@example.test', 'long-enough-1');
  assert.deepEqual([server.tab.getItem('relay.owner'), server.browser.getItem('relay.owner')], ['t1', null]);
  assert.ok(!('remember' in (server.sent[0]?.body as object)), 'the server is only told when it was chosen');
  await server.model.signOut();
  await server.model.signIn('nico@example.test', 'long-enough-1', true);
  assert.deepEqual([server.tab.getItem('relay.owner'), server.browser.getItem('relay.owner')], [null, 't1']);
  assert.equal((server.sent.at(-1)?.body as { remember?: boolean }).remember, true);
  await server.model.signOut();
  assert.equal(server.browser.kept.size, 0);
});

test('a code that worked is not asked for again when the connection drops right after', async () => {
  const asked = { to: 'signin' as const, email: 'nico@example.test', remember: false, at: Date.now(), challengeId: 'c1', expiresInSeconds: 600, resendAfterSeconds: 30 };
  const session = () => {
    throw new TypeError('Failed to fetch');
  };
  const server = fakeServer({ '/auth/email-code/use': () => Response.json({ token: 't1' }), '/session': session, '/meta': session });
  await server.model.signInWithCode(asked, '123456');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(server.model.state.phase, 'unreachable', 'it waits for the connection, signed in');
  for (const path of ['/session', '/meta']) delete server.answers[path];
  await server.model.start(true);
  assert.equal(server.model.state.phase, 'noRestaurant');
});

const PROOF = { password: 'long-enough-1' };
async function deleting(answers: Record<string, () => Response | Promise<Response>>) {
  const server = fakeServer({ '/auth/signin': () => Response.json({ token: 't1' }) });
  await server.model.signIn('nico@example.test', 'long-enough-1', true);
  Object.assign(server.answers, answers);
  return server;
}

test('deleting the account leaves nothing of it in the browser', async () => {
  const server = await deleting({ '/auth/account/delete': () => Response.json({ deleted: true }) });
  await server.model.deleteAccount(PROOF, []);
  const { phase, session, notice, noticeGood } = server.model.state;
  assert.deepEqual([phase, session, notice, noticeGood], ['signedOut', null, 'Your account is deleted.', true]);
  assert.equal(server.tab.kept.size + server.browser.kept.size, 0);
});

test('when the answer to deleting got lost, the ended sign-in says that it is done', async () => {
  const server = await deleting({ '/session': refusal(401, 'ACCOUNT_DELETED') });
  await server.model.deleteAccount(PROOF, []);
  assert.deepEqual([server.model.state.phase, server.model.state.notice], ['signedOut', 'Your account is deleted.']);
});

test('live updates that notice the end first do not take the sign-in away before it is known what happened', async () => {
  const server = await deleting({ '/auth/sessions': refusal(401, 'SESSION_REVOKED') });
  Object.assign(server.answers, {
    // The account goes, another read is refused for it, and only then the connection drops.
    '/auth/account/delete': async () => {
      await server.model.getMine('/auth/sessions').catch(() => {});
      throw new TypeError('Failed to fetch');
    },
    '/session': () => refusal(401, server.browser.getItem('relay.owner') ? 'ACCOUNT_DELETED' : 'SESSION_INVALID')(),
  });
  await server.model.deleteAccount(PROOF, []);
  assert.deepEqual([server.model.state.phase, server.model.state.notice], ['signedOut', 'Your account is deleted.']);
  assert.equal(server.browser.kept.size, 0);
});

test('nobody is told that their account is gone before the server says so', async () => {
  const still = await deleting({});
  await assert.rejects(still.model.deleteAccount(PROOF, []));
  assert.equal(still.model.state.phase, 'noRestaurant', 'it is still there');

  const down = await deleting({
    '/session': () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(down.model.deleteAccount(PROOF, []), /may already be deleted/);
  assert.equal(down.model.state.phase, 'noRestaurant');
  Object.assign(down.answers, { '/auth/account/delete': refusal(401, 'ACCOUNT_DELETED') });
  await down.model.deleteAccount(PROOF, []);
  assert.equal(down.model.state.phase, 'signedOut', 'asked again, it is done');

  const refused = await deleting({ '/auth/account/delete': refusal(409, 'RESTAURANTS_CHANGED') });
  await assert.rejects(refused.model.deleteAccount(PROOF, []), { code: 'RESTAURANTS_CHANGED' });
  assert.equal(refused.model.state.phase, 'noRestaurant');
});

test('how long to wait before asking for another code comes with the refusal', async () => {
  const server = fakeServer({ '/auth/email-code': () => Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in 90 seconds.', retryAfterSeconds: 90 } }, { status: 429 }) });
  await assert.rejects(server.model.askCode('signin', 'nico@example.test'), { retryAfterSeconds: 90, message: 'Too many tries. Wait 2 minutes, then try again.' });
});
