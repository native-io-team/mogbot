/**
 * How a relayed request's body is fed to the socket (docs/relay.md, "HTTP
 * over the channel"). No imports, so a script can run this very code against
 * a real relay (Access's upload-200 run).
 */

/**
 * The most of a request's body (frames as sent) left unacked by the Mac.
 * The relay holds every phone frame until the Mac has it and closes the
 * phone (1013) past 4 MiB; the Mac acks every 8 frames (~1.4 MB), so this
 * leaves room for one ack's worth in flight (Access, upload-200, 26 Nov).
 */
export const UPLOAD_WINDOW = Math.floor(2.5 * 1024 * 1024);
/**
 * Bytes a second for a Mac that never acks (`httpAck` came after 1.1.2):
 * under what the relay could hold at a few hundred ms to the Mac.
 */
export const UPLOAD_PACE = 4 * 1024 * 1024;

export interface PumpDeps {
  send: (text: string) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  now: () => number;
  /** The fraction of frames the Mac has (acked) or, before any ack, sent: 0 to 1. */
  onProgress?: (fraction: number) => void;
}

/**
 * Sends a request's frames no faster than the relay can hold them. Once the
 * Mac acks (`httpAck`), at most {@link UPLOAD_WINDOW} of them are ever
 * unacked, the next going only as acks free room, and progress is what the
 * Mac has. Until then (a Mac from before acks), it paces itself at
 * {@link UPLOAD_PACE}. One frame always goes, however big.
 */
export function pumpFrames(frames: Iterable<object>, count: number, deps: PumpDeps) {
  const it = frames[Symbol.iterator]();
  // Sizes of the frames sent, in order; `acked` of them the Mac has.
  const sizes: number[] = [];
  let acked = 0;
  let unacked = 0;
  let sent = 0;
  let heardAck = false;
  let finished = false;
  let stopped = false;
  let timer: unknown = null;
  let started: number | null = null;
  let next: string | null = null;

  const pull = () => {
    if (next !== null || finished) return;
    const r = it.next();
    if (r.done) finished = true;
    else next = JSON.stringify(r.value);
  };
  const pump = () => {
    timer = null;
    if (stopped) return;
    started ??= deps.now();
    for (;;) {
      pull();
      if (next === null) return;
      if (heardAck) {
        if (unacked > 0 && unacked + next.length > UPLOAD_WINDOW) return;
      } else if (sent > 0) {
        const due = started + (sent / UPLOAD_PACE) * 1000;
        const wait = due - deps.now();
        if (wait > 0) {
          timer = deps.setTimer(pump, Math.ceil(wait));
          return;
        }
      }
      deps.send(next);
      sizes.push(next.length);
      unacked += next.length;
      sent += next.length;
      next = null;
      if (!heardAck) deps.onProgress?.(Math.min(1, sizes.length / count));
    }
  };
  return {
    start: pump,
    /** The Mac has taken `n` frames of this request. */
    acked(n: number) {
      if (stopped || !Number.isFinite(n)) return;
      heardAck = true;
      while (acked < Math.min(n, sizes.length)) {
        unacked -= sizes[acked];
        acked++;
      }
      deps.onProgress?.(Math.min(1, acked / count));
      if (timer === null) pump();
      else {
        deps.clearTimer(timer);
        pump();
      }
    },
    stop() {
      stopped = true;
      if (timer !== null) deps.clearTimer(timer);
    },
    /** What is still unacked, for tests. */
    get unacked() {
      return unacked;
    },
  };
}
