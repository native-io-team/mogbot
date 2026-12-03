/**
 * Presence, direction B frame 2: an agent's Tasks panel shows the screen work
 * it queued for when the user steps away ("Waiting for you to step away") and
 * how many of its messages are held for the welcome back ("Held for you · N").
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { AgentTasksPanel, TASK_COPY } from './AgentTasksPanel';
import { heldTitle } from '../../lib/deskStatus';

afterEach(() => {
  cleanup();
  clearMocks();
});

function mac(waiting: unknown) {
  mockIPC((cmd, args) => {
    if (cmd === 'agents_task_board') return [];
    if (cmd === 'agents_away_waiting') {
      expect((args as { agentId: string }).agentId).toBe('lead');
      return waiting;
    }
    if (cmd.startsWith('plugin:event')) return 1;
    throw new Error(`unmocked ${cmd}`);
  });
}

describe('Tasks panel: work waiting on the desk status', () => {
  it('shows queued screen work with its chip, and the held count', async () => {
    mac({ queued: [{ agentId: 'lead', what: 'Send 12 intros to Acme', at: 1 }], held: 4 });
    render(<AgentTasksPanel agentId="lead" onClose={() => {}} />);
    expect(await screen.findByText('Send 12 intros to Acme')).toBeTruthy();
    expect(screen.getByText(TASK_COPY.awayChip)).toBeTruthy();
    expect(screen.getByText(TASK_COPY.awaySub)).toBeTruthy();
    expect(screen.getByText('Held for you · 4 messages')).toBeTruthy();
    expect(screen.getByText(TASK_COPY.heldSub)).toBeTruthy();
    // Something waits, so the empty line doesn't show.
    expect(screen.queryByText(TASK_COPY.empty)).toBeNull();
  });

  it('shows neither row when nothing waits', async () => {
    mac({ queued: [], held: 0 });
    render(<AgentTasksPanel agentId="lead" onClose={() => {}} />);
    expect(await screen.findByText(TASK_COPY.empty)).toBeTruthy();
    expect(screen.queryByText(TASK_COPY.awayChip)).toBeNull();
    expect(screen.queryByText(/Held for you/)).toBeNull();
  });

  it('says one message, not one messages', () => {
    expect(heldTitle(1)).toBe('Held for you · 1 message');
    expect(heldTitle(4)).toBe('Held for you · 4 messages');
  });
});
