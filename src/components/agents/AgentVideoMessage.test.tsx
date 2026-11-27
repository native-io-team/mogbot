/**
 * A sent video (#101, state 4): its poster, play and length, in your bubble
 * above your words; its frames are the agent's and never show as files.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import type { Attachment } from '../../lib/agents';
import { AgentVideoMessage } from './AgentVideoMessage';
import { MessageAttachments } from './AgentAttachments';

const agent = { id: 'a', home: '/home' };
const frame = (n: number): Attachment => ({
  name: `frame-${n}.jpg`,
  path: `attachments/m/frame-${n}.jpg`,
  mime: 'image/jpeg',
  size: 1,
  role: 'frame',
});
const video: Attachment = {
  name: 'launch-demo.mov',
  path: 'attachments/m/launch-demo.mov',
  mime: 'video/quicktime',
  size: 38 << 20,
  role: 'video',
  durationMs: 42_000,
  frames: ['attachments/m/frame-1.jpg', 'attachments/m/frame-2.jpg'],
};

describe('a sent video', () => {
  it('shows its first frame, a play control and its length; Play plays it here', () => {
    const { container } = render(
      <AgentVideoMessage agent={agent} video={video} onOpen={vi.fn()} />
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/home/attachments/m/frame-1.jpg'
    );
    expect(screen.getByText('0:42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Play launch-demo.mov, 0:42' }));
    const player = container.querySelector('video');
    expect(player?.getAttribute('src')).toContain('/home/attachments/m/launch-demo.mov');
    expect(player?.hasAttribute('controls')).toBe(true);
  });

  it("one this webview can't play says so, with Open", () => {
    const onOpen = vi.fn();
    const { container } = render(<AgentVideoMessage agent={agent} video={video} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: /^Play/ }));
    fireEvent.error(container.querySelector('video') as HTMLVideoElement);
    expect(screen.getByText("This video can't play here.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('with no frames (sent as a file only) still has play and length, on a dark frame', () => {
    const { container } = render(
      <AgentVideoMessage agent={agent} video={{ ...video, frames: [] }} onOpen={vi.fn()} />
    );
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Play launch-demo.mov, 0:42' })).toBeTruthy();
  });

  it("on a message's attachments line: the video, never its frames as files or pictures", () => {
    const { container } = render(
      <MessageAttachments
        agent={{ id: 'a', home: '/home' } as never}
        attachments={[video, frame(1), frame(2)]}
      />
    );
    expect(container.querySelectorAll('.agent-video-message')).toHaveLength(1);
    expect(
      container.querySelectorAll('.agent-attachments__image, .agent-attachment-chip')
    ).toHaveLength(0);
    expect(screen.queryByText('frame-1.jpg')).toBeNull();
  });
});
