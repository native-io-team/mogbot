/**
 * A cold open reported the list's height as 60 and never corrected it, which
 * fitted every pending card's detail down to two lines: the command being
 * approved was cut off. The pane's height is the box the list fills unless a
 * pinned question shares it.
 */

import { paneHeight } from '../src/lib/paneHeight';

it('with no pinned question the box is the height, whatever the list first reported', () => {
  expect(paneHeight(60, 744, false)).toBe(744);
  expect(paneHeight(0, 744, false)).toBe(744);
});

it('with the question pinned the list’s own reading stands', () => {
  expect(paneHeight(690, 744, true)).toBe(690);
});

it('before the box is measured the list’s reading is all there is', () => {
  expect(paneHeight(600, 0, false)).toBe(600);
});
