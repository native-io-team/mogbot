import { describe, expect, it } from 'vitest';
import type { Agent, AgentMessage } from './agents';
import {
  DONE_ROWS,
  NEEDS_ROWS,
  agentDone,
  capped,
  needsItems,
  needsLayout,
  needsLabel,
  needsNote,
  nowRows,
  teamArrivals,
  teamDone,
  teamLine,
  teamSigns,
  waitingResults,
} from './teamPanel';
import { queueJobs } from './needsYouQueue';

const NOW = new Date(2026, 11, 18, 15, 0).getTime();
const MIN = 60_000;
const agent = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    name: id,
    home: `/h/${id}`,
    lastActivityAt: NOW - 60 * MIN,
    status: { state: 'idle' },
    ...over,
  }) as unknown as Agent;
const line = (
  id: string,
  agentId: string,
  minutesAgo: number,
  over: Record<string, unknown> = {}
) =>
  ({ id, agentId, kind: 'agent', text: id, ts: NOW - minutesAgo * MIN, ...over }) as AgentMessage;
const card = (id: string, agentId: string, minutesAgo: number) =>
  line(id, agentId, minutesAgo, {
    kind: 'approval',
    approval: { requestId: `r-${id}`, title: id, detail: '', status: 'pending' },
  });
const result = (id: string, agentId: string, minutesAgo: number, over = {}) =>
  line(id, agentId, minutesAgo, {
    result: { id: `res-${id}`, version: 1, title: id, summary: '', ...over },
  });
const turn = (id: string, agentId: string, minutesAgo: number, over = {}) =>
  line(id, agentId, minutesAgo, {
    work: {
      startedAt: NOW - (minutesAgo + 1) * MIN,
      endedAt: NOW - minutesAgo * MIN,
      stepCount: 3,
      fileCount: 0,
      steps: [],
      ...over,
    },
  });

describe('results waiting to be looked at', () => {
  it('waits until it is marked, asked to change, or a day old', () => {
    expect(waitingResults([result('a', 'x', 5)], NOW)).toHaveLength(1);
    expect(waitingResults([result('a', 'x', 5, { reviewed: true })], NOW)).toHaveLength(0);
    expect(waitingResults([result('a', 'x', 25 * 60)], NOW)).toHaveLength(0);
    const asked = line('u', 'x', 3, {
      kind: 'user',
      revises: { id: 'res-a', version: 1, title: 'a' },
    });
    expect(waitingResults([result('a', 'x', 5), asked], NOW)).toHaveLength(0);
  });

  it('lists only the newest version of a result', () => {
    const v2 = result('b', 'x', 2, { id: 'res-a', version: 2 });
    expect(waitingResults([result('a', 'x', 5), v2], NOW).map((m) => m.id)).toEqual(['b']);
  });
});

describe('Needs you', () => {
  const sites = agent('sites', { pendingApprovals: 1, status: { state: 'waiting' } });
  const lead = agent('lead', { pendingApprovals: 1, status: { state: 'waiting' } });
  const hiring = agent('hiring', { status: { state: 'waiting', since: NOW - 16 * MIN } });
  const qa = agent('qa');
  const broken = agent('broken', { failure: { kind: 'crashed' }, lastActivityAt: NOW - 2 * MIN });
  const lines = { qa: [result('report', 'qa', 24)] };
  const jobs = queueJobs(
    [
      { agent: lead, approvals: [card('send', 'lead', 4)] },
      { agent: sites, approvals: [card('push', 'sites', 11)] },
    ],
    {}
  );
  const items = needsItems([sites, lead, hiring, qa, broken], jobs, lines, NOW);

  it('puts what holds work up first, oldest first within each kind', () => {
    expect(items.map((i) => `${i.kind}:${i.agent.id}`)).toEqual([
      'card:sites',
      'card:lead',
      'asks:hiring',
      'failed:broken',
      'result:qa',
    ]);
  });

  it('lists results newest first: nothing waits on them, so the latest work leads', () => {
    const made = { qa: [result('old', 'qa', 11), result('new', 'qa', 3)] };
    expect(needsItems([qa], [], made, NOW).map((i) => i.key)).toEqual(['new', 'old']);
  });

  it('drops what was just answered here before the Mac says so', () => {
    const left = needsItems([sites, lead], jobs, {}, NOW, new Set([items[0].key]));
    expect(left.map((i) => i.agent.id)).toEqual(['lead']);
  });

  it('opens one, lists three, and folds the rest', () => {
    const many = [...items, ...items.map((i) => ({ ...i, key: `${i.key}-2` }))];
    const first = needsLayout(many, null, false);
    expect(first.open).toBe(many[0]);
    expect(first.position).toBe(1);
    expect(first.rows).toHaveLength(NEEDS_ROWS);
    expect(first.more).toBe(many.length - 1 - NEEDS_ROWS);
    const picked = needsLayout(many, many[4].key, true);
    expect(picked.position).toBe(5);
    expect(picked.rows).toHaveLength(many.length - 1);
    expect(picked.more).toBe(0);
  });
});

