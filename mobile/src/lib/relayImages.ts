/**
 * Pictures over the relay (docs/relay.md): an image view can't fetch through
 * the end to end channel, so `session.attachmentSource` downloads each to a
 * file first and the views that drew it waiting draw it once it's there.
 * This is that file list and the redraw. Kept by what the picture is, so it's
 * fetched once; a failed one is tried again after the next welcome.
 *
 * A few at a time (`RELAY_IMAGES_AT_ONCE`), the ones asked for last first:
 * those are on screen, where a long chat scrolled past isn't any more. Only so
 * many wait; one dropped from the line is asked for again if it's still drawn,
 * and then goes after the rest.
 */

import { useSyncExternalStore } from 'react';

/** File URI by picture, or null for one that couldn't be fetched. */
const kept = new Map<string, string | null>();
/** When each picture last failed: it's tried again once this long has passed. */
const failedAt = new Map<string, number>();
export const RELAY_IMAGE_RETRY_MS = 15_000;
/** A picture with no answer by then counts as failed, never a box forever. */
export const RELAY_IMAGE_GIVE_UP_MS = 30_000;
export const RELAY_IMAGES_AT_ONCE = 3;
export const RELAY_IMAGES_IN_LINE = 24;
/** Coming, or in line to. */
const waiting = new Set<string>();
let running = 0;
/** In the order asked; `batch` is the draw that asked, so one draw's go top to bottom. */
const line: { key: string; batch: number; start: () => void }[] = [];
let batch = 0;
/** Dropped from the line, and not started since: asked for again, they go to its back. */
const dropped = new Set<string>();
let batchOpen = false;
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Start what there is room for: the newest draw's pictures first, in their order. */
function pump() {
  while (running < RELAY_IMAGES_AT_ONCE && line.length) {
    const newest = line[line.length - 1].batch;
    const at = line.findIndex((l) => l.batch === newest);
    const [next] = line.splice(at, 1);
    running++;
    dropped.delete(next.key);
    next.start();
  }
}

function enqueue(key: string, start: () => void) {
  if (!batchOpen) {
    batchOpen = true;
    batch++;
    void Promise.resolve().then(() => (batchOpen = false));
  }
  // One that was dropped was passed by. Every one still mounted asks again at
  // each arrival, and as the newest they would all go before what's on screen.
  if (dropped.has(key)) line.unshift({ key, batch: 0, start });
  else line.push({ key, batch, start });
  pump();
  // Whatever is still running redraws the views when it lands, and one still
  // drawn asks again then: a dropped picture is late, never lost.
  while (line.length > RELAY_IMAGES_IN_LINE) {
    const { key: gone } = line.shift()!;
    waiting.delete(gone);
    dropped.add(gone);
  }
}

/** Pictures being fetched or in line. */
export const relayImagesComing = () => waiting.size;

/**
 * The picture's file URI (a string), null if it couldn't be fetched, or
 * undefined while it comes: `fetch` runs once per key until it settles. The
 * time it has to answer starts with the fetch, not with its place in line.
 */
export function relayImage(key: string, fetch: () => Promise<string>): string | null | undefined {
  if (kept.has(key)) {
    const v = kept.get(key);
    if (v !== null || Date.now() - (failedAt.get(key) ?? 0) < RELAY_IMAGE_RETRY_MS) return v;
    kept.delete(key);
  }
  if (!waiting.has(key)) {
    waiting.add(key);
    enqueue(key, () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer')), RELAY_IMAGE_GIVE_UP_MS);
      });
      const settled = (uri: string | null) => {
        clearTimeout(timer);
        running--;
        waiting.delete(key);
        kept.set(key, uri);
        if (uri === null) {
          failedAt.set(key, Date.now());
          // Drawn as "Image not available" until then; a redraw after the wait
          // (or a tap) tries it again.
          setTimeout(changed, RELAY_IMAGE_RETRY_MS);
        } else failedAt.delete(key);
        changed();
        pump();
      };
      Promise.race([fetch(), late]).then(settled, () => settled(null));
    });
  }
  return undefined;
}

/** "Tap to try again" on one picture: fetched again on the next draw. */
export function retryRelayImage(key: string) {
  if (waiting.has(key)) return;
  failedAt.delete(key);
  if (kept.has(key) && kept.get(key) == null) kept.delete(key);
  changed();
}

/** Forget the pictures that couldn't be fetched, so a new link tries them again. */
export function retryRelayImages() {
  let any = false;
  for (const [k, v] of kept) if (v == null && kept.delete(k)) any = true;
  if (any) changed();
}

/**
 * Re-renders the caller when a picture fetched over the relay arrives. Call
 * it in any component that draws `attachmentSource`; on Tailscale it never fires.
 */
export const useAttachmentSources = () => useSyncExternalStore(subscribe, () => version);
