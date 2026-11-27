/**
 * Videos in a message (#101): limits, the frames the agent looks at, the
 * words each state says, and the run from picked to staged with what each
 * failure leaves to do. The Mac's shapes (Access, 26 Nov): the video goes
 * as `role: 'video'` with its length in ms, its frames after it as
 * `role: 'frame'` in time order.
 */
import {
  MAX_VIDEO_BYTES,
  MAX_VIDEO_FRAMES,
  VIDEO_CANT_READ,
  VIDEO_MAC_FULL,
  VIDEO_TOO_BIG,
} from '@shipstudio/companion-protocol';
import { Cancelled, WireFailure } from '../src/lib/transport';
import {
  VIDEO_FRAMES,
  canRetry,
  counted,
  formatLength,
  frameTimes,
  isVideo,
  pickedLine,
  problemLine,
  runVideo,
  sendItems,
  tooBig,
  uploadingLine,
  type VideoRunDeps,
  type VideoStage,
} from '../src/lib/video';

const MB = 1024 * 1024;
const clip = { uri: 'file:///clip.mov', name: 'launch-demo.mov', mime: 'video/quicktime' };
const video = { ...clip, size: 38 * MB, durationMs: 42_000 };

function deps(over: Partial<VideoRunDeps> = {}) {
  const stages: VideoStage[] = [];
  const uploads: string[] = [];
  const d: VideoRunDeps = {
    frames: (_uri, times, onFrame) => {
      times.forEach((_, i) => onFrame(i + 1));
      return Promise.resolve(times.map((t) => `file:///frame-${t}.jpg`));
    },
    upload: (file, onProgress) => {
      uploads.push(file.name);
      onProgress(0.5);
      onProgress(1);
      return Promise.resolve({
        blobId: `b-${file.name}`,
        name: file.name,
        mime: file.mime,
        size: 1,
      });
    },
    onStage: (s) => stages.push(s),
    ...over,
  };
  return { d, stages, uploads };
}

const refused = (status: number, message = 'x') =>
  new WireFailure({ type: 'Other', message }, status);

describe('what counts as a video, and its limits', () => {
  it('mp4, mov, m4v and webm by name or type; other clips are files', () => {
    expect(isVideo({ name: 'a.MOV', mime: '' })).toBe(true);
    expect(isVideo({ name: 'a', mime: 'video/mp4' })).toBe(true);
    expect(isVideo({ name: 'a.webm', mime: 'application/octet-stream' })).toBe(true);
    expect(isVideo({ name: 'a.avi', mime: 'video/x-msvideo' })).toBe(false);
    expect(isVideo({ name: 'a.png', mime: 'image/png' })).toBe(false);
  });

  it('over 200 MB or 10 minutes is too big; unknown is left to the Mac', () => {
    expect(tooBig({ size: MAX_VIDEO_BYTES })).toBe(false);
    expect(tooBig({ size: MAX_VIDEO_BYTES + 1 })).toBe(true);
    expect(tooBig({ durationMs: 10 * 60_000 + 1 })).toBe(true);
    expect(tooBig({})).toBe(false);
  });
});

