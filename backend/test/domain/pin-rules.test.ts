// A PIN that is easy to guess is refused: one digit repeated, or a run up or down.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomStaffPin } from '../helpers/stack.ts';
import { type Biz, createWorld, type World } from '../helpers/world.ts';

let world: World;
let biz: Biz;

before(async () => {
  world = await createWorld();
  biz = await world.business();
});
after(async () => {
  await world.close();
});

test('a PIN that is easy to guess is refused, and an ordinary one is accepted', async () => {
  for (const pin of ['0000', '7777', '1234', '4567', '6789', '8765', '3210', '012345', '99999999']) {
    const refused = await biz.fail('access.setPin', { pin });
    assert.equal(refused.code, 'INVALID_PIN', `${pin} should be refused`);
    assert.equal(refused.message, 'Choose a PIN that is harder to guess.');
  }
  for (const pin of ['12', '123456789']) {
    const wrongLength = await biz.fail('access.setPin', { pin });
    assert.deepEqual([wrongLength.status, wrongLength.code], [400, 'INVALID_PAYLOAD'], `${pin} is not 4 to 8 digits long`);
  }
  const letters = await biz.fail('access.setPin', { pin: '12a4' });
  assert.deepEqual([letters.status, letters.code, letters.message], [422, 'INVALID_PIN', 'A PIN is 4 to 8 digits.']);
  for (const pin of ['4827', '1357', '2580', '112233']) await biz.cmd('access.setPin', { pin });
});

test('the PIN the test helpers draw at random is never one the server refuses', async () => {
  for (let i = 0; i < 2000; i++) {
    const pin = randomStaffPin();
    assert.match(pin, /^\d{4}$/);
    assert.ok(!/^(\d)\1+$/.test(pin) && !'0123456789'.includes(pin) && !'9876543210'.includes(pin), `${pin} would be refused`);
  }
});
