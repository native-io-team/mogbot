/**
 * Which agent's conversation (or room, as `room:<id>`) is on screen in this
 * window right now. Set by `focusAgent` / `focusRoom`, the same calls that
 * tell the Mac, so the desk's corner notice and the Mac's own alerts agree.
 *
 * @module lib/agentOnScreen
 */

import { useSyncExternalStore } from 'react';

let onScreen: string | null = null;
const listeners = new Set<() => void>();

/** Record what is on screen now (`null`: nothing, e.g. Projects or What's in flight). */
export function setAgentOnScreen(key: string | null): void {
  if (onScreen === key) return;
  onScreen = key;
  for (const listener of listeners) listener();
}

export function agentOnScreen(): string | null {
  return onScreen;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The conversation on screen, re-rendering the caller when it changes. */
export function useAgentOnScreen(): string | null {
  return useSyncExternalStore(subscribe, agentOnScreen, agentOnScreen);
}