describe('frames', () => {
  it('a dozen: the first, the last (just before the end) and evenly between', () => {
    const t = frameTimes(42_000);
    expect(t).toHaveLength(VIDEO_FRAMES);
    expect(t[0]).toBe(0);
    expect(t[t.length - 1]).toBe(41_900);
    const gaps = t.slice(1).map((x, i) => x - t[i]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  it('a clip of a second gets fewer, a length it doesn’t know just the first', () => {
    expect(frameTimes(1_000)).toEqual([0, 300, 600, 900]);
    expect(frameTimes(200)).toEqual([0]);
    expect(frameTimes(undefined)).toEqual([0]);
    expect(frameTimes(60_000, 99)).toHaveLength(MAX_VIDEO_FRAMES);
  });
});

describe('the words', () => {
  it('as the mock has them', () => {
    expect(formatLength(42_000)).toBe('0:42');
    expect(formatLength(600_000)).toBe('10:00');
    expect(pickedLine(video)).toBe('0:42 · 38 MB');
    expect(uploadingLine(23 * MB, 38 * MB)).toBe('Uploading · 23 of 38 MB');
    expect(problemLine('cut_off', 22 * MB, 38 * MB)).toBe('Upload cut off at 22 of 38 MB.');
    expect(problemLine('too_big')).toBe(VIDEO_TOO_BIG);
    expect(problemLine('cant_read')).toBe(VIDEO_CANT_READ);
    expect(problemLine('mac_full')).toBe(VIDEO_MAC_FULL);
    // Small clips keep a decimal, so they never read "0 of 1 MB".
    expect(uploadingLine(0.4 * MB, 3.2 * MB)).toBe('Uploading · 0.4 of 3.2 MB');
  });

  it('Try again only where it can fix it', () => {
    expect(canRetry('cut_off')).toBe(true);
    expect(canRetry('mac_full')).toBe(true);
    expect(canRetry('too_big')).toBe(false);
    expect(canRetry('cant_read')).toBe(false);
  });
});

describe('picked to staged', () => {
  it('frames, then the video, then its frames in order: sent with their roles and length', async () => {
    const { d, stages, uploads } = deps();
    const files = await runVideo(video, d).start();
    expect(stages[0]).toEqual({ phase: 'frames', done: 0, of: 12 });
    expect(stages).toContainEqual({ phase: 'frames', done: 12, of: 12 });
    expect(stages).toContainEqual({ phase: 'uploading', sent: 19 * MB });
    expect(stages.at(-1)).toEqual({ phase: 'staged' });
    expect(uploads[0]).toBe('launch-demo.mov');
    expect(uploads.slice(1)).toEqual(
      Array.from({ length: 12 }, (_, i) => `frame-${String(i + 1).padStart(2, '0')}.jpg`)
    );
    expect(files![0]).toMatchObject({
      role: 'video',
      durationMs: 42_000,
      poster: 'file:///frame-0.jpg',
    });
    const items = sendItems(files!);
    expect(items[0]).toEqual({ blobId: 'b-launch-demo.mov', role: 'video', durationMs: 42_000 });
    expect(items.slice(1).every((i) => i.role === 'frame' && !('durationMs' in i))).toBe(true);
    expect(items).toHaveLength(13);
    // Frames go free of the 10-file limit.
    expect(counted(files!)).toBe(1);
  });

  it('a plain file keeps the shape it always had', () => {
    expect(sendItems([{ blobId: 'b', uri: 'u', name: 'a.pdf', mime: 'x', size: 1 }])).toEqual([
      { blobId: 'b' },
    ]);
  });

  it('too big is said before a frame is read or a byte sent', async () => {
    const { d, stages, uploads } = deps();
    expect(await runVideo({ ...video, size: 2100 * MB }, d).start()).toBeNull();
    expect(stages).toEqual([{ phase: 'failed', problem: 'too_big', sent: 0 }]);
    expect(uploads).toEqual([]);
  });

  it('no frame read: can’t read it, and nothing is sent', async () => {
    const { d, stages, uploads } = deps({ frames: () => Promise.reject(new Error('no')) });
    expect(await runVideo(video, d).start()).toBeNull();
    expect(stages.at(-1)).toEqual({ phase: 'failed', problem: 'cant_read', sent: 0 });
    expect(uploads).toEqual([]);
  });

  it('the Mac’s refusals by status: too big, full; anything else cut it off where it stopped', async () => {
    for (const [error, problem] of [
      [refused(413, VIDEO_TOO_BIG), 'too_big'],
      [refused(507, VIDEO_MAC_FULL), 'mac_full'],
      [new Error('socket closed'), 'cut_off'],
    ] as const) {
      const { d, stages } = deps({
        upload: (_f, onProgress) => {
          onProgress(22 / 38);
          return Promise.reject(error);
        },
      });
      expect(await runVideo(video, d).start()).toBeNull();
      expect(stages.at(-1)).toEqual({ phase: 'failed', problem, sent: 22 * MB });
    }
  });

  it('Try again uploads again without taking the frames again', async () => {
    let tries = 0;
    let framesTaken = 0;
    const { d, stages } = deps({
      frames: (_u, times) => {
        framesTaken++;
        return Promise.resolve(times.map((t) => `file:///f${t}.jpg`));
      },
      upload: (file) =>
        file.name.endsWith('.mov') && tries++ === 0
          ? Promise.reject(new Error('cut'))
          : Promise.resolve({ blobId: file.name, name: file.name, mime: file.mime, size: 1 }),
    });
    const run = runVideo(video, d);
    expect(await run.start()).toBeNull();
    expect(stages.at(-1)).toMatchObject({ phase: 'failed', problem: 'cut_off' });
    expect(await run.start()).toHaveLength(13);
    expect(framesTaken).toBe(1);
  });

  it('Cancel stops the upload and says nothing', async () => {
    let signal: AbortSignal | undefined;
    const { d, stages } = deps({
      upload: (_f, _p, s) =>
        new Promise((_ok, no) => {
          signal = s;
          s.addEventListener('abort', () => no(new Cancelled()));
        }),
    });
    const run = runVideo(video, d);
    const done = run.start();
    await new Promise((r) => setTimeout(r, 0));
    run.cancel();
    expect(await done).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(stages.some((s) => s.phase === 'failed')).toBe(false);
  });
});
