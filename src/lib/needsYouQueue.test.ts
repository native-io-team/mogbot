import { describe, expect, it } from 'vitest';
import { cardTitle, queueJobs, queueLine, queueOrder, waitingLine } from './needsYouQueue';
import type { Agent, AgentMessage } from './agents';

const agent = (id: string, name = id): Agent =>
  ({ id, name, color: 'teal', pendingApprovals: 1, status: { state: 'idle' } }) as unknown as Agent;

const card = (
  agentId: string,
  ts: number,
  over: Partial<AgentMessage> & { plan?: boolean; title?: string } = {}
): AgentMessage => {
  const { plan, title, ...rest } = over;
  return {
    id: `${agentId}-${ts}`,
    agentId,
    ts,
    kind: 'approval',
    text: '',
    approval: {
      requestId: `r-${agentId}-${ts}`,
      title: title ?? `Card ${ts}`,
      detail: '',
      status: 'pending',
      ...(plan
        ? { plan: { actions: [{ kind: 'push', summary: 'Push the homepage' }] } as never }
        : {}),
    },
    ...rest,
  } as AgentMessage;
};

const said = (agentId: string, ts: number, text: string, conversation?: string): AgentMessage =>
  ({ id: `u-${ts}`, agentId, ts, kind: 'user', text, conversation }) as AgentMessage;

describe('queueJobs', () => {
  const a = agent('a', 'Acme Site');
  const b = agent('b', 'Mail');
  const groups = [
    { agent: a, approvals: [card('a', 30), card('a', 10, { conversation: 'c2' })] },
    { agent: b, approvals: [card('b', 5), card('b', 40, { plan: true })] },
  ];
  const lines = {
    a: [said('a', 1, 'Fix the pricing table on mobile please'), said('a', 2, 'Other', 'c2')],
  };

  it('groups cards by the job they were raised in, plan jobs first, then oldest first', () => {
    const jobs = queueJobs(groups, lines);
    expect(jobs.map((j) => j.key)).toEqual(['b:', 'a:c2', 'a:']);
    // Inside a job, its plan card leads, then oldest first.
    expect(jobs[0].items.map((i) => i.ts)).toEqual([40, 5]);
  });

  it('names a job by the user’s own ask in that conversation, never a guess', () => {
    const jobs = queueJobs(groups, lines);
    expect(jobs.find((j) => j.key === 'a:')?.title).toBe('Fix the pricing table on mobile please');
    expect(jobs.find((j) => j.key === 'a:c2')?.title).toBe('Other');
    expect(jobs.find((j) => j.key === 'b:')?.title).toBeUndefined();
  });

  it('leaves out answered cards and those another surface holds, each card once', () => {
    const done = card('a', 50, { approval: { ...card('a', 50).approval!, status: 'allowed' } });
    const jobs = queueJobs(
      [{ agent: a, approvals: [card('a', 30), card('a', 30), done, card('a', 60)] }],
      {},
      new Set(['r-a-60'])
    );
    expect(jobs.flatMap((j) => j.items.map((i) => i.key))).toEqual(['a-30']);
  });

  it('a job an agent is stopped on right now comes before older ones', () => {
    const waiting = { ...agent('w', 'Janitor'), status: { state: 'waiting' } } as unknown as Agent;
    const jobs = queueJobs(
      [
        { agent: a, approvals: [card('a', 1)] },
        { agent: waiting, approvals: [card('w', 90)] },
      ],
      {}
    );
    expect(jobs.map((j) => j.key)).toEqual(['w:', 'a:']);
  });

  it('a room’s cards are their own job', () => {
    const jobs = queueJobs([{ agent: a, approvals: [card('a', 3, { room: 'launch' })] }], lines);
    expect(jobs[0].key).toBe('room:launch');
    expect(jobs[0].title).toBeUndefined();
  });

  it('says how much in jobs: “4 things from 3 jobs”', () => {
    expect(queueLine(queueJobs(groups, lines))).toBe('4 things from 3 jobs');
    expect(queueLine(queueJobs([{ agent: a, approvals: [card('a', 1)] }], {}))).toBe('1 thing');
  });
});

describe('queueOrder', () => {
  it('sends what was skipped to the back, in the order it was skipped', () => {
    const jobs = queueJobs(
      [{ agent: agent('a'), approvals: [card('a', 1), card('a', 2), card('a', 3)] }],
      {}
    );
    expect(queueOrder(jobs, ['a-2', 'a-1']).map((i) => i.key)).toEqual(['a-3', 'a-2', 'a-1']);
  });
});

describe('the chat’s waiting line', () => {
  it('leads with the plan and counts the rest', () => {
    const cards = [card('a', 1, { title: 'Run a command' }), card('a', 2, { plan: true })];
    expect(waitingLine(cards)).toBe('Waiting on you: Push the homepage and 1 more');
    expect(cardTitle(cards[0])).toBe('Run a command');
  });
});
