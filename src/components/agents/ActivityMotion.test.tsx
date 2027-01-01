/**
 * The panel's motion, as far as a test can hold it (launch/panel-motion.md's
 * acceptance pass): an answer acts once however often it is pressed, the
 * next card comes without any animation ever reporting its end, focus goes
 * to the heading and never to an answer, a failure keeps the card, and
 * closing gives focus back exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { Agent, AgentMessage } from '../../lib/agents';
import type { PanelItem } from '../../lib/teamPanel';
import { MOTION_DURATION } from '../../../packages/companion-protocol/src/motion';

const motion = vi.hoisted(() => ({ animate: true, reduced: false }));
vi.mock('../../lib/motion', async (original) => ({
  ...(await original<typeof import('../../lib/motion')>()),
  canAnimateExit: () => motion.animate,
  prefersReducedMotion: () => motion.reduced,
}));

import { ActivityNeeds } from './ActivityNeeds';
import { ACTIVITY_HOME, useActivityPanel } from './AgentActivity';
import { usePresence } from './useAgentMotion';

const NOW = Date.now();
const QA = {
  id: 'qa',
  name: 'QA',
  home: '/h/qa',
  status: { state: 'idle' },
} as unknown as Agent;

const item = (id: string, title: string): PanelItem => {
  const card = { id: `res-${id}`, version: 1, title, summary: '' };
  return {
    kind: 'result',
    key: id,
    agent: QA,
    message: { id, agentId: 'qa', kind: 'agent', text: '', ts: NOW, result: card } as AgentMessage,
    card,
    ts: NOW,
    text: `${title}, ready to review`,
  } as PanelItem;
};
const FIRST = item('a', 'Checkout report');
const SECOND = item('b', 'Pricing pages compared');

let reviewed: string[] = [];
let refuse: string | null = null;
const gone = vi.fn();

function Needs({ items }: { items: PanelItem[] }) {
  return <ActivityNeeds items={items} team now={NOW} onGone={gone} />;
}
const looksGood = () => screen.getByRole('button', { name: /Looks good/ });
const card = () => document.querySelector<HTMLElement>('[data-open-card]')!;
/** Let the command's promise settle, without moving any timer. */
const answered = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  vi.useFakeTimers();
  motion.animate = true;
  motion.reduced = false;
  reviewed = [];
  refuse = null;
  gone.mockClear();
  mockIPC((cmd, payload) => {
    if (cmd !== 'agents_result_reviewed') return null;
    if (refuse) throw new Error(refuse);
    reviewed.push(String((payload as { resultId: string }).resultId));
    return null;
  });
});
afterEach(() => {
  cleanup();
  clearMocks();
  vi.useRealTimers();
});

