// One count while the kitchen keeps working: the same cases as ios/RelayTests/CountSessionTests.swift.
// What the server does with it is tested in backend/test; this is what the page asks, sends and says.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ApiError } from '../src/api.ts';
import { magnitude, sign, total } from '../src/owner/quantity.ts';
import { againText, type Answer, type CountServer, CountSession, movesAfter, movesText, type Step, unfinishedCount } from '../src/owner/stock/count.ts';
import type { IngredientDetail, StockCount } from '../src/owner/stock/types.ts';

const beef: IngredientDetail = JSON.parse(readFileSync(new URL('../../contracts/fixtures/ingredient-beef.json', import.meta.url), 'utf8'));
const refused = (code: string) => new ApiError('server', code, 409, code);
const lost = () => new ApiError('unreachable', 'No connection');
const minus = (a: string, b: string) => total([a, sign(b) === -1 ? magnitude(b) : `-${b}`]);

interface Entry {
  sequence: number;
  kind: string;
  quantity: string;
  corrects: string | null;
}
type OpenCount = Pick<StockCount, 'id' | 'status' | 'cutoffSequence' | 'expectedAtCutoff' | 'observedQuantity' | 'adjustment'>;

/** Stands in for the server: a stock history, its counts, and the commands it was sent. */
class Shelf {
  entries: Entry[] = [{ sequence: 1, kind: 'opening', quantity: '5', corrects: null }];
  counts: OpenCount[] = [];
  sent: string[] = [];
  units: unknown[] = [];
  reads = 0;
  /** Runs before the next command of this name is carried out. */
  before = new Map<string, () => void>();
  /** Runs once it was carried out: its answer is lost when this throws. */
  after = new Map<string, () => void>();
  pageSize = 200;
  private sequence = 1;

  get onHand(): string {
    return total(this.entries.map((e) => e.quantity));
  }

  move(kind: string, quantity: string, corrects: string | null = null): void {
    this.sequence += 1;
    this.entries.push({ sequence: this.sequence, kind, quantity, corrects });
  }

  server: CountServer = {
    send: async (command, payload) => {
      once(this.before, command);
      this.sent.push(command.replace('inventory.', ''));
      const result = this.carryOut(command, payload);
      once(this.after, command);
      return { result };
    },
    read: async (beforeSequence) => {
      this.reads += 1;
      const older = this.entries.toReversed().filter((e) => e.sequence < (beforeSequence ?? Number.POSITIVE_INFINITY));
      const page = older.slice(0, this.pageSize);
      const [entry] = beef.movements;
      assert.ok(entry);
      return {
        ...beef,
        ingredient: { ...beef.ingredient, onHand: this.onHand },
        movements: page.map((e) => ({ ...entry, id: `m${e.sequence}`, kind: e.kind, quantity: e.quantity, sequence: e.sequence, correctsMovementId: e.corrects })),
        nextBeforeSequence: older.length > page.length ? (page.at(-1)?.sequence ?? null) : null,
        counts: this.counts.map((c) => ({ timing: null, statusReason: null, openedBy: null, finalizedBy: null, finalizedAt: null, ...c })),
      };
    },
  };

  start = (finalizes = true, old: string | null = null) => CountSession.start('beef', finalizes, this.server, old);

  private carryOut(command: string, payload: Record<string, unknown>): Record<string, unknown> {
    const open = () => {
      const count = this.counts.find((c) => c.id === payload.countId);
      if (count?.status !== 'open') throw refused('COUNT_CLOSED');
      return count;
    };
    switch (command) {
      case 'inventory.openCount': {
        if (this.counts.some((c) => c.status === 'open')) throw refused('COUNT_ALREADY_OPEN');
        this.sequence += 1;
        const id = `count-${this.counts.length + 1}`;
        this.counts.unshift({ id, status: 'open', cutoffSequence: this.sequence, expectedAtCutoff: this.onHand, observedQuantity: null, adjustment: null });
        return { countId: id, cutoffSequence: this.sequence };
      }
      case 'inventory.voidCount':
        open().status = 'void';
        return {};
      case 'inventory.recordCount': {
        assert.equal(payload.timing, 'confirmed');
        this.units.push(payload.unit);
        // The server converts to the unit stock is kept in; an ounce of doubt here would hide one there.
        open().observedQuantity = payload.unit === 'lb' ? inKilograms(String(payload.observedQuantity)) : String(payload.observedQuantity);
        return {};
      }
      default: {
        assert.equal(command, 'inventory.finalizeCount');
        const count = open();
        if (this.entries.some((e) => e.sequence > count.cutoffSequence && e.kind === 'correction')) {
          count.status = 'needs_recount';
          return { status: 'needs_recount' };
        }
        const adjustment = minus(count.observedQuantity ?? '', count.expectedAtCutoff);
        count.status = 'finalized';
        count.adjustment = adjustment;
        if (sign(adjustment) !== 0) this.move('count_adjustment', adjustment);
        return { status: 'finalized', adjustment, onHand: this.onHand };
      }
    }
  }
}

