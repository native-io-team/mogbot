/** Which rows count as near the screen. */

import { createNearRows, FIRST_ROWS, NEAR_ROWS, nearKeys } from '../src/lib/nearScreen';

const keys = Array.from({ length: 40 }, (_, i) => `r${i}`);
const none = new Set<string>();

it('is the newest rows until the list says what is on screen', () => {
  expect([...nearKeys(keys, none, none)]).toEqual(keys.slice(0, FIRST_ROWS));
});

it('is what is on screen and a few either side', () => {
  const near = nearKeys(keys, new Set(['r20', 'r21']), none);
  expect([...near]).toEqual(keys.slice(20 - NEAR_ROWS, 22 + NEAR_ROWS));
});

it('holds when nothing counts as visible, as on a row taller than the screen', () => {
  const before = nearKeys(keys, new Set(['r20']), none);
  expect(nearKeys(keys, none, before)).toBe(before);
});

it('starts over when every row it knew has gone', () => {
  const other = ['x', 'y'];
  expect([...nearKeys(other, none, new Set(['r20']))]).toEqual(other);
});

it('tells the rows when it changes', () => {
  const rows = createNearRows();
  const heard = jest.fn();
  const stop = rows.subscribe(heard);
  rows.update(keys, new Set(['r30']));
  expect(rows.has('r30')).toBe(true);
  expect(rows.has('r0')).toBe(false);
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
});
