/**
 * One at a time. State can't guard an answer against a fast double-tap: two
 * taps in one frame both see the render before `busy` was set, and the
 * second answer is refused (an error haptic and a toast after the success
 * one). A synchronous flag can.
 *
 * A flag that only clears when the call settles can outlive the card: a
 * request that never answers would hold every tap after it. `boundMs` frees
 * the flag after that long, while the call itself runs on and reports as it
 * always did. Only callers that can safely be asked again opt in.
 */

import { useState } from 'react';

export type Guard = <T>(run: () => Promise<T>) => Promise<T | undefined>;

/** Runs `run` unless one is still going; a call while it is resolves to undefined and does nothing. */
export function inFlight(boundMs?: number): Guard {
  // The holder's ticket, not a flag: a call that settles late must not free a newer one.
  let held: object | null = null;
  return async (run) => {
    if (held) return undefined;
    const ticket = {};
    held = ticket;
    const release = () => {
      if (held === ticket) held = null;
    };
    if (boundMs === undefined) {
      try {
        return await run();
      } finally {
        release();
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const freed = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        release();
        resolve(undefined);
      }, boundMs);
    });
    try {
      return await Promise.race([run(), freed]);
    } finally {
      clearTimeout(timer);
      release();
    }
  };
}

/** `inFlight`, kept for the component's life. */
export function useInFlight(boundMs?: number): Guard {
  return useState(() => inFlight(boundMs))[0];
}
