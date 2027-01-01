/**
 * The ⌄ panel's model view: what the next turn runs on, and the way to the
 * editor for the one thing the menu can't change, the engine.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { Agent } from '../../lib/agents';

vi.mock('../../contexts/ToastContext', () => ({
  useOptionalToast: () => ({ showToast: vi.fn() }),
}));

import { AgentHeaderPanel } from './AgentHeaderPanel';

const finance = {
  id: 'a1',
  name: 'Finance',
  engine: 'claude',
  model: 'opus',
  status: { state: 'idle' },
} as Agent;

describe('the ⌄ panel’s model view', () => {
  it('“Next turn” names the saved choice, and “Change engine…” opens the editor', () => {
    const onEdit = vi.fn();
    const onOpenChange = vi.fn();
    mockIPC(() => null, { shouldMockEvents: true });
    render(
      <AgentHeaderPanel
        agent={finance}
        viewing="first"
        open
        onOpenChange={onOpenChange}
        onEdit={onEdit}
        onEditMemory={vi.fn()}
        onAllTasks={vi.fn()}
        onReview={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText(/^Next turn: Claude Code · /));
    fireEvent.click(screen.getByText('Change engine…'));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
