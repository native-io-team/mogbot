import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '../../lib/agents';

const store = vi.hoisted(() => ({
  agents: [] as unknown[],
  listener: null as null | (() => void),
}));

vi.mock('../../lib/agentsStore', () => ({
  getAgentsSnapshot: () => ({ agents: store.agents }),
  subscribeAgents: (listener: () => void) => {
    store.listener = listener;
    return () => {
      store.listener = null;
    };
  },
}));

import { AgentCornerNotice } from './AgentCornerNotice';
import { setAgentOnScreen } from '../../lib/agentOnScreen';

const ada = (state: 'idle' | 'working') =>
  ({
    id: 'ada',
    name: 'Ada',
    hidden: false,
    pendingApprovals: 0,
    status: { state, activity: null, since: null },
  }) as unknown as Agent;

/** Put the store in a new state and tell the component, as the real store does. */
function update(agents: unknown[]) {
  store.agents = agents;
  act(() => store.listener?.());
}

describe('AgentCornerNotice', () => {
  beforeEach(() => {
    store.agents = [];
    setAgentOnScreen(null);
  });

  it('says when an agent finishes, and dismisses', () => {
    store.agents = [ada('working')];
    render(<AgentCornerNotice />);
    expect(screen.queryByRole('status')).toBeNull();

    update([ada('idle')]);
    expect(screen.getByRole('status').textContent).toContain('Ada finished');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stays quiet while that conversation is on screen', () => {
    store.agents = [ada('working')];
    render(<AgentCornerNotice />);
    setAgentOnScreen('ada');
    update([ada('idle')]);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
