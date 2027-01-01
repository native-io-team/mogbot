import { describe, expect, it } from 'vitest';
import { cardsGroup, groupLine, newestCardAt } from './agentRequests';
import type { Agent, AgentMessage } from './agents';

const agent = (id: string, name: string, pendingApprovals = 0): Agent =>
  ({
    id,
    name,
    color: 'teal',
    pendingApprovals,
    status: { state: 'idle', activity: null, since: null },
  }) as unknown as Agent;

let n = 0;
const card = (
  agentId: string,
  over: Partial<NonNullable<AgentMessage['approval']>> = {}
): AgentMessage =>
  ({
    id: `m${++n}`,
    agentId,
    ts: n,
    kind: 'approval',
    text: '',
    approval: {
      requestId: `r${n}`,
      title: 'Run a command',
      detail: 'npm test',
      status: 'pending',
      ...over,
    },
  }) as AgentMessage;

const login = (agentId: string, name: string, status: 'pending' | 'allowed' = 'pending') =>
  card(agentId, {
    title: `Secure input · ${name}`,
    status,
    secret: {
      name,
      purpose: 'x',
      kind: 'token',
      fields: [{ label: 'Value', env: name.toUpperCase() }],
      reference: `secret:${agentId}/${name}`,
    } as never,
  });

describe('cardsGroup and groupLine', () => {
  it('one request reads as what it does and why, when the Mac says', () => {
    const a = agent('a', 'Lead Gen', 1);
    const g = cardsGroup(a, [
      card('a', {
        detail: 'ls -la ~/Downloads/KiteExport',
        summary: 'Look inside your KiteExport folder — to see if the download finished',
      }),
    ]);
    expect(groupLine(g)).toBe(
      'Look inside your KiteExport folder — to see if the download finished'
    );
  });

  it('counts a login card as a login and names its app', () => {
    const a = agent('rec', 'Recruiter', 2);
    const gmail = card('rec', {
      login: { service: 'gmail', title: 'Gmail', why: 'x', abilities: [], options: [] } as never,
    });
    const linear = card('rec', {
      login: { service: 'linear', title: 'Linear', why: 'x', abilities: [], options: [] } as never,
    });
    expect(groupLine(cardsGroup(a, [gmail, linear]))).toBe('2 logins: Gmail, Linear');
  });

  it('counts cards further back in the chat from the registry, never guessed', () => {
    const a = agent('a', 'Finance', 3);
    const g = cardsGroup(a, [card('a'), login('a', 'stripe_key')]);
    expect(g.older).toBe(1);
    expect(groupLine(g)).toBe('3 requests, 1 of them a login');
  });

  it('says Answered once nothing is open, and the newest open card’s time', () => {
    const a = agent('a', 'Finance', 0);
    const done = card('a', { status: 'allowed' });
    expect(groupLine(cardsGroup(a, [done]))).toBe('Answered');
    expect(newestCardAt([done])).toBeUndefined();
    const open = card('a');
    expect(newestCardAt([done, open])).toBe(open.ts);
  });
});
