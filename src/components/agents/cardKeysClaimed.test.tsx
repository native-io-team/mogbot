// A key an approval card owns (A and D) is the card's,
// even before Allow arms: left unhandled, the same letter also opened the agent
// whose key it is (useAgentKeyShortcuts skips only a handled press).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { ApprovalCard } from './AgentChatItems';
import type { AgentMessage } from '../../lib/agents';

vi.mock('../../lib/agents', async (orig) => ({
  ...(await orig<typeof import('../../lib/agents')>()),
  answerApproval: vi.fn(() => Promise.resolve()),
}));

const card = (): AgentMessage => ({
  id: 'm1',
  agentId: 'acme',
  ts: 1,
  kind: 'approval',
  text: '',
  approval: {
    requestId: 'req1',
    tool: 'Bash',
    title: 'Run a command',
    input: { command: 'npm test' },
    detail: 'npm test',
    status: 'pending',
  },
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a card key never also reaches the agent keys', () => {
  it('chat card: A before it arms is held, not passed on', () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    render(<ApprovalCard message={card()} agentName="Acme" paused={false} onAnswer={onAnswer} />);
    const row = document.querySelector<HTMLElement>('[data-keys]')!;
    row.focus();
    // fireEvent returns false when the press was claimed (preventDefault).
    expect(fireEvent.keyDown(row, { key: 'a' })).toBe(false);
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
