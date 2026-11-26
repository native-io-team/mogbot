import { describe, it, expect, vi } from 'vitest';

vi.mock('./errorReporting', () => ({ reportError: vi.fn() }));

import {
  MAX_VIDEO_BYTES,
  VideoReadError,
  formatDuration,
  frameSize,
  frameTimes,
  isVideo,
  takeFrames,
  videoRefusal,
  videoWords,
  type FrameDeps,
} from './videoAttachment';
import { isExpectedMessage } from './errors';

/** A stand-in decoder: a video of `duration` seconds, or one that fails. */
function fakeDeps(o: {
  duration?: number;
  width?: number;
  height?: number;
  fail?: 'load' | 'seek';
  noPicture?: boolean;
}) {
  const seeks: number[] = [];
  const drawn: [number, number][] = [];
  const video = new EventTarget() as unknown as HTMLVideoElement & { load: () => void };
  let current = 0;
  Object.assign(video, {
    muted: false,
    preload: '',
    crossOrigin: null,
    duration: o.duration ?? 42,
    videoWidth: o.width ?? 1920,
    videoHeight: o.height ?? 1080,
    removeAttribute: () => undefined,
    load: () => undefined,
  });
  Object.defineProperty(video, 'src', {
    set: () =>
      setTimeout(() => video.dispatchEvent(new Event(o.fail === 'load' ? 'error' : 'loadeddata'))),
  });
  Object.defineProperty(video, 'currentTime', {
    get: () => current,
    set: (t: number) => {
      current = t;
      seeks.push(t);
      setTimeout(() => video.dispatchEvent(new Event(o.fail === 'seek' ? 'error' : 'seeked')));
    },
  });
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (_v: unknown, _x: number, _y: number, w: number, h: number) => {
        if (o.noPicture) throw new Error('no decoder');
        drawn.push([w, h]);
      },
    }),
    toBlob: (cb: (b: Blob | null) => void, type: string) => cb(new Blob(['x'], { type })),
  } as unknown as HTMLCanvasElement;
  const deps: FrameDeps = { video: () => video, canvas: () => canvas };
  return { deps, seeks, drawn };
}

describe('what a video may be', () => {
  it('takes mp4, mov, m4v and webm, by type or by name', () => {
    expect(isVideo({ mime: 'video/quicktime', name: 'x' })).toBe(true);
    expect(isVideo({ name: 'launch-demo.MOV' })).toBe(true);
    expect(isVideo({ name: 'clip.m4v' })).toBe(true);
    expect(isVideo({ name: 'a.avi' })).toBe(false);
    expect(isVideo({ mime: 'image/png', name: 'a.png' })).toBe(false);
  });

  it('refuses over 200 MB or over ten minutes, and the refusal is never filed as a bug', () => {
    expect(videoRefusal({ size: MAX_VIDEO_BYTES })).toBeNull();
    expect(videoRefusal({ size: MAX_VIDEO_BYTES + 1 })).toBe(videoWords.tooBig);
    expect(videoRefusal({ size: 1, duration: 600 })).toBeNull();
    expect(videoRefusal({ size: 1, duration: 601 })).toBe(videoWords.tooBig);
    expect(videoWords.tooBig).toBe('Too big. Videos can be up to 200 MB and 10 minutes.');
    for (const w of [
      videoWords.tooBig,
      videoWords.cantRead,
      videoWords.macFull,
      videoWords.cutOff(22 << 20, 38 << 20),
    ])
      expect(isExpectedMessage(w), w).toBe(true);
  });

  it("says each state in the spec's words", () => {
    expect(videoWords.meta(42, 38 * 1024 * 1024)).toBe('0:42 · 38 MB');
    expect(videoWords.meta(undefined, 6 * 1024 * 1024)).toBe('6.0 MB');
    expect(videoWords.meta(72, 2.1 * 1024 * 1024 * 1024)).toBe('1:12 · 2.1 GB');
    expect(videoWords.taking(4, 12)).toBe('Taking frames · 4 of 12');
    expect(videoWords.uploading(23 << 20, 38 << 20)).toBe('Uploading · 23 of 38 MB');
    expect(videoWords.cutOff(22 << 20, 38 << 20)).toBe('Upload cut off at 22 of 38 MB.');
    expect(videoWords.looked(12, 42)).toBe('Looked at 12 frames of a 0:42 video');
  });

  it('writes a length as people read it', () => {
    expect([0, 42, 72, 600, 3725].map(formatDuration)).toEqual([
      '0:00',
      '0:42',
      '1:12',
      '10:00',
      '1:02:05',
    ]);
  });
});

describe('frames', () => {
  it('takes twelve: the first, the last and evenly between', () => {
    const t = frameTimes(42);
    expect(t).toHaveLength(12);
    expect(t[0]).toBe(0);
    expect(t[11]).toBeCloseTo(41.95, 2);
    const gaps = t.slice(1).map((x, i) => x - t[i]);
    for (const g of gaps) expect(g).toBeCloseTo(gaps[0], 2);
  });

  it('takes fewer from a very short clip, never the same moment twice', () => {
    expect(frameTimes(0.5)).toHaveLength(3);
    expect(new Set(frameTimes(0.5)).size).toBe(3);
    expect(frameTimes(0)).toEqual([0]);
    expect(frameTimes(Number.NaN)).toEqual([0]);
  });

  it('makes a frame at most 1024 px on its longer side, never larger than the video', () => {
    expect(frameSize(1920, 1080)).toEqual({ width: 1024, height: 576 });
    expect(frameSize(1080, 1920)).toEqual({ width: 576, height: 1024 });
    expect(frameSize(640, 360)).toEqual({ width: 640, height: 360 });
  });

  it('seeks to each time, draws it at frame size and says how far it is', async () => {
    const { deps, seeks, drawn } = fakeDeps({ duration: 42 });
    const progress: string[] = [];
    const out = await takeFrames('asset://v.mov', {
      deps,
      onProgress: (d, o) => progress.push(`${d}/${o}`),
    });
    expect(out.frames).toHaveLength(12);
    expect(out.frames[0].type).toBe('image/jpeg');
    expect(seeks).toEqual(frameTimes(42));
    expect(drawn[0]).toEqual([1024, 576]);
    expect(progress[0]).toBe('0/12');
    expect(progress[progress.length - 1]).toBe('12/12');
    expect(out).toMatchObject({ duration: 42, width: 1920, height: 1080 });
  });

  it("can't read a video it can't open, or one with no length", async () => {
    await expect(takeFrames('x', { deps: fakeDeps({ fail: 'load' }).deps })).rejects.toBeInstanceOf(
      VideoReadError
    );
    await expect(
      takeFrames('x', { deps: fakeDeps({ duration: Number.POSITIVE_INFINITY }).deps })
    ).rejects.toBeInstanceOf(VideoReadError);
    await expect(takeFrames('x', { deps: fakeDeps({ width: 0 }).deps })).rejects.toThrow(
      videoWords.cantRead
    );
  });

  it('sends the file only when the webview gives a length but no pictures (Linux without gstreamer)', async () => {
    const out = await takeFrames('x', { deps: fakeDeps({ noPicture: true }).deps });
    expect(out.frames).toEqual([]);
    expect(out.duration).toBe(42);
  });

  it('stops when asked', async () => {
    const stop = new AbortController();
    const { deps } = fakeDeps({ duration: 42 });
    const run = takeFrames('x', {
      deps,
      signal: stop.signal,
      onProgress: (d) => d === 3 && stop.abort(),
    });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
});
