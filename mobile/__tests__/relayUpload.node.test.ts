/**
 * A relayed upload never runs ahead of what the relay will hold (Access's
 * upload-200, 26 Nov: the app handed every frame to the socket at once, the
 * relay kept them unacked and closed the phone with 1013 past 4 MiB, so any
 * upload over ~4 MB failed). Frames are made as they go, at most
 * UPLOAD_WINDOW of them are unacked once the Mac acks, and a Mac that never
 * acks gets them at UPLOAD_PACE.
 */
import { RELAY_HTTP_CHUNK } from '@shipstudio/companion-protocol';
import {
  UPLOAD_PACE,
  UPLOAD_WINDOW,
  frameCount,
  pumpFrames,
  requestFrameIter,
  requestFrames,
} from '../src/lib/relayHttp';

const MB = 1024 * 1024;

/** Time and timers by hand. */
function clock() {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    /** Runs every timer due by `until`, in order. */
    run(until: number) {
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

const body = (n: number) => new Uint8Array(n).map((_, i) => i % 251);
const init = (bytes: number) => ({ method: 'PUT', path: '/v1/blobs', body: body(bytes) });

describe('a relayed upload', () => {
  it('holds at most the window unacked while the Mac acks every 8 frames', () => {
    const c = clock();
    const sent: string[] = [];
    let peak = 0;
    const req = init(40 * MB);
    const pump = pumpFrames(requestFrameIter(1, req), frameCount(req), {
      ...c,
      send: (t) => {
        sent.push(t);
        peak = Math.max(peak, pump.unacked);
      },
    });
    pump.start();
    // A Mac that has taken nothing has said nothing: pacing until it does.
    c.run(10);
    expect(pump.unacked).toBeLessThanOrEqual(UPLOAD_WINDOW);
    // The Mac acks every 8th frame it takes, 120 ms after it was sent.
    let macHas = 0;
    for (let t = 20; macHas < frameCount(req) && t < 120_000; t += 20) {
      c.run(t);
      const arrived = sent.length;
      while (macHas + 8 <= arrived) macHas += 8;
      if (arrived === frameCount(req)) macHas = arrived;
      pump.acked(macHas);
      peak = Math.max(peak, pump.unacked);
    }
    expect(sent).toHaveLength(frameCount(req));
    expect(peak).toBeGreaterThan(UPLOAD_WINDOW / 2);
    expect(peak).toBeLessThanOrEqual(UPLOAD_WINDOW);
    expect(peak).toBeLessThan(4 * MB);
  });

  it('paces itself for a Mac that never acks', () => {
    const c = clock();
    let bytes = 0;
    const req = init(20 * MB);
    const pump = pumpFrames(requestFrameIter(1, req), frameCount(req), {
      ...c,
      send: (t) => (bytes += t.length),
    });
    pump.start();
    for (let t = 250; t <= 2000; t += 250) {
      c.run(t);
      // Never more than the pace allows, give or take the one frame that always goes.
      expect(bytes).toBeLessThanOrEqual((UPLOAD_PACE * t) / 1000 + 2 * RELAY_HTTP_CHUNK);
    }
    expect(bytes).toBeGreaterThan(UPLOAD_PACE); // it keeps going, it doesn't stall
    c.run(60_000);
    expect(c.pending()).toBe(0);
  });

  it('stops sending once stopped (cancel, or the socket closed)', () => {
    const c = clock();
    let frames = 0;
    const req = init(8 * MB);
    const pump = pumpFrames(requestFrameIter(1, req), frameCount(req), {
      ...c,
      send: () => frames++,
    });
    pump.start();
    c.run(100);
    const at = frames;
    pump.stop();
    c.run(10_000);
    pump.acked(at);
    expect(frames).toBe(at);
  });

  it('reports progress from what the Mac has once it acks', () => {
    const c = clock();
    const seen: number[] = [];
    const req = init(4 * MB);
    const count = frameCount(req);
    const pump = pumpFrames(requestFrameIter(1, req), count, {
      ...c,
      send: () => {},
      onProgress: (f) => seen.push(f),
    });
    pump.start();
    c.run(500);
    pump.acked(8);
    expect(seen[seen.length - 1]).toBeCloseTo(8 / count);
    // Each ack frees room for more; acked to the end, it reads whole.
    for (let i = 0; i < count; i++) pump.acked(count);
    expect(seen[seen.length - 1]).toBe(1);
  });

  it('makes frames one at a time, never the whole file up front', () => {
    let cuts = 0;
    const big = body(10 * MB);
    const counted = new Proxy(big, {
      get(target, key) {
        if (key === 'subarray') {
          return (a: number, b: number) => {
            cuts++;
            return target.subarray(a, b);
          };
        }
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const it = requestFrameIter(1, { method: 'PUT', path: '/v1/blobs', body: counted });
    it.next();
    it.next();
    expect(cuts).toBe(2);
    // Whole, they are what they always were.
    const all = requestFrames(1, init(3 * RELAY_HTTP_CHUNK + 5));
    expect(all.map((f) => [f.t, 'more' in f ? f.more : undefined])).toEqual([
      ['http', true],
      ['httpBody', true],
      ['httpBody', true],
      ['httpBody', false],
    ]);
    expect(frameCount(init(3 * RELAY_HTTP_CHUNK + 5))).toBe(4);
    expect(requestFrames(1, { method: 'GET', path: '/v1/identity' })).toHaveLength(1);
  });
});
