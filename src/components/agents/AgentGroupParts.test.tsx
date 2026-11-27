/**
 * A folded folder never hides an approval: its label says how many of its
 * agents wait on you (the phone's folded labels say it alike).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../../lib/agents';
import type { AgentSection } from '../../lib/agentGroups';
import { AgentGroupSection } from './AgentGroupParts';

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, name: id, status: { state: 'idle' }, pendingApprovals: 0, ...over }) as Agent;

const section = (agents: Agent[]): AgentSection =>
  ({ key: 'group:g1', title: 'Website', groupId: 'g1', agents }) as AgentSection;

function shown(agents: Agent[], collapsed: boolean) {
  return render(
    <AgentGroupSection section={section(agents)} collapsed={collapsed} droppable={false}>
      <span>rows</span>
    </AgentGroupSection>
  );
}

describe('a folded folder', () => {
  it('says how many of its agents need you', () => {
    shown(
      [agent('Acme', { pendingApprovals: 1 }), agent('QA', { pendingApprovals: 2 }), agent('Ok')],
      true
    );
    expect(screen.getByText('2 need you')).toBeTruthy();
    expect(screen.queryByText('rows')).toBeNull();
  });

  it('says it in the singular for one', () => {
    shown([agent('Acme', { status: { state: 'waiting' } as Agent['status'] })], true);
    expect(screen.getByText('1 needs you')).toBeTruthy();
  });

  it('says nothing while it is open, or when nobody waits', () => {
    const { unmount } = shown([agent('Acme', { pendingApprovals: 1 })], false);
    expect(screen.queryByText(/need/)).toBeNull();
    unmount();
    shown([agent('Acme')], true);
    expect(screen.queryByText(/need/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Website/ }));
  });
});
