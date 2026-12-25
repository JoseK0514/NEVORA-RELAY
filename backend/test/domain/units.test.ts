// Kilograms and pounds: what a person types in one is kept exactly in the other.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatQty, parseQty } from '../../src/domain/decimal.ts';
import { plainAmount, toBase, UnitError } from '../../src/domain/units.ts';

const to = (quantity: string, from: string, baseUnit: string, dimension: 'mass' | 'volume' | 'count' = 'mass') =>
  formatQty(toBase(parseQty(quantity), from, { baseUnit, dimension }, []).base);

describe('weights in either system', () => {
  it('converts pounds and ounces to kilograms and back', () => {
    assert.equal(to('10', 'lb', 'kg'), '4.535924'); // 4.5359237
    assert.equal(to('1000000', 'lb', 'kg'), '453592.370000');
    assert.equal(to('1', 'kg', 'lb'), '2.204623');
    assert.equal(to('5', 'oz', 'g'), '141.747616'); // 141.747615625
  });

  it('keeps pounds and ounces exact between themselves, however large the amount', () => {
    assert.equal(to('4', 'oz', 'lb'), '0.250000');
    assert.equal(to('16', 'oz', 'lb'), '1.000000');
    assert.equal(to('1600000', 'oz', 'lb'), '100000.000000');
    assert.equal(to('100000', 'lb', 'oz'), '1600000.000000');
  });

  it('writes an amount the way a person reads it', () => {
    assert.deepEqual(
      [plainAmount('4.200000', 'kg'), plainAmount('20.000000', 'l'), plainAmount('15.000000', 'each'), plainAmount('0.000000', 'lb')],
      ['4.2 kg', '20 L', '15', '0 lb'],
    );
  });

  it('never turns a weight into a count or a volume', () => {
    for (const [base, dimension] of [
      ['each', 'count'],
      ['l', 'volume'],
    ] as const) {
      assert.throws(
        () => to('1', 'lb', base, dimension),
        (e) => e instanceof UnitError && e.code === 'CROSS_DIMENSION_CONVERSION_REQUIRED',
      );
    }
  });
});
