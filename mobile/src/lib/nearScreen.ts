/**
 * Which of a chat's rows are on the screen or close to it. The list mounts
 * several screens of rows each way, so what is costly to have (a picture
 * fetched from the Mac, a redraw) asks this first.
 */

import { createContext, useContext, useState, useSyncExternalStore } from 'react';

/** Rows either side of the ones on screen that count as near. */
export const NEAR_ROWS = 4;
/** Before the list has said what's on screen: this many of the newest. */
export const FIRST_ROWS = 8;

/**
 * The keys near the screen: those `visible` and {@link NEAR_ROWS} each side.
 * With none of them in the list (nothing reported yet, or one row taller than
 * the screen, which a list can call "not visible") the last answer stands, or
 * the newest rows when there was none.
 */
export function nearKeys(
  keys: readonly string[],
  visible: ReadonlySet<string>,
  before: ReadonlySet<string>
): ReadonlySet<string> {
  let from = -1;
  let to = -1;
  keys.forEach((k, i) => {
    if (!visible.has(k)) return;
    if (from < 0) from = i;
    to = i;
  });
  if (from < 0) {
    return keys.some((k) => before.has(k)) ? before : new Set(keys.slice(0, FIRST_ROWS));
  }
  return new Set(keys.slice(Math.max(0, from - NEAR_ROWS), to + NEAR_ROWS + 1));
}

export interface NearRows {
  has: (key: string) => boolean;
  update: (keys: readonly string[], visible: ReadonlySet<string>) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createNearRows(): NearRows {
  let near: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  return {
    has: (key) => near.has(key),
    update(keys, visible) {
      near = nearKeys(keys, visible, near);
      listeners.forEach((l) => l());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The chat's rows, and the row something is drawn in. Outside a chat: always near. */
export const NearRowsContext = createContext<NearRows | null>(null);
export const RowKeyContext = createContext<string | null>(null);

const never = () => () => {};

/** Whether this row is near the screen now. */
export function useNear(): boolean {
  const rows = useContext(NearRowsContext);
  const key = useContext(RowKeyContext);
  return useSyncExternalStore(
    rows?.subscribe ?? never,
    () => !rows || key === null || rows.has(key)
  );
}

/** Whether this row has been near the screen: once it has, it stays so. */
export function useBeenNear(): boolean {
  const near = useNear();
  const [been, setBeen] = useState(near);
  if (near && !been) setBeen(true);
  return near || been;
}