const once = (hooks: Map<string, () => void>, command: string) => {
  const hook = hooks.get(command);
  hooks.delete(command);
  hook?.();
};
/** Whole pounds, exactly: 0.45359237 kg each, to the server's six places. */
const inKilograms = (pounds: string): string => {
  const digits = ((BigInt(pounds) * 45359237n + 50n) / 100n).toString().padStart(7, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
};
const saved = (step: Step) => {
  assert.equal(step.kind, 'saved', JSON.stringify(step));
  return step as Extract<Step, { kind: 'saved' }>;
};
const question = (step: Step, unit = 'kg') => {
  assert.equal(step.kind, 'ask', JSON.stringify(step));
  return movesText((step as Extract<Step, { kind: 'ask' }>).moves, unit);
};
const stillOpen = (shelf: Shelf) => shelf.counts.filter((c) => c.status === 'open').length;

test('amounts are added up exactly, whatever their size', () => {
  assert.equal(total([]), '0.000000');
  assert.equal(total(['0.1', '0.2']), '0.300000');
  assert.equal(total(['-0.150000', '-0.150000', '-0.150000']), '-0.450000');
  assert.equal(total(['900719925474.099350', '0.000001']), '900719925474.099351');
  assert.equal(total(['1', '-1.000001']), '-0.000001');
  assert.equal(total(['+2', 'not a number']), '2.000000');
});

test('nothing moved: it is saved without a question', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  assert.deepEqual(await count.save('4.8', 'kg'), { kind: 'saved', adjustment: '-0.200000', onHand: '4.800000', waits: false });
  assert.deepEqual(shelf.sent, ['openCount', 'recordCount', 'finalizeCount']);
  assert.equal(await count.discard(), true);
  assert.equal(shelf.sent.length, 3, 'closing the sheet after a save sends nothing');
});

test('a Start that was undone is no reason to ask', async () => {
  const shelf = new Shelf();
  shelf.move('consumption', '-0.150'); // before the count: m2
  const count = await shelf.start();
  shelf.move('consumption', '-0.150'); // m4
  shelf.move('consumption', '0.150', 'm4');
  shelf.move('consumption', '0.150', 'm2');
  saved(await count.save('5', 'kg'));
});

test('a ticket between the look and the save is kept', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.before.set('inventory.recordCount', () => shelf.move('consumption', '-0.150'));
  saved(await count.save('4.8', 'kg'));
  assert.equal(shelf.onHand, '4.650000');
});

for (const [answer, inKg, inLb] of [
  // 4.8 kg, or 10 lb = 4.535924 kg, and 0.45 kg that left for tickets.
  ['before', '4.350000', '4.085924'],
  ['after', '4.800000', '4.535924'],
] as [Answer, string, string][]) {
  test(`counted ${answer}: ${answer === 'before' ? 'what left is taken off the amount' : 'the amount stands'}, in kilograms and in pounds`, async () => {
    for (const [quantity, unit, left] of [['4.8', 'kg', inKg], ['10', 'lb', inLb]] as const) {
      const shelf = new Shelf();
      const count = await shelf.start();
      for (let i = 0; i < 3; i += 1) shelf.move('consumption', '-0.150');
      assert.equal(question(await count.save(quantity, unit)), '0.45 kg left for tickets while you counted.');
      assert.equal(shelf.onHand, '4.550000', 'nothing is saved before the answer');
      assert.equal(saved(await count.answer(answer)).onHand, left);
      assert.equal(shelf.onHand, left);
      assert.deepEqual(shelf.units, [unit], 'the server is told the unit that was typed');
      assert.equal(stillOpen(shelf), 0);
    }
  });
}

