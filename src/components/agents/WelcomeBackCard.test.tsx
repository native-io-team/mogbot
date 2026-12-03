/**
 * The welcome-back card tells the chat whether it drew anything: the
 * requests bar stands down only then, so an empty queue never hides it.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Agent, AgentMessage } from '../../lib/agents';
import type { CatchItem } from '../../lib/catchUpDesk';
import { WelcomeBackCard } from './WelcomeBackCard';
import chatSrc from './AgentChat.tsx?raw';

const state = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../../lib/agentsStore', () => ({ useAgentsSelector: () => [] }));
vi.mock('./AgentsTeamView', () => ({ useRecentLines: () => [], useRoomCards: () => [] }));
vi.mock('../../lib/agents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/agents')>()),
  summarizeTeam: () => ({ needsYou: [] }),
}));
vi.mock('../../lib/catchUpDesk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/catchUpDesk')>()),
  withRoomCards: () => [],
  catchItems: () => state.items,
}));

const ask = (who: string, title: string): CatchItem => ({
  key: `${who}-1`,
  agent: { id: who.toLowerCase(), name: who } as Agent,
  message: {
    id: 'm1',
    agentId: who.toLowerCase(),
    ts: 1,
    kind: 'approval',
    text: title,
    approval: { status: 'pending', title },
  } as AgentMessage,
  ts: 1,
});

const draw = (lineId: string) => {
  const onShowing = vi.fn();
  const view = render(
    <WelcomeBackCard lineId={lineId} onShowing={onShowing} onReview={vi.fn()} onLater={vi.fn()} />
  );
  return { onShowing, view };
};

describe('WelcomeBackCard', () => {
  it('draws nothing and says so when nothing waits (the requests bar stays)', () => {
    state.items = [];
    const { onShowing } = draw('w-empty');
    expect(screen.queryByTestId('welcome-back-card')).toBeNull();
    expect(onShowing).toHaveBeenCalledWith(false);
    expect(onShowing).not.toHaveBeenCalledWith(true);
  });

  it('says it is showing when something waits, and stops saying so when it goes', () => {
    state.items = [ask('Scout', 'Post the launch thread on X')];
    const { onShowing, view } = draw('w-one');
    expect(screen.getByTestId('welcome-back-card')).toBeTruthy();
    expect(onShowing).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(onShowing).toHaveBeenLastCalledWith(false);
  });

  it('the chat hides the requests bar only while the card shows', () => {
    const src = chatSrc;
    expect(src).toContain('onShowing={setWelcomeShowing}');
    expect(src).toContain('!(welcomeOpen && welcomeShowing)');
    expect(src).not.toContain('engineReady && !welcomeOpen &&');
  });
});
