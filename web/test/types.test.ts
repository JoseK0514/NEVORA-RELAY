// The fields the screens read must be in what the server sends. The fixtures are written by the
// server's own contract tests, so a renamed field fails here and not in front of a cook.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8'));
const has = (object: Record<string, unknown>, keys: string[], what: string) => {
  for (const key of keys) assert.ok(key in object, `${what} has no "${key}"`);
};

test('the board carries every field the kitchen screens read', () => {
  for (const name of ['board-station', 'board-expediter']) {
    const board = fixture(name);
    has(board, ['orders', 'cursor', 'serverTime', 'wholeKitchen', 'stations'], name);
    assert.ok(board.orders.length > 0, `${name} has tickets`);
    for (const order of board.orders) {
      has(order, ['id', 'displayReference', 'serviceType', 'tableRef', 'pickupRef', 'version', 'placedAt', 'firstReleasedAt', 'run', 'readiness', 'blockedReasons', 'changes', 'portions', 'heldLines', 'blockedLines', 'handoffs'], `${name} order`);
      if (order.run) has(order.run, ['id', 'version', 'kind', 'reason'], `${name} run`);
      for (const portion of order.portions) {
        has(portion, ['attemptId', 'orderLineId', 'portionNo', 'version', 'state', 'quantity', 'itemName', 'variationName', 'modifiers', 'note', 'isRemake', 'remakeReason', 'hasOpenChange', 'tasks'], `${name} portion`);
        for (const task of portion.tasks) has(task, ['id', 'stationId', 'stationLabel', 'state', 'mine'], `${name} task`);
        for (const modifier of portion.modifiers) has(modifier, ['name', 'quantity'], `${name} modifier`);
      }
    }
  }
});

test('the paired-device answer and the server description carry what the access screens read', () => {
  const device = fixture('device-context');
  has(device, ['device', 'businessName', 'locationName', 'stations', 'staff', 'canUnpair'], 'device context');
  has(device.device, ['id', 'label', 'mode', 'locationId', 'stationIds'], 'device');
  for (const person of device.staff) has(person, ['membershipId', 'displayName', 'role'], 'staff');
  const meta = fixture('meta');
  has(meta, ['environment', 'provider'], 'meta');
  has(meta.environment, ['label', 'synthetic'], 'meta environment');
});

test('a refusal carries a code and a sentence', () => {
  for (const name of ['error-handoff-blocked', 'error-version-conflict', 'error-permission-denied']) has(fixture(name).error, ['code', 'message'], name);
});