describe('a card answered', () => {
  it('acts once however often it is pressed, and the card can’t be pressed while it leaves', async () => {
    render(<Needs items={[FIRST, SECOND]} />);
    fireEvent.click(looksGood());
    fireEvent.click(looksGood());
    await answered();
    expect(reviewed).toEqual(['res-a']);
    // Leaving: still the same card, inert, and not gone from the list yet.
    expect(card().hasAttribute('data-leaving')).toBe(true);
    expect(card().hasAttribute('inert')).toBe(true);
    expect(gone).not.toHaveBeenCalled();
    fireEvent.click(looksGood());
    await answered();
    expect(reviewed).toEqual(['res-a']);
    // The exit's length, and no animation or transition ever reports an end.
    act(() => void vi.advanceTimersByTime(MOTION_DURATION.exitQuick));
    expect(gone).toHaveBeenCalledTimes(1);
    expect(gone).toHaveBeenCalledWith('a');
  });

  it('is immediate where nothing can animate, or under Reduce Motion: no timer at all', async () => {
    motion.animate = false;
    render(<Needs items={[FIRST, SECOND]} />);
    fireEvent.click(looksGood());
    await answered();
    expect(gone).toHaveBeenCalledTimes(1);
    expect(card().hasAttribute('data-leaving')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('puts focus on the section’s heading, never on the next answer, and says it once', async () => {
    const view = render(<Needs items={[FIRST, SECOND]} />);
    looksGood().focus();
    fireEvent.click(looksGood());
    await answered();
    act(() => void vi.advanceTimersByTime(MOTION_DURATION.exitQuick));
    view.rerender(<Needs items={[SECOND]} />);
    expect(card().textContent).toContain('Pricing pages compared');
    // The next card came up after an answer: it is marked to rise in.
    expect(card().hasAttribute('data-swapped')).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('.activity-h'));
    expect(document.activeElement?.tagName).not.toBe('BUTTON');
    const status = screen.getAllByRole('status').map((s) => s.textContent);
    expect(status).toEqual(['Answered. Next: Pricing pages compared, ready to review']);
  });

  it('leaves focus alone when it was somewhere else (the message box)', async () => {
    const view = render(
      <>
        <textarea aria-label="Message" />
        <Needs items={[FIRST, SECOND]} />
      </>
    );
    const box = screen.getByLabelText('Message');
    box.focus();
    fireEvent.click(looksGood());
    await answered();
    act(() => void vi.advanceTimersByTime(MOTION_DURATION.exitQuick));
    view.rerender(
      <>
        <textarea aria-label="Message" />
        <Needs items={[SECOND]} />
      </>
    );
    expect(document.activeElement).toBe(box);
  });

  it('a failure keeps the card as it was and says why in it', async () => {
    refuse = 'That result is no longer in this chat';
    render(<Needs items={[FIRST, SECOND]} />);
    fireEvent.click(looksGood());
    await answered();
    expect(gone).not.toHaveBeenCalled();
    expect(card().hasAttribute('data-leaving')).toBe(false);
    expect(card().textContent).toContain('Checkout report');
    expect(screen.getByRole('alert').textContent).toContain('no longer in this chat');
    // And it can be tried again.
    refuse = null;
    fireEvent.click(looksGood());
    await answered();
    expect(reviewed).toEqual(['res-a']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the card the panel opened on is not marked to animate in', () => {
    render(<Needs items={[FIRST, SECOND]} />);
    expect(card().hasAttribute('data-swapped')).toBe(false);
    expect(document.querySelector('.activity-row[data-arrived]')).toBeNull();
  });
});

describe('the panel opening and closing', () => {
  it('goes without its exit ever reporting an end', () => {
    const { result, rerender } = renderHook(({ on }) => usePresence(on), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    expect(result.current).toMatchObject({ mounted: true, leaving: true });
    act(() => void vi.advanceTimersByTime(3 * MOTION_DURATION.exitScreen));
    expect(result.current.mounted).toBe(false);
  });

  it('closed and opened again mid-way, it is simply there: one panel, not leaving', () => {
    const { result, rerender } = renderHook(({ on }) => usePresence(on), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    rerender({ on: true });
    expect(result.current).toMatchObject({ mounted: true, leaving: false });
    // The exit's backstop is cancelled with it: it never takes the panel away later.
    act(() => void vi.advanceTimersByTime(3 * MOTION_DURATION.exitScreen));
    expect(result.current.mounted).toBe(true);
  });

  it('is immediate under Reduce Motion', () => {
    motion.reduced = true;
    const { result, rerender } = renderHook(({ on }) => usePresence(on), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    expect(result.current.mounted).toBe(false);
  });

  it('gives focus back to what opened it exactly once, and leaves it alone when it opened itself', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const focus = vi.spyOn(opener, 'focus');
    const { result } = renderHook(() => useActivityPanel('chat'));
    act(() => result.current.api.toggle(ACTIVITY_HOME));
    act(() => result.current.close());
    act(() => result.current.close());
    expect(focus).toHaveBeenCalledTimes(1);
    expect(result.current.target).toBeNull();
    // Toggled twice in a row: open, then closed. One state, no second panel.
    act(() => result.current.api.toggle(ACTIVITY_HOME));
    act(() => result.current.api.toggle(ACTIVITY_HOME));
    expect(result.current.target).toBeNull();
    opener.remove();
  });
});
