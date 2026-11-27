/**
 * A video in the message box (#101): each state says the spec's words and
 * offers only the action that fixes it; picking one takes its frames before
 * Send is allowed, and a refused one never goes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

vi.mock('../../lib/errorReporting', () => ({ reportError: vi.fn() }));
vi.mock('../../lib/agents', async (real) => ({
  ...(await real<typeof import('../../lib/agents')>()),
  inspectFiles: vi.fn(),
  localFileUrl: (p: string) => `asset://${p}`,
}));
vi.mock('../../lib/videoAttachment', async (real) => ({
  ...(await real<typeof import('../../lib/videoAttachment')>()),
  takeFrames: vi.fn(),
}));

import { inspectFiles, VIDEO_MAC_FULL } from '../../lib/agents';
import {
  takeFrames,
  VideoReadError,
  MAX_VIDEO_BYTES,
  type VideoFrames,
  videoWords,
} from '../../lib/videoAttachment';
import { AgentVideoChip, type VideoDraft } from './AgentVideoChip';
import {
  markMacFull,
  toOutgoing,
  useComposerAttachments,
  videoHoldsSend,
  type DraftAttachment,
} from './useComposerAttachments';
import { isExpectedMessage } from '../../lib/errors';

const MB = 1024 * 1024;
const chip = (video: Omit<VideoDraft, 'url'>, size = 38 * MB, name = 'launch-demo.mov') => {
  const on = { remove: vi.fn(), retry: vi.fn() };
  render(
    <ul>
      <AgentVideoChip
        name={name}
        size={size}
        video={{ url: 'asset://x', ...video }}
        onRemove={on.remove}
        onRetry={on.retry}
      />
    </ul>
  );
  return on;
};

describe('the video tile', () => {
  it('picked: the poster with its length, the name, length and size, and remove', () => {
    const on = chip({ duration: 42, posterUrl: 'blob:p', stage: { kind: 'ready' } });
    expect(screen.getByText('launch-demo.mov')).toBeTruthy();
    expect(screen.getByText('0:42 · 38 MB')).toBeTruthy();
    expect(screen.getByText('0:42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove launch-demo.mov' }));
    expect(on.remove).toHaveBeenCalled();
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it('taking frames: says how far, with a track on the tile', () => {
    chip({ duration: 42, posterUrl: 'blob:p', stage: { kind: 'frames', done: 4, of: 12 } });
    expect(screen.getByText('Taking frames · 4 of 12')).toBeTruthy();
    // The track is drawn only: the words say the same to a screen reader.
    expect(
      document.querySelectorAll('.agent-video-chip__veil .agent-video-chip__track')
    ).toHaveLength(1);
    expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
  });

  it('too big and unreadable: a file tile, the cause in red, and only remove', () => {
    chip({ stage: { kind: 'failed', why: 'tooBig' } }, 2100 * MB, 'huge-recording.mov');
    expect(screen.getByText('MOV')).toBeTruthy();
    expect(screen.getAllByText('2.1 GB')).toHaveLength(2);
    expect(screen.getByRole('alert').textContent).toBe(
      'Too big. Videos can be up to 200 MB and 10 minutes.'
    );
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it("can't read it: says to export it again", () => {
    chip({ stage: { kind: 'failed', why: 'cantRead' } }, 6 * MB, 'clip-export.mov');
    expect(screen.getByRole('alert').textContent).toBe(
      "Can't read this video. Export it again as an mp4."
    );
    expect(screen.getByText('6.0 MB', { selector: '.agent-video-chip__meta' })).toBeTruthy();
  });

  it('Mac full keeps Try again (space can be freed while it is picked)', () => {
    chip({ duration: 42, posterUrl: 'blob:p', stage: { kind: 'failed', why: 'macFull' } });
    expect(screen.getByRole('alert').textContent).toBe(
      'Not enough room on this Mac. Free up space, then try again.'
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('no pictures from the decoder: says it goes as a file only', () => {
    chip({ duration: 42, frames: [], stage: { kind: 'ready' } });
    expect(screen.getByRole('status').textContent).toMatch(/goes as a file only/);
  });
});

describe('picking a video', () => {
  beforeEach(() => {
    vi.mocked(inspectFiles).mockReset();
    vi.mocked(takeFrames).mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:poster');
    URL.revokeObjectURL = vi.fn();
  });

  const pick = async (size: number, name = 'launch-demo.mov') => {
    const errors: string[] = [];
    const hook = renderHook(() => useComposerAttachments((m) => errors.push(m)));
    vi.mocked(inspectFiles).mockResolvedValueOnce([
      { path: `/v/${name}`, name, mime: 'video/quicktime', size },
    ]);
    await act(() => hook.result.current.addPaths([`/v/${name}`]));
    return { hook, errors };
  };

  it('takes its frames, then lets it send, with its length and poster', async () => {
    let finish: (v: VideoFrames) => void = () => {};
    vi.mocked(takeFrames).mockImplementation((_url, o) => {
      o?.onProgress?.(4, 12);
      return new Promise((r) => (finish = r));
    });
    const { hook } = await pick(38 * MB);
    expect(vi.mocked(takeFrames).mock.calls[0][0]).toBe('asset:///v/launch-demo.mov');
    expect(hook.result.current.items[0].video?.stage).toEqual({ kind: 'frames', done: 4, of: 12 });
    expect(videoHoldsSend(hook.result.current.items)).toBe(true);
    await act(async () => {
      finish({ duration: 42, width: 1920, height: 1080, frames: [new Blob(['f'])] });
      await Promise.resolve();
    });
    expect(hook.result.current.items[0].video).toMatchObject({
      duration: 42,
      posterUrl: 'blob:poster',
      stage: { kind: 'ready' },
    });
    expect(videoHoldsSend(hook.result.current.items)).toBe(false);
  });

  it('over 200 MB stops at once: no frames taken, and it never sends', async () => {
    const { hook } = await pick(MAX_VIDEO_BYTES + 1);
    expect(takeFrames).not.toHaveBeenCalled();
    expect(hook.result.current.items[0].video?.stage).toEqual({ kind: 'failed', why: 'tooBig' });
    expect(videoHoldsSend(hook.result.current.items)).toBe(true);
  });

  it('over ten minutes is too big once its length is known', async () => {
    vi.mocked(takeFrames).mockResolvedValue({ duration: 601, width: 1, height: 1, frames: [] });
    const { hook } = await pick(38 * MB);
    await waitFor(() =>
      expect(hook.result.current.items[0].video?.stage).toEqual({ kind: 'failed', why: 'tooBig' })
    );
  });

  it("one the webview can't read says so", async () => {
    vi.mocked(takeFrames).mockRejectedValue(new VideoReadError());
    const { hook } = await pick(6 * MB, 'clip-export.mov');
    await waitFor(() =>
      expect(hook.result.current.items[0].video?.stage).toEqual({ kind: 'failed', why: 'cantRead' })
    );
  });

  it('takes one video per message', async () => {
    vi.mocked(takeFrames).mockResolvedValue({ duration: 42, width: 1, height: 1, frames: [] });
    const { hook, errors } = await pick(38 * MB);
    vi.mocked(inspectFiles).mockResolvedValueOnce([
      { path: '/v/b.mp4', name: 'b.mp4', mime: 'video/mp4', size: MB },
    ]);
    await act(() => hook.result.current.addPaths(['/v/b.mp4']));
    expect(hook.result.current.items).toHaveLength(1);
    expect(errors).toEqual(['You can send one video at a time.']);
  });

  it('removing it stops its frames', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(takeFrames).mockImplementation((_u, o) => {
      signal = o?.signal;
      return new Promise(() => {});
    });
    const { hook } = await pick(38 * MB);
    act(() => hook.result.current.remove(hook.result.current.items[0].id));
    expect(signal?.aborted).toBe(true);
    expect(hook.result.current.items).toHaveLength(0);
  });
});

describe('sending a video', () => {
  const frame = (t: string) => new Blob([t], { type: 'image/jpeg' });
  const staged = (over: Partial<VideoDraft> = {}): DraftAttachment => ({
    id: 'v',
    name: 'launch-demo.mov',
    mime: 'video/quicktime',
    size: 38 * MB,
    path: '/v/launch-demo.mov',
    video: {
      url: 'asset://x',
      duration: 42.04,
      frames: [frame('a'), frame('b')],
      stage: { kind: 'ready' },
      ...over,
    },
  });

  it('goes as the video with its length in ms, then its frames in time order, each a frame', async () => {
    const out = await toOutgoing([
      staged(),
      { id: 'f', name: 'notes.md', mime: 'text/markdown', size: 1, path: '/n.md' },
    ]);
    expect(out).toEqual([
      { name: 'launch-demo.mov', path: '/v/launch-demo.mov', role: 'video', durationMs: 42040 },
      { name: 'frame-01.jpg', data: btoa('a'), role: 'frame' },
      { name: 'frame-02.jpg', data: btoa('b'), role: 'frame' },
      { name: 'notes.md', path: '/n.md' },
    ]);
  });

  it('with no pictures from the decoder, goes as the file alone; never more than 16 frames', async () => {
    expect(await toOutgoing([staged({ frames: [] })])).toHaveLength(1);
    const many = await toOutgoing([
      staged({ frames: Array.from({ length: 20 }, (_, i) => frame(String(i))) }),
    ]);
    expect(many.filter((a) => a.role === 'frame')).toHaveLength(16);
  });

  it('a webm with no length the webview could read goes without one (the Mac refuses it as unreadable)', async () => {
    const [video] = await toOutgoing([staged({ duration: undefined })]);
    expect(video).not.toHaveProperty('durationMs');
  });

  it('a full Mac marks the video so its tile says so, and Try again makes it ready', () => {
    const [v] = markMacFull([staged()]);
    expect(v.video?.stage).toEqual({ kind: 'failed', why: 'macFull' });
    expect(videoHoldsSend([v])).toBe(true);
    expect(videoHoldsSend([staged()])).toBe(false);
    expect(videoHoldsSend([staged({ stage: { kind: 'frames', done: 3, of: 12 } })])).toBe(true);
  });

  it("the Mac's sentence is the one the tile shows, and it's never filed as a bug", () => {
    expect(videoWords.macFull).toBe(VIDEO_MAC_FULL);
    expect(isExpectedMessage(VIDEO_MAC_FULL)).toBe(true);
  });
});
