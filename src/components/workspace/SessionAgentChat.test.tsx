import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { Agent } from '../../lib/agents';
import { SessionAgentChat } from './SessionAgentChat';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ToastContext')>()),
  useOptionalToast: () => ({ showToast }),
}));
// The chat itself is AgentChat's business; this is about the project lookup above it.
vi.mock('../agents/AgentChat', () => ({ AgentChat: () => null }));
const site = { id: 'site', name: 'Acme Site', isMain: false } as unknown as Agent;
vi.mock('../../lib/agentsStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/agentsStore')>()),
  useAgentsList: () => [site],
  readChat: () => undefined,
}));

const GONE = "That project isn't in your projects.";

async function open(lookup: unknown) {
  mockIPC((cmd) => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejected command is a plain CommandError object
    if (cmd === 'agents_conversation_for_project') return Promise.reject(lookup);
    return null;
  });
  showToast.mockClear();
  render(<SessionAgentChat agentId="site" projectPath="/u/ShipStudio/acme" onGone={() => {}} />);
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

afterEach(() => clearMocks());

describe('issue #98: the Session panel’s project lookup', () => {
  it('a project that is no longer in your projects toasts as expected, never as a bug', async () => {
    await open({ type: 'Other', message: GONE, expected: true });
    expect(showToast).toHaveBeenCalledWith(GONE, 'error', undefined, { expected: true });
  });

  it('a real failure of the lookup is still reported', async () => {
    await open({ type: 'Other', message: 'registry unreadable' });
    expect(showToast).toHaveBeenCalledWith('registry unreadable', 'error', undefined, {
      expected: false,
    });
  });
});
