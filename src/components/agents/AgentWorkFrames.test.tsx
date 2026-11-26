/**
 * What it did, when the agent looked at a video you sent (#101, state 9):
 * its frames read in a row are one line, "Looked at 12 frames of a 0:42
 * video", with the frames as a strip; anything else stays as it was.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { AgentBubble } from './AgentChatItems';
import { VideoSentContext, videoSentBefore } from './videoSent';
import { foldFrameReads } from '../../lib/videoAttachment';
import type { Agent, AgentMessage, Attachment, TurnWork, WorkStep } from '../../lib/agents';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

const agent = { id: 'acme', name: 'Acme', home: '/h/acme', status: { state: 'idle' } } as Agent;
const T = 1_000_000;
const frameRead = (n: number): WorkStep => ({
  at: T + 1000 + n,
  kind: 'read',
  label: `Read frame-${String(n).padStart(2, '0')}.jpg`,
});
const FRAMES = Array.from(
  { length: 12 },
  (_, i) => `attachments/m1/frame-${String(i + 1).padStart(2, '0')}.jpg`
);
const video: Attachment = {
  name: 'launch-demo.mov',
  path: 'attachments/m1/launch-demo.mov',
  mime: 'video/quicktime',
  size: 38 << 20,
  role: 'video',
  durationMs: 42_000,
  frames: FRAMES,
};
const steps: WorkStep[] = [
  { at: T, kind: 'read', label: 'Read notes.md' },
  ...Array.from({ length: 12 }, (_, i) => frameRead(i + 1)),
  { at: T + 90_000, kind: 'edit', label: 'Edited cut.sh' },
];
const work: TurnWork = {
  startedAt: T,
  endedAt: T + 120_000,
  stepCount: steps.length,
  fileCount: 0,
  steps,
};
const reply: AgentMessage = {
  id: 'r1',
  agentId: 'acme',
  ts: T + 120_000,
  kind: 'agent',
  text: 'Cut.',
  work,
};

describe('a video looked at, in What it did', () => {
  it('is one line naming the frames and the length, with the frames as a strip', () => {
    const { container } = render(
      <VideoSentContext.Provider value={(at) => (at >= T ? video : undefined)}>
        <AgentBubble message={reply} agent={agent} />
      </VideoSentContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([
      'Read notes.md0:00',
      'Looked at 12 frames of a 0:42 video0:01',
      'Edited cut.sh1:30',
    ]);
    const strip = [...container.querySelectorAll('.agent-work__frames img')].map((i) =>
      i.getAttribute('src')
    );
    expect(strip).toHaveLength(12);
    expect(strip[0]).toBe('asset:///h/acme/attachments/m1/frame-01.jpg');
  });

  it("a step after the frames still reads its own exact command (its place in the turn, not the list's)", async () => {
    const asked: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd === 'agents_step_exact') asked.push(args);
      return 'bash cut.sh';
    });
    const kept = {
      ...work,
      steps: steps.map((s, i) =>
        i === 13 ? ({ ...s, kind: 'command', label: 'Ran cut.sh', hasExact: true } as WorkStep) : s
      ),
    };
    render(<AgentBubble message={{ ...reply, work: kept }} agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Ran cut\.sh.*Show exact command$/ }));
    expect(await screen.findByText('bash cut.sh')).toBeTruthy();
    expect(asked).toEqual([{ agentId: 'acme', messageId: 'r1', step: 13 }]);
    clearMocks();
  });

  it('without the video in this chat, still one line, with no strip', () => {
    const { container } = render(<AgentBubble message={reply} agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByText('Looked at 12 frames of a video')).toBeTruthy();
    expect(container.querySelector('.agent-work__frames')).toBeNull();
  });
});

describe('folding frame reads', () => {
  it('folds two or more in a row, leaves one alone, and keeps each step its index', () => {
    const one = [steps[0], frameRead(1), steps[13]];
    expect(foldFrameReads(one).map((r) => ('frames' in r ? 'F' : r.index))).toEqual([0, 1, 2]);
    const folded = foldFrameReads(steps);
    expect(folded.map((r) => ('frames' in r ? `F${r.frames.length}@${r.index}` : r.index))).toEqual(
      [0, 'F12@1', 13]
    );
  });

  it('takes only a read of a frame, by its own words', () => {
    const like = (label: string): WorkStep[] => [
      { at: 1, kind: 'read', label },
      { at: 2, kind: 'read', label },
    ];
    for (const label of [
      'Read frame-1.jpg',
      'Read my frame-03.jpg',
      'Read frame-03.gif',
      'Read keyframe-03.jpg',
    ])
      expect(
        foldFrameReads(like(label)).every((r) => 'step' in r),
        label
      ).toBe(true);
    const edits: WorkStep[] = [
      { at: 1, kind: 'edit', label: 'Read frame-01.jpg' },
      { at: 2, kind: 'edit', label: 'Read frame-02.jpg' },
    ];
    expect(foldFrameReads(edits).every((r) => 'step' in r)).toBe(true);
  });
});

describe('the video a turn was given', () => {
  const m = (ts: number, kind: string, attachments?: Attachment[]) => ({ ts, kind, attachments });
  it('is the latest you sent at or before the turn, never one sent after or by someone else', () => {
    const older = { ...video, name: 'old.mov' };
    const list = [
      m(1, 'user', [older]),
      m(5, 'user', [video]),
      m(6, 'agent', [{ ...video, name: 'agent.mov' }]),
      m(9, 'user', [{ ...video, name: 'later.mov' }]),
    ];
    expect(videoSentBefore(list, 7)?.name).toBe('launch-demo.mov');
    expect(videoSentBefore(list, 3)?.name).toBe('old.mov');
    expect(videoSentBefore(list, 0)).toBeUndefined();
    expect(videoSentBefore(undefined, 9)).toBeUndefined();
  });
});
