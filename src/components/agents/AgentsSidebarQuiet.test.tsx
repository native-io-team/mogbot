/**
 * On open, waiting agents don't all glow: the list's keys never wear the
 * amber Needs-your-OK state; each waiting row keeps its quiet amber dot and
 * the "Needs you · N" row says how many (task c2758806, from the Auditor).
 */
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '../../lib/agents';
import { agentKeyState, agentListKeyState } from '../../lib/agents';
import { AgentsSidebar } from './AgentsSidebar';

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({
    id,
    name: id,
    color: 'teal',
    shape: 0,
    createdAt: 0,
    lastActivityAt: 0,
    unread: 0,
    status: { state: 'idle' },
    pendingApprovals: 0,
    ...over,
  }) as Agent;

describe('the agent list on open', () => {
  it('shows no amber key glow, one dot per waiting row', () => {
    const agents = [
      agent('Chief', { isMain: true, pendingApprovals: 2 }),
      agent('Writer', { pendingApprovals: 1 }),
      agent('Quiet'),
    ];
    const { container } = render(
      <AgentsSidebar
        agents={agents}
        selectedId={null}
        showHidden={false}
        onToggleShowHidden={vi.fn()}
        onSelect={vi.fn()}
        query=""
        onOpenHit={vi.fn()}
        onOpenAgent={vi.fn()}
        onNew={vi.fn()}
        searchRef={{ current: null }}
        rooms={[]}
        actions={{} as never}
        roomActions={{} as never}
      />
    );
    const keys = container.querySelectorAll('.agents-list .agent-key, [data-agent-id]');
    expect(keys.length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.agent-key[data-state="needsOk"]')).toHaveLength(0);
    expect(container.querySelectorAll('.agents-list__rail-needs')).toHaveLength(2);
  });

  it('keeps working and paused, drops only the amber', () => {
    const waiting = agent('W', { pendingApprovals: 1 });
    expect(agentKeyState(waiting)).toBe('needsOk');
    expect(agentListKeyState(waiting)).not.toBe('needsOk');
    const working = agent('B', { status: { state: 'working' } as Agent['status'] });
    expect(agentListKeyState(working)).toBe(agentKeyState(working));
  });
});
