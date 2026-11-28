import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { AgentBlocks } from './AgentBlocks';
import { BlockReplyContext, type BlockReply } from './blockReply';
import { NOT_NOW_LINE } from './BlockChoices';
import type { Agent } from '../../../lib/agents';
import type { Block } from '../../../../packages/companion-protocol/src/blocks';

// Not the Chief's own chat: there a single question is the choice card
// (BlockChiefChoice.test.tsx). Elsewhere the list card keeps these.
const chief = { id: 'chief', name: 'Chief of Staff', isMain: false } as Agent;

/** A queued decision as the Mac posts it (`decisions::message_args`). */
const decision: Block = {
  kind: 'choices',
  summary: '',
  question: 'Where should the staging site live?',
  owner: 'nb',
  ownerName: 'Native Builder',
  decision: 'd1',
  options: [
    {
      label: 'Vercel',
      reply: 'Vercel',
      description: 'Example: each push gives you a preview link on your phone.',
      why: 'Native App already runs there.',
      recommended: true,
    },
    {
      label: 'Netlify',
      reply: 'Netlify',
      description: 'Example: works, but needs a second login.',
    },
  ],
};

function draw(block: Block, reply: Partial<BlockReply> = {}) {
  const value: BlockReply = { send: vi.fn(), stage: vi.fn(), answerOf: () => null, ...reply };
  render(
    <BlockReplyContext.Provider value={value}>
      <AgentBlocks messageId="card1" agent={chief} set={{ v: 1, items: [block] }} />
    </BlockReplyContext.Provider>
  );
  return value;
}

afterEach(() => {
  cleanup();
  clearMocks();
});

describe('A question for another agent, outside the Chief’s own chat', () => {
  it('says who it is for, marks the Chief’s pick and says why', () => {
    draw(decision);
    expect(screen.getByText('Chief · for Native Builder')).toBeTruthy();
    expect(screen.getByText('Chief’s pick')).toBeTruthy();
    expect(screen.queryByText('Recommended')).toBeNull();
    expect(screen.getByText('Why: Native App already runs there.')).toBeTruthy();
    expect(screen.getByText(NOT_NOW_LINE)).toBeTruthy();
  });

  it('sends a pick as the user’s words, on this card', () => {
    const reply = draw(decision);
    fireEvent.click(screen.getByRole('button', { name: /Vercel/ }));
    expect(reply.send).toHaveBeenCalledWith('Vercel', 'chief', 'card1');
  });

  it('Not now parks it on the Mac and sends nothing', async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      return true;
    });
    const reply = draw(decision);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.getByText('Parked')).toBeTruthy());
    expect(calls).toEqual([
      { cmd: 'agents_decision_later', args: { agentId: 'chief', card: 'card1' } },
    ]);
    expect(reply.send).not.toHaveBeenCalled();
    expect(reply.stage).not.toHaveBeenCalled();
  });

  it('a plain choice keeps Recommended and has no Not now', () => {
    draw({ ...decision, owner: undefined, ownerName: undefined, decision: undefined });
    expect(screen.getByText('Recommended')).toBeTruthy();
    expect(screen.queryByText(/Chief · for/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });
});
