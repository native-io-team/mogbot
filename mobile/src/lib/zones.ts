/**
 * How the Agents tab uses the window's width (`app/(tabs)/agents/index.tsx`):
 * one pane on a phone and a foldable's cover screen, the list beside the
 * chat on a wider one, and on an unfolded foldable or a tablet three zones:
 * a rail of agent keys, the chat, and Activity. Pure, so the thresholds are
 * tested.
 */

import { zones } from './theme';

/** Wide enough for a list and a chat side by side. */
export const SPLIT_AT = 700;
/**
 * …and tall enough for an approval card to sit whole in the chat beside it.
 * A phone in landscape is wide but not tall: there the chat beside the list
 * was a strip with three buttons and no question, so it stays single-pane.
 */
export const SPLIT_MIN_HEIGHT = 600;
/**
 * Wide enough for the rail, the chat and Activity: a Pixel Fold's inner
 * display (about 840 × 1000) and tablets; 700 to 799 keeps the list + chat.
 */
export const ZONES_AT = 800;

export type AgentsLayout = 'single' | 'split' | 'zones';

export function agentsLayout(width: number, height: number): AgentsLayout {
  if (height < SPLIT_MIN_HEIGHT || width < SPLIT_AT) return 'single';
  return width >= ZONES_AT ? 'zones' : 'split';
}

/**
 * The three zones' widths. The chat ends at the window's horizontal centre
 * (rail + chat = half), where every book-style foldable has its fold, so no
 * pane lies across it; nothing in this SDK reports a hinge without a native
 * module, and the centre is right for all of them.
 */
export function zoneWidths(width: number, insetLeft = 0) {
  const half = Math.round(width / 2);
  const rail = zones.rail + insetLeft;
  return { rail, chat: half - rail, activity: width - half };
}

/**
 * The agent the user picked in a wide layout, kept outside the screen so a
 * fold (the window narrowing to one pane) can carry on in that chat.
 */
let picked: string | null = null;
export const pickedAgent = () => picked;
export const setPickedAgent = (id: string | null) => {
  picked = id;
};

/**
 * Folding: the window went from a wide layout to one pane with a chat the
 * user had picked. That chat is pushed, rather than dropping to the list.
 */
export function foldsInto(
  was: AgentsLayout,
  now: AgentsLayout,
  selected: string | null
): string | null {
  return was !== 'single' && now === 'single' ? selected : null;
}