describe('Now and Done', () => {
  it('Now is every agent mid-turn, the Chief too, never one taken over', () => {
    const rows = nowRows([
      agent('chief', { isMain: true, status: { state: 'working', since: NOW - MIN } }),
      agent('a', { status: { state: 'working', since: NOW - 3 * MIN } }),
      agent('b', { status: { state: 'working' }, takeover: { since: NOW } }),
      agent('c'),
    ]);
    expect(rows.map((r) => r.agent.id)).toEqual(['a', 'chief']);
  });

  it('the team’s Done is each agent’s latest turn today, newest first, without the Chief’s', () => {
    const agents = [agent('chief', { isMain: true }), agent('a'), agent('b'), agent('c')];
    const lines = {
      chief: [turn('c1', 'chief', 1)],
      a: [turn('a1', 'a', 50), turn('a2', 'a', 9)],
      b: [{ ...turn('b1', 'b', 5), kind: 'error' } as AgentMessage],
      c: [turn('old', 'c', 26 * 60)],
    };
    const rows = teamDone(agents, lines, NOW);
    expect(rows.map((r) => r.message.id)).toEqual(['b1', 'a2']);
    expect(rows[0].bad).toBe(true);
    // One whose result still waits is under Needs you instead.
    expect(teamDone(agents, lines, NOW, new Set(['a2'])).map((r) => r.message.id)).toEqual(['b1']);
  });

  it('an agent’s Done is its turns today, as “Worked … · N steps”', () => {
    const rows = agentDone(
      [turn('t1', 'a', 50), turn('t2', 'a', 9), turn('old', 'a', 26 * 60)],
      NOW
    );
    expect(rows.map((r) => r.message.id)).toEqual(['t2', 't1']);
    expect(rows[0].label).toMatch(/^Worked .* · 3 steps/);
  });

  it('a turn is known by the result it made, else by what was asked, with how long it took', () => {
    const asked = line('ask', 'a', 21, {
      kind: 'user',
      text: 'Make the joystick fit a phone\nplease',
    });
    const shared = result('Beat the local', 'a', 19.5);
    const rows = agentDone(
      [
        // A turn with a result shared while it ran (not on its last line).
        line('ask0', 'a', 31, { kind: 'user', text: 'Add a local opponent' }),
        turn('t0', 'a', 30),
        asked,
        shared,
        turn('t1', 'a', 19),
        // Nothing the user said right before it: a routine's turn has no title.
        line('routine', 'a', 9.5, { kind: 'note', text: 'Routine · Health check' }),
        turn('t2', 'a', 8),
      ],
      NOW
    );
    expect(rows.map((r) => [r.message.id, r.title, r.took])).toEqual([
      ['t2', null, '1 min'],
      ['t1', 'Beat the local', '1 min'],
      ['t0', 'Add a local opponent', '1 min'],
    ]);
    expect(rows[1].result?.title).toBe('Beat the local');
    // Another conversation's message is never this turn's ask.
    const other = agentDone(
      [
        line('ask', 'a', 21, { kind: 'user', text: 'Elsewhere', conversation: 'c2' }),
        turn('t', 'a', 19),
      ],
      NOW
    );
    expect(other[0].title).toBeNull();
  });

  it('caps a list and counts what is folded', () => {
    expect(capped([1, 2, 3, 4, 5], DONE_ROWS, false)).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(capped([1, 2, 3, 4, 5], DONE_ROWS, true).more).toBe(0);
  });
});

describe('the header and what opens the panel', () => {
  it('says only what is true', () => {
    // Who is working only: what needs you is counted once, beside its list.
    expect(teamLine(3)).toBe('3 working');
    expect(teamLine(0)).toBe('All quiet');
  });

  it('says what the Needs you number counts when it could be read another way', () => {
    const item = (kind: 'card' | 'result', key: string) => ({ kind, key }) as never;
    const five = ['a', 'b', 'c', 'd'].map((k) => item('card', k)).concat(item('result', 'e'));
    // Five items from three agents: the bell's number, named, and the result among them.
    expect(needsNote(five, 3)).toBe('3 agents · 1 to review');
    expect(needsNote([item('card', 'a'), item('card', 'b')], 1)).toBe('1 agent');
    // One each: the number already says it.
    expect(needsNote([item('card', 'a'), item('card', 'b')], 2)).toBe('');
    // One agent's own panel: its card, and the result the bell doesn't count.
    expect(needsNote([item('card', 'a'), item('result', 'b')], 0)).toBe('1 to review');
    // Only results: the heading says so, and nothing is added.
    expect(needsNote([item('result', 'a')], 0)).toBe('');
    expect(needsNote([], 0)).toBe('');
  });

  it('heads results alone “To review”, as the sidebar’s Needs you doesn’t count them', () => {
    const item = (kind: 'card' | 'result' | 'failed', key: string) => ({ kind, key }) as never;
    expect(needsLabel([item('result', 'a'), item('result', 'b')])).toBe('To review');
    expect(needsLabel([item('card', 'a'), item('result', 'b')])).toBe('Needs you');
    expect(needsLabel([item('failed', 'a')])).toBe('Needs you');
    expect(needsLabel([])).toBe('Needs you');
  });

  it('counts a turn starting or a new request, never one going away', () => {
    const idle = teamSigns([agent('a')]);
    const working = teamSigns([agent('a', { status: { state: 'working', since: NOW } })]);
    const asks = teamSigns([agent('a', { pendingApprovals: 2 })]);
    const fewer = teamSigns([agent('a', { pendingApprovals: 1 })]);
    expect(teamArrivals(idle, working)).toBe(1);
    expect(teamArrivals(working, working)).toBe(0);
    expect(teamArrivals(working, idle)).toBe(0);
    expect(teamArrivals(idle, asks)).toBe(1);
    expect(teamArrivals(asks, fewer)).toBe(0);
  });
});
