// A command must never apply twice: a retry reuses the same command ID, and a lost answer is
// asked for before anything is sent again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ApiClient, ApiError, type TokenStore } from '../src/api.ts';
import { refusalTitle } from '../src/model.ts';

function tokens(): TokenStore {
  const held = new Map<string, string>([['session', 'session-token'], ['device', 'device-token']]);
  return { get: (k) => held.get(k) ?? null, set: (k, v) => (v === null ? held.delete(k) : held.set(k, v)) } as TokenStore;
}

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: { commandId: string; type: string } | null;
}

function client(answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    const answer = answers.shift();
    if (!answer) throw new Error('no more answers');
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof fetch;
  return { api: new ApiClient('/api/v1', tokens(), fetcher), calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const receipt = { commandId: 'x', status: 'applied', result: {} };
const noPause = async () => {};

test('a command goes once with the session and its own ID', async () => {
  const { api, calls } = client([json(200, receipt)]);
  await api.command('loc', 'kitchen.startTask', { taskId: 't' }, noPause);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, '/api/v1/locations/loc/commands');
  assert.equal(calls[0]!.headers.Authorization, 'Bearer session-token');
  assert.match(calls[0]!.body!.commandId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('a lost answer is asked for, and the action is not sent a second time', async () => {
  const { api, calls } = client([new TypeError('network'), json(200, receipt)]);
  await api.command('loc', 'kitchen.startTask', {}, noPause);
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'GET']);
  assert.equal(calls[1]!.url, `/api/v1/locations/loc/commands/${calls[0]!.body!.commandId}`);
});

test('a command the server never saw is sent again under the same ID', async () => {
  const { api, calls } = client([new TypeError('network'), json(404, { error: { code: 'NOT_FOUND', message: 'No such command.' } }), json(200, receipt)]);
  await api.command('loc', 'kitchen.startTask', {}, noPause);
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'GET', 'POST']);
  assert.equal(calls[2]!.body!.commandId, calls[0]!.body!.commandId);
});

test('after three tries the person is told the server cannot be reached', async () => {
  const down = () => new TypeError('network');
  const { api, calls } = client([down(), down(), down(), down(), down(), down()]);
  await assert.rejects(api.command('loc', 'kitchen.startTask', {}, noPause), (e: unknown) => e instanceof ApiError && e.kind === 'unreachable');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 3);
  assert.equal(new Set(calls.filter((c) => c.body).map((c) => c.body!.commandId)).size, 1);
});

test('a refusal is not retried and keeps its code', async () => {
  const { api, calls } = client([json(409, { error: { code: 'VERSION_CONFLICT', message: 'This changed. Refresh and try again.' } })]);
  await assert.rejects(api.command('loc', 'kitchen.readyTask', {}, noPause), (e: unknown) => e instanceof ApiError && e.code === 'VERSION_CONFLICT' && e.status === 409);
  assert.equal(calls.length, 1);
});

test('a signed-out answer ends the session; a wrong PIN does not', async () => {
  const ended = client([json(401, { error: { code: 'SESSION_EXPIRED', message: 'Sign in again.' } })]);
  await assert.rejects(ended.api.get('/session'), (e: unknown) => e instanceof ApiError && e.sessionEnded);
  const wrong = client([json(401, { error: { code: 'INVALID_PIN', message: 'That PIN is not right.' } })]);
  await assert.rejects(wrong.api.post('/auth/device/unlock', { pin: '0000' }, 'device'), (e: unknown) => e instanceof ApiError && !e.sessionEnded);
  assert.equal(wrong.calls[0]!.headers['X-Relay-Device'], 'device-token');
  assert.equal(wrong.calls[0]!.headers.Authorization, undefined);
});

test('a gateway error with no server answer reads as unreachable', async () => {
  const { api } = client([new Response('Bad gateway', { status: 502 })]);
  await assert.rejects(api.get('/meta', { credential: 'none' }), (e: unknown) => e instanceof ApiError && e.kind === 'unreachable');
});

const refusal = (code: string) => refusalTitle(new ApiError('server', 'Refused for its own reason.', 409, code));

test('a refusal that is not about another device is not titled "This changed on another device"', () => {
  for (const code of ['STATION_EXISTS', 'RUN_STILL_OPEN', 'SAMPLE_ORDERS_FULL', 'EMAIL_IN_USE']) assert.equal(refusal(code), 'Couldn’t do that', code);
  assert.equal(refusal('HANDOFF_BLOCKED'), 'Can’t hand off yet');
});

test('a refusal because someone got there first says so, for the same codes as the iPad app', () => {
  const swift = readFileSync(new URL('../../ios/Relay/Core/APIClient.swift', import.meta.url), 'utf8');
  const list = /movedOnCodes: Set<String> = \[([^\]]+)\]/.exec(swift)?.[1] ?? '';
  const codes = [...list.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!);
  assert.ok(codes.length > 10);
  for (const code of [...codes, 'ORDER_VERSION_CONFLICT', 'RUN_VERSION_CONFLICT']) assert.equal(refusal(code), 'This changed on another device', code);
});

test('a refusal about taking a step back speaks of that step', async () => {
  const refuse = (code: string) => client([new Response(JSON.stringify({ error: { code, message: code } }), { status: 409 }), new Response(JSON.stringify({ error: { code, message: code } }), { status: 409 })]).api;
  const said = (code: string, type: string) => refuse(code).command('loc', type, {}).then(() => '', (error: ApiError) => error.message);
  assert.match(await said('UNDO_WINDOW_CLOSED', 'kitchen.undoHandoff'), /^Hand off can only be undone for 30 seconds/);
  assert.match(await said('UNDO_WINDOW_CLOSED', 'kitchen.undoStart'), /^Start can only be undone for 30 seconds/);
  assert.match(await said('UNDO_ORDER_CHANGED', 'kitchen.undoHandoff'), /changed after it was handed off/);
});

test('a PIN that is needed is not a locked screen', () => {
  const needed = new ApiError('server', '', 423, 'PIN_REQUIRED');
  assert.deepEqual([needed.pinRequired, needed.locked, needed.endsAccess], [true, false, false]);
  const locked = new ApiError('server', '', 423, 'SESSION_LOCKED');
  assert.deepEqual([locked.pinRequired, locked.locked, locked.endsAccess], [false, true, true]);
});