test('more moved before the answer: nothing is saved and nothing is guessed', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('consumption', '-0.150');
  question(await count.save('4.8', 'kg'));
  shelf.move('consumption', '-0.150');
  assert.deepEqual(await count.answer('after'), { kind: 'again', why: 'moved' });
  assert.equal(shelf.onHand, '4.700000');
  assert.equal(await count.discard(), true);
  assert.equal(stillOpen(shelf), 0, 'closing the sheet leaves no count open');
});

test('not sure: closing the question drops the count and leaves the stock as it was', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('receipt', '2');
  assert.equal(question(await count.save('4.8', 'kg')), '2 kg came in while you counted.');
  assert.equal(await count.discard(), true);
  assert.equal(shelf.onHand, '7.000000');
  assert.deepEqual(shelf.sent, ['openCount', 'voidCount']);
});

test('an answer to no question saves nothing', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  assert.deepEqual(await count.answer('before'), { kind: 'again', why: 'notSure' });
  assert.deepEqual(shelf.sent, ['openCount']);
});

test('a long history is read back to where the count opened, and no further', async () => {
  const shelf = new Shelf();
  for (let i = 0; i < 6; i += 1) shelf.move('receipt', '1');
  shelf.pageSize = 2;
  const count = await shelf.start();
  for (let i = 0; i < 5; i += 1) shelf.move('consumption', '-0.100');
  assert.equal(question(await count.save('4', 'kg')), '0.5 kg left for tickets while you counted.');
  assert.equal(shelf.reads, 3);
});

test('a correction of the books alone starts over with the typed amount', async () => {
  const shelf = new Shelf();
  shelf.move('receipt', '3'); // m2
  const count = await shelf.start();
  shelf.move('correction', '-3', 'm2');
  saved(await count.save('4.9', 'kg'));
  assert.equal(shelf.onHand, '4.900000');
});

test('a correction between the look and the save asks for another count', async () => {
  const shelf = new Shelf();
  shelf.move('receipt', '3');
  const count = await shelf.start();
  shelf.before.set('inventory.finalizeCount', () => shelf.move('correction', '-3', 'm2'));
  assert.deepEqual(await count.save('4.9', 'kg'), { kind: 'again', why: 'booksChanged' });
  assert.equal(shelf.onHand, '5.000000');
});

test('the answer to the save was lost: the same amount again is that save, and another one learns what was saved', async () => {
  const went = { kind: 'saved', adjustment: '-0.200000', onHand: '4.800000', waits: false } as const;
  for (const [again, step] of [
    ['4.8', went],
    ['4.80', went],
    ['4.7', { ...went, earlier: '4.8 kg' }],
  ] as [string, Step][]) {
    const shelf = new Shelf();
    const count = await shelf.start();
    shelf.after.set('inventory.finalizeCount', () => {
      throw lost();
    });
    await assert.rejects(count.save('4.8', 'kg'), /No connection/);
    assert.deepEqual(await count.save(again, 'kg'), step);
    assert.equal(shelf.sent.filter((c) => c === 'finalizeCount').length, 1);
    assert.equal(shelf.onHand, '4.800000');
  }
});

test('the first save arrives late, in the middle of the second: the amount that was saved is named', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.before.set('inventory.finalizeCount', () => {
    throw lost();
  });
  await assert.rejects(count.save('4.8', 'kg'), /No connection/);
  shelf.before.set('inventory.recordCount', () => {
    const [open] = shelf.counts;
    assert.ok(open);
    open.status = 'finalized';
    open.adjustment = '-0.200000';
    shelf.move('count_adjustment', '-0.2');
  });
  assert.deepEqual(await count.save('4.5', 'kg'), { kind: 'saved', adjustment: '-0.200000', onHand: '4.800000', waits: false, earlier: '4.8 kg' });
});

test('a save whose answer was lost was refused because the books changed', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('receipt', '1');
  shelf.move('consumption', '-1');
  question(await count.save('4.8', 'kg'));
  shelf.move('correction', '-1', 'm2');
  shelf.after.set('inventory.finalizeCount', () => {
    throw lost();
  });
  await assert.rejects(count.answer('before'), /No connection/);
  assert.deepEqual(await count.answer('before'), { kind: 'again', why: 'booksChanged' });
});

