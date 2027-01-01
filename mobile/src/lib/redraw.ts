/**
 * Draws a reply's words again. A reply was seen on an iPhone as its panel with
 * no words in it, and stayed that way (22 Dec). The words are there; what the
 * system drew of them isn't. So after iOS says memory is low, and when the app
 * comes back from the background, the words near the screen get new views, and
 * others get theirs as they come near. Only the words: no card, no row and no
 * scroll position is touched.
 */

import { createContext, useState, useSyncExternalStore } from 'react';
import { useNear } from './nearScreen';

/** Low-memory warnings come in bursts: one redraw for each this long, the last never missed. */
export const REDRAW_EVERY_MS = 10_000;

let version = 0;
let last = -Infinity;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

let later: ReturnType<typeof setTimeout> | undefined;

/** `atOnce`: back on screen, where blank words would be looked at now. */
export function redrawWords(atOnce = false) {
  const since = Date.now() - last;
  if (!atOnce && since >= 0 && since < REDRAW_EVERY_MS) {
    // Too soon after the last: what this one blanked is drawn when it's time.
    later ??= setTimeout(() => redrawWords(true), REDRAW_EVERY_MS - since);
    return;
  }
  clearTimeout(later);
  later = undefined;
  last = Date.now();
  version++;
  listeners.forEach((l) => l());
}

/** The key the words are drawn under: a new one draws them afresh. */
export const RedrawContext = createContext(0);

/** This row's key: follows a redraw while near the screen, else once it comes near. */
export function useRedrawKey(): number {
  const near = useNear();
  const latest = useSyncExternalStore(subscribe, () => version);
  const [mine, setMine] = useState(latest);
  if (near && mine !== latest) setMine(latest);
  return near ? latest : mine;
}
