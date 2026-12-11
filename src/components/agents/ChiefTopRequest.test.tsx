/**
 * The Chief's live review slot (designs/needs-you-one/spec.md): the one
 * request first in line, never a stack; "N more in Catch up" for the rest;
 * Open for a card that needs its own screen; the requests bar otherwise.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentMessage } from '../../lib/agents';

const top = vi.hoisted(() => ({
  value: { waitingOn: null as unknown, topCard: undefined as unknown },
  team: 0,
  answer: vi.fn(async () => {}),
}));
vi.mock('./useTopRequest', () => ({ useTopRequest: () => top.value }));
vi.mock('../../lib/agentsStore', async (orig) => ({
  ...(await orig<typeof import('../../lib/agentsStore')>()),
  useAgentsSelector: (pick: (s: unknown) => unknown) => {
    const out = pick({ agents: [], messages: {} });
    return typeof out === 'number' ? top.team : out;
  },
}));
vi.mock('../../lib/teamSetup', async (orig) => ({
  ...(await orig<typeof import('../../lib/teamSetup')>()),
  useTeamSetup: () => null,
}));
vi.mock('../../lib/agents', async (orig) => ({
  ...(await orig<typeof import('../../lib/agents')>()),
  answerApproval: top.answer,
}));

import { ChiefTopRequest } from './ChiefTopRequest';

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({
    id,
    name: id,
    color: 'teal',
    shape: 0,
    createdAt: 0,
    unread: 0,
    status: { state: 'waiting' },
    pendingApprovals: 1,
    ...over,
  }) as Agent;

const card = (id: string, over: Partial<NonNullable<AgentMessage['approval']>> = {}) =>
  ({
    id,
    kind: 'approval',
    text: '',
    at: 0,
    approval: {
      requestId: `r-${id}`,
      title: 'Send the weekly report to the team',
      detail: 'Mail.app · 3 recipients',
      status: 'pending',
      ...over,
    },
  }) as unknown as AgentMessage;

const chief = agent('Chief', {
  isMain: true,
  pendingApprovals: 0,
  status: { state: 'idle' } as Agent['status'],
});

function shown(props: Partial<Parameters<typeof ChiefTopRequest>[0]> = {}) {
  return render(
    <ChiefTopRequest
      agent={chief}
      shownRequestIds={new Set()}
      onOpenMessage={vi.fn()}
      onOpenCatchUp={vi.fn()}
      fallback={<div data-testid="bar">2 agents need your OK</div>}
      {...props}
    />
  );
}

describe('the Chief’s live review slot', () => {
  beforeEach(() => {
    top.answer.mockClear();
  });

  it('shows the one request first in line, named by its agent, with the rest in Catch up', () => {
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m1') };
    top.team = 3;
    const onOpenCatchUp = vi.fn();
    shown({ onOpenCatchUp });
    expect(screen.getByTestId('chief-top-request')).toBeInTheDocument();
    expect(screen.queryByTestId('bar')).toBeNull();
    expect(screen.getByText('Lead Gen asks')).toBeInTheDocument();
    expect(screen.getAllByText('Send the weekly report to the team').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '2 more in Catch up' }));
    expect(onOpenCatchUp).toHaveBeenCalled();
  });

  it('has no remainder line when it is the only one', () => {
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m1') };
    top.team = 1;
    shown();
    expect(screen.queryByText(/more in Catch up/)).toBeNull();
  });

  it('answers the asking agent’s own request', async () => {
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m1') };
    top.team = 1;
    shown();
    // The card arms a moment after it appears (useCardGuard), against a stray click.
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(screen.getByRole('button', { name: /^Allow/ }), { detail: 1 });
    await waitFor(() => expect(top.answer).toHaveBeenCalled());
    expect(top.answer.mock.calls[0].slice(0, 3)).toEqual(['Lead Gen', 'r-m1', true]);
  });

  it('after an answer here, the next request takes the slot and its source line takes focus', async () => {
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m1') };
    top.team = 2;
    const view = shown();
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(screen.getByRole('button', { name: /^Allow/ }), { detail: 1 });
    await waitFor(() => expect(top.answer).toHaveBeenCalled());
    // The store moves on: Lead Gen's card is answered, Mail's is first now.
    top.value = { waitingOn: agent('Mail'), topCard: card('m5', { title: 'Reply to Dana' }) };
    top.team = 1;
    view.rerender(
      <ChiefTopRequest
        agent={chief}
        shownRequestIds={new Set()}
        onOpenMessage={vi.fn()}
        onOpenCatchUp={vi.fn()}
        fallback={<div data-testid="bar">bar</div>}
      />
    );
    expect(screen.getByText('Mail asks')).toBeInTheDocument();
    expect(screen.queryByText('Lead Gen asks')).toBeNull();
    expect(document.activeElement).toHaveClass('agent-top-request__source');
  });

  it('when the request changes elsewhere, focus stays where it was', () => {
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m1') };
    top.team = 1;
    const view = shown();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    top.value = { waitingOn: agent('Mail'), topCard: card('m5') };
    view.rerender(
      <ChiefTopRequest
        agent={chief}
        shownRequestIds={new Set()}
        fallback={<div data-testid="bar">bar</div>}
      />
    );
    expect(screen.getByText('Mail asks')).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('offers Open, not answers, for a secret', () => {
    top.value = {
      waitingOn: agent('Slack Watch'),
      topCard: card('m2', { secret: { name: 'SLACK_TOKEN' } as never, title: 'Slack bot token' }),
    };
    top.team = 1;
    const onOpenMessage = vi.fn();
    shown({ onOpenMessage });
    expect(screen.queryByRole('button', { name: /^Allow/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Slack Watch asks: Slack bot token' }));
    expect(onOpenMessage).toHaveBeenCalledWith('Slack Watch', 'm2', 'first');
  });

  it('keeps the bar while the card loads, when only the Chief waits, or when the card is already here', () => {
    top.team = 1;
    top.value = { waitingOn: agent('Lead Gen'), topCard: undefined };
    const a = shown();
    expect(screen.getByTestId('bar')).toBeInTheDocument();
    a.unmount();
    top.value = { waitingOn: chief, topCard: card('m3') };
    const b = shown();
    expect(screen.getByTestId('bar')).toBeInTheDocument();
    b.unmount();
    top.value = { waitingOn: agent('Lead Gen'), topCard: card('m4') };
    shown({ shownRequestIds: new Set(['r-m4']) });
    expect(screen.getByTestId('bar')).toBeInTheDocument();
  });
});