test('its own count was dropped and the answer lost: the connection is named, and no other device', async () => {
  for (const next of ['before', 'after', 'save'] as const) {
    const shelf = new Shelf();
    const count = await shelf.start();
    shelf.move('consumption', '-0.150');
    question(await count.save('4.8', 'kg'));
    shelf.after.set('inventory.voidCount', () => {
      throw lost();
    });
    await assert.rejects(count.answer('after'), /No connection/);
    assert.deepEqual(next === 'save' ? await count.save('4.8', 'kg') : await count.answer(next), { kind: 'again', why: 'interrupted' });
    assert.equal(shelf.onHand, '4.850000');
    assert.equal(stillOpen(shelf), 0);
  }
});

test('a delivery and as much used is still asked about', async () => {
  for (const [answer, left] of [
    ['before', '6.000000'],
    ['after', '6.000000'],
  ] as [Answer, string][]) {
    const shelf = new Shelf();
    const count = await shelf.start();
    shelf.move('receipt', '1');
    shelf.move('consumption', '-1');
    assert.equal(question(await count.save('6', 'kg')), 'Stock came in and went out while you counted.');
    assert.equal(shelf.onHand, '5.000000', 'nothing is saved before the answer');
    assert.equal(saved(await count.answer(answer)).onHand, left);
  }
});

test('as much in as out before the answer is also something that moved', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('consumption', '-0.150');
  question(await count.save('4.8', 'kg'));
  shelf.move('receipt', '1');
  shelf.move('consumption', '-1');
  assert.deepEqual(await count.answer('after'), { kind: 'again', why: 'moved' });
  assert.equal(shelf.onHand, '4.850000');
});

test('the answer to the question was lost on its way back: the same answer again finds it saved', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('consumption', '-0.150');
  question(await count.save('4.8', 'kg'));
  shelf.after.set('inventory.finalizeCount', () => {
    throw lost();
  });
  await assert.rejects(count.answer('before'), /No connection/);
  assert.equal(saved(await count.answer('before')).onHand, '4.650000');
});

test('after “After” did not get through, answering again saves the amount once', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('consumption', '-0.150');
  question(await count.save('4.8', 'kg'));
  shelf.before.set('inventory.recordCount', () => {
    throw lost();
  });
  await assert.rejects(count.answer('after'), /No connection/);
  saved(await count.answer('after'));
  assert.equal(shelf.onHand, '4.800000');
  assert.equal(stillOpen(shelf), 0);
});

test('another device ended the count', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  const [open] = shelf.counts;
  assert.ok(open);
  open.status = 'void';
  assert.deepEqual(await count.save('4.8', 'kg'), { kind: 'again', why: 'closed' });
  assert.equal(shelf.onHand, '5.000000');
});

test('another device ends the count in the middle of the save', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.before.set('inventory.recordCount', () => {
    for (const open of shelf.counts) open.status = 'void';
  });
  assert.deepEqual(await count.save('4.8', 'kg'), { kind: 'again', why: 'closed' });
});

test('the connection is lost between the two counts', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.move('consumption', '-0.150');
  question(await count.save('4.8', 'kg'));
  shelf.before.set('inventory.openCount', () => {
    throw lost();
  });
  assert.deepEqual(await count.answer('after'), { kind: 'again', why: 'interrupted' });
  assert.equal(shelf.onHand, '4.850000');
  assert.equal(stillOpen(shelf), 0);
});

test('a save that did not get through can be tried again', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.before.set('inventory.recordCount', () => {
    throw lost();
  });
  await assert.rejects(count.save('4.8', 'kg'), /No connection/);
  saved(await count.save('4.8', 'kg'));
  assert.equal(shelf.onHand, '4.800000');
});

test('starting over drops the count that was left open', async () => {
  const shelf = new Shelf();
  const first = await shelf.start();
  await assert.rejects(shelf.start(), (error) => error instanceof ApiError && error.code === 'COUNT_ALREADY_OPEN');
  const second = await shelf.start(true, first.countId);
  assert.notEqual(second.countId, first.countId);
  await second.discard();
  await shelf.start(true, second.countId);
  assert.equal(stillOpen(shelf), 1, 'somebody else ended the old one meanwhile, which is what was wanted');
  shelf.before.set('inventory.voidCount', () => {
    throw lost();
  });
  await assert.rejects(shelf.start(true, 'count-3'), /No connection/);
});

