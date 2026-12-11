/**
 * The Chief's live review slot on the phone (lib/topRequest.ts) and the
 * launch that opens on it (lib/catchUpTab.ts): the one request first in
 * Catch up's list, never the Chief's own or one already in its chat; Open
 * for a secret, login or connection; the rest counted for Catch up.
 */

import type { Agent, AgentMessage, Approval } from '@shipstudio/companion-protocol';
import { feedItems } from '../src/lib/needsYou';
import { moreLine, topRequest } from '../src/lib/topRequest';
import { landingOnLaunch, settleLaunch } from '../src/lib/catchUpTab';
import { agent, msg } from './helpers';

const a = (id: string, over: Partial<Agent> = {}) =>
  agent({ id, name: id, isMain: false, pinned: false, hidden: false, lastActivityAt: 0, ...over });

const approval = (requestId: string, over: Partial<Approval> = {}): Approval =>
  ({
    requestId,
    title: 'Send an email · Gmail',
    detail: 'To: dana',
    status: 'pending',
    ...over,
  }) as Approval;

const ask = (id: string, agentId: string, ts: number, over: Partial<Approval> = {}) =>
  msg(id, ts, { agentId, kind: 'approval', text: '', approval: approval(id, over) });

const chief = a('chief', { isMain: true, pendingApprovals: 0 });
const leadgen = a('leadgen', {
  pendingApprovals: 1,
  status: { state: 'waiting' } as Agent['status'],
});
const finance = a('finance', {
  pendingApprovals: 1,
  status: { state: 'waiting' } as Agent['status'],
});

function slot(
  chats: Record<string, { messages: AgentMessage[] }>,
  agents = [chief, leadgen, finance]
) {
  return topRequest(feedItems(agents, chats, null), agents, chats, 'chief');
}

describe('the Chief’s live review slot on the phone', () => {
  it('shows the first request in Catch up’s list, with the rest counted', () => {
    const chats = {
      chief: { messages: [] },
      leadgen: { messages: [ask('lg1', 'leadgen', 2)] },
      finance: { messages: [ask('fi1', 'finance', 1)] },
    };
    const items = feedItems([chief, leadgen, finance], chats, null);
    const first = items.find((i) => i.kind === 'ask');
    const top = slot(chats);
    expect(top?.agent.id).toBe(first?.agentId);
    expect(top?.ownScreen).toBe(false);
    expect(top?.more).toBe(1);
    expect(moreLine(top!.more)).toBe('1 more in Catch up');
  });

  it('picks as the desk does: pinned first, then most recently active, then its oldest card', () => {
    const pinned = a('pinned', {
      pinned: true,
      lastActivityAt: 1,
      pendingApprovals: 2,
      status: { state: 'waiting' } as Agent['status'],
    });
    const recent = a('recent', {
      lastActivityAt: 99,
      pendingApprovals: 1,
      status: { state: 'waiting' } as Agent['status'],
    });
    const chats = {
      chief: { messages: [] },
      // Catch up lists the newest first; the desk takes the pinned agent's oldest.
      recent: { messages: [ask('r1', 'recent', 90)] },
      pinned: { messages: [ask('p1', 'pinned', 2), ask('p2', 'pinned', 3)] },
    };
    const top = slot(chats, [chief, recent, pinned]);
    expect(top?.agent.id).toBe('pinned');
    expect(top?.message.id).toBe('p1');
    expect(top?.more).toBe(2);
  });

  it('offers Open for a secret, and nothing when only the Chief or nobody waits', () => {
    const secret = slot(
      {
        chief: { messages: [] },
        finance: {
          messages: [ask('fi1', 'finance', 1, { secret: { name: 'STRIPE_KEY' } } as never)],
        },
      },
      [chief, finance]
    );
    expect(secret?.ownScreen).toBe(true);
    expect(secret?.more).toBe(0);
    const own = slot({ chief: { messages: [ask('c1', 'chief', 1)] } }, [
      a('chief', {
        isMain: true,
        pendingApprovals: 1,
        status: { state: 'waiting' } as Agent['status'],
      }),
    ]);
    expect(own).toBeNull();
    expect(slot({ chief: { messages: [] } }, [chief])).toBeNull();
  });

  it('never shows a card already copied into the Chief’s chat', () => {
    const copied = msg('cc', 5, {
      agentId: 'chief',
      kind: 'agent',
      text: '',
      decide: [{ agentId: 'leadgen', agentName: 'leadgen', approval: approval('lg1') }],
    } as Partial<AgentMessage>);
    const top = slot(
      { chief: { messages: [copied] }, leadgen: { messages: [ask('lg1', 'leadgen', 2)] } },
      [chief, leadgen]
    );
    expect(top).toBeNull();
  });

  it('a cold launch with another agent’s request first opens the Chief’s chat', () => {
    expect(landingOnLaunch(2, '/chat/chief')).toBe('/chat/chief');
    expect(landingOnLaunch(2)).toBe('/catch-up');
    expect(landingOnLaunch(0)).toBe('/agents');
    // Settling once the Mac answers: from Catch up to the Chief's chat, only if you haven't moved.
    const base = {
      landed: '/catch-up' as const,
      pathname: '/catch-up',
      sinceLaunchMs: 500,
      waiting: 2,
    };
    expect(settleLaunch({ ...base, chiefChat: '/chat/chief' })).toBe('/chat/chief');
    expect(settleLaunch({ ...base, pathname: '/agents', chiefChat: '/chat/chief' })).toBeNull();
  });
});