test('without the right to correct stock the amount waits for an owner or manager', async () => {
  const shelf = new Shelf();
  const count = await shelf.start(false);
  const [open] = shelf.counts;
  assert.ok(open);
  assert.equal(count.covers(open), true, 'while it is at work the page does not show it as left open');
  assert.deepEqual(await count.save('4.8', 'kg'), { kind: 'saved', adjustment: null, onHand: null, waits: true });
  assert.equal(shelf.onHand, '5.000000');
  await count.discard();
  assert.equal(open.status, 'open', 'the owner still has to finalize it');
  assert.equal(count.covers(open), false, 'and from now on it is shown');
});

test('a count opened earlier is finished from where it opened', async () => {
  const shelf = new Shelf();
  await shelf.start();
  shelf.move('receipt', '2');
  const [open] = shelf.counts;
  assert.ok(open);
  const count = CountSession.resume(open, 'beef', true, shelf.server);
  assert.equal(count.covers(open), false);
  assert.equal(await count.discard(), true);
  assert.equal(open.status, 'open', 'canceling leaves an earlier count as it was');
  assert.equal(question(await count.save('4.8', 'kg')), '2 kg came in while you counted.');
  saved(await count.answer('before'));
  assert.equal(shelf.onHand, '6.800000');
});

test('a count that could not be dropped is known to be open still', async () => {
  const shelf = new Shelf();
  const count = await shelf.start();
  shelf.before.set('inventory.voidCount', () => {
    throw lost();
  });
  assert.equal(await count.discard(), false);
  for (const open of shelf.counts) open.status = 'void';
  assert.equal(await count.discard(), true, 'somebody else ended it');
});

test('leaving the page during the save lets it finish; leaving at the question drops the count', async () => {
  for (const moved of [false, true]) {
    const shelf = new Shelf();
    const count = await shelf.start();
    if (moved) shelf.move('consumption', '-0.150');
    const saving = count.save('4.8', 'kg');
    assert.equal(await count.discard(), true);
    assert.equal((await saving).kind, moved ? 'ask' : 'saved');
    assert.equal(stillOpen(shelf), 0);
    assert.equal(shelf.onHand, moved ? '4.850000' : '4.800000');
  }
});

test('the server answers without saying which count it opened', async () => {
  await assert.rejects(CountSession.start('beef', true, { send: async () => ({}), read: async () => beef }), ApiError);
});

test('the question says what happened', () => {
  const says = (...moves: [string, string][]) => movesText(movesAfter(moves.map(([kind, quantity], i) => ({ id: `m${i}`, kind, quantity, sequence: i + 10, correctsMovementId: null })), 9), 'each');
  assert.equal(says(['consumption', '-3']), '3 each left for tickets while you counted.');
  assert.equal(says(['spoilage', '-1']), '1 each went to waste while you counted.');
  assert.equal(says(['receipt', '2'], ['opening', '1']), '3 each came in while you counted.');
  assert.equal(says(['consumption', '-3'], ['receipt', '10']), 'On hand went up by 7 each while you counted.');
  assert.equal(says(['consumption', '-3'], ['spoilage', '-1']), 'On hand went down by 4 each while you counted.');
  assert.equal(says(['receipt', '2'], ['consumption', '-2']), 'Stock came in and went out while you counted.');
  assert.equal(says(['something_new', '-1']), 'On hand went down by 1 each while you counted.');
});

test('why to count again, and what starting over loses', () => {
  const reasons = (['notSure', 'moved', 'booksChanged', 'closed', 'interrupted'] as const).map(againText);
  assert.equal(new Set(reasons).size, 5);
  assert.equal(reasons[0], 'Count the shelf once more, then save.');
  assert.equal(unfinishedCount('Ana', '4.8 kg'), 'Ana counted 4.8 kg. If you start over, that amount is discarded.');
  assert.equal(unfinishedCount(null, null), 'Somebody started it and hasn’t saved an amount. If you start over, that count is discarded.');
});
