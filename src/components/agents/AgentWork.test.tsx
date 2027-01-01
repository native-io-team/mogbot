import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { resetTurnStepsForTests } from '../../lib/turnSteps';
import { AgentBubble, WorkingIndicator } from './AgentChatItems';
import { __resetAgentsStore, refreshAgents } from '../../lib/agentsStore';
import { act } from '@testing-library/react';
import { enterChat, leaveChat, renderInChat, seedWorking } from './activityTestChat';
import type { Agent, AgentMessage, TurnWork } from '../../lib/agents';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

beforeEach(enterChat);
afterEach(leaveChat);

const agent = { id: 'acme', name: 'Acme', home: '/h/acme', status: { state: 'idle' } } as Agent;

const work: TurnWork = {
  startedAt: 1_000_000,
  endedAt: 1_000_000 + 6 * 60_000,
  stepCount: 3,
  fileCount: 1,
  files: ['Hero.tsx'],
  steps: [
    { at: 1_000_000 + 2_000, kind: 'read', label: 'Read Hero.tsx' },
    { at: 1_000_000 + 40_000, kind: 'edit', label: 'Edited Hero.tsx' },
    { at: 1_000_000 + 75_000, kind: 'command', label: 'Ran npm test' },
  ],
};

const reply = (w?: TurnWork): AgentMessage => ({
  id: 'r1',
  agentId: 'acme',
  ts: 1_000_000 + 6 * 60_000,
  kind: 'agent',
  text: 'Done: the hero is fixed.',
  work: w,
});

describe('the timeline under a reply', () => {
  it('is one folded line of what was observed', () => {
    renderInChat(<AgentBubble message={reply(work)} agent={agent} />);
    const toggle = screen.getByRole('button', { name: 'Worked 6 min · 3 steps · edited 1 file' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Read Hero.tsx')).toBeNull();
  });

  it('opens into the steps in order, timed from the start, then folds again', () => {
    renderInChat(<AgentBubble message={reply(work)} agent={agent} />);
    const toggle = screen.getByRole('button', { name: /^Worked/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const steps = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['Read Hero.tsx0:02', 'Edited Hero.tsx0:40', 'Ran npm test1:15']);
    expect(screen.getByText('Hero.tsx', { exact: false, selector: 'p' })).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('says how many earlier steps were not kept', () => {
    renderInChat(<AgentBubble message={reply({ ...work, stepCount: 10 })} agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByText('7 earlier steps')).toBeInTheDocument();
  });

  it('says what was declined and what failed, and marks them quieter', () => {
    const honest: TurnWork = {
      ...work,
      steps: [
        {
          at: 1_000_000 + 2_000,
          kind: 'command',
          label: 'Asked to run rm — you declined',
          outcome: 'declined',
        },
        { at: 1_000_000 + 3_000, kind: 'edit', label: 'Tried to edit Hero.tsx', outcome: 'failed' },
        { at: 1_000_000 + 4_000, kind: 'approval', label: 'You allowed: Run a command' },
      ],
    };
    renderInChat(<AgentBubble message={reply(honest)} agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const [declined, failed, allowed] = screen.getAllByRole('listitem');
    expect(declined).toHaveAttribute('data-outcome', 'declined');
    expect(failed).toHaveAttribute('data-outcome', 'failed');
    expect(allowed).not.toHaveAttribute('data-outcome');
  });

  it('is absent when the turn did nothing but reply', () => {
    renderInChat(<AgentBubble message={reply()} agent={agent} />);
    expect(screen.queryByRole('button', { name: /steps?/ })).toBeNull();
  });
});

describe('the working line, live', () => {
  afterEach(() => {
    leaveChat();
  });

  const live: TurnWork = {
    ...work,
    endedAt: undefined,
    files: [],
    doing: 'Running npm test',
    // Moving just now: not quiet.
    lastSignAt: Date.now(),
  };

  it('is one line that says its steps so far and is itself the toggle', () => {
    renderInChat(<WorkingIndicator activity="Running npm test" work={live} agent={agent} />);
    expect(screen.getByText('Running npm test')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /^Running npm test · 3 steps · / });
    // The count is on the row itself, beside the time, and "View" says it opens.
    expect(screen.getByText(/^3 steps ·/)).toBeInTheDocument();
    expect(toggle.textContent).toContain('View');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // One control: no separate "3 steps" toggle beside it.
    expect(screen.queryByRole('button', { name: /^3 steps/ })).toBeNull();
  });

  it('shimmers with a brighter copy drawn by CSS, so the words are in the page once', () => {
    const { container } = renderInChat(
      <WorkingIndicator activity="Running npm test" work={live} agent={agent} />
    );
    const line = container.querySelector('.agent-working__activity');
    expect(line).toHaveAttribute('data-live');
    // The copy is the band's ::after (content: attr(data-text)), hidden from
    // assistive tech, never a second text node.
    const band = line?.querySelector('.agent-working__glint-band');
    expect(band).toHaveAttribute('data-text', 'Running npm test');
    expect(line?.querySelector('.agent-working__glint')).toHaveAttribute('aria-hidden', 'true');
    expect(line?.textContent).toBe('Running npm test');
  });

  it('opens the panel beside the chat on every step so far, and Esc closes it', async () => {
    await seedWorking(agent, live, 'Running npm test');
    const { container } = renderInChat(
      <WorkingIndicator activity="Running npm test" work={live} agent={agent} />
    );
    const row = screen.getByRole('button', { name: /steps/ });
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    // Nothing opens inside the chat row.
    expect(
      container.querySelector(
        '.agent-chat__row--working [role="listitem"], .agent-chat__row--working li'
      )
    ).toBeNull();
    const panel = screen.getByRole('complementary', { name: 'What Acme is doing' });
    expect(panel.textContent).toMatch(/Working · /);
    const steps = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['Read Hero.tsx0:02', 'Edited Hero.tsx0:40', 'Ran npm test1:15']);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(row).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open when the turn ends, on the finished turn', async () => {
    await seedWorking(agent, live, 'Running npm test');
    const done = reply({ ...work, startedAt: live.startedAt });
    renderInChat(<WorkingIndicator activity="Running npm test" work={live} agent={agent} />, [
      done,
    ]);
    fireEvent.click(screen.getByRole('button', { name: /steps/ }));
    // The turn ends: the agent is idle, its reply carries the work.
    mockIPC((cmd) => (cmd === 'agents_overview' ? { agents: [agent], engineReady: true } : null), {
      shouldMockEvents: true,
    });
    await act(async () => {
      await refreshAgents();
    });
    const panel = screen.getByRole('complementary');
    expect(panel.textContent).toContain('Finished · 6 min · 3 steps · edited 1 file');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('without a timeline is the plain working line', () => {
    renderInChat(<WorkingIndicator activity="Thinking" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says Working on it the moment a turn starts, before the engine reports a step', () => {
    // The first second after Send: working, no activity, no steps yet.
    const { container } = renderInChat(<WorkingIndicator activity={null} agent={agent} />);
    expect(container.querySelector('.agent-working__activity')?.textContent).toBe('Working on it');
  });

  it('stays wordless when told to (the import bar says what is happening)', () => {
    const { container } = renderInChat(<WorkingIndicator activity={null} agent={agent} bare />);
    expect(container.querySelector('.agent-working__activity')).toBeNull();
  });
});

describe('what it said on the way (out of the chat)', () => {
  afterEach(() => {
    leaveChat();
  });

  const said = (id: string, at: number, text: string): AgentMessage => ({
    id,
    agentId: 'acme',
    ts: 1_000_000 + at,
    kind: 'agent',
    text,
  });

  it('sits among a finished turn’s steps at its moment, in full', () => {
    const lines = [said('s1', 1_000, 'Looking at the hero.'), said('s2', 50_000, 'Tests next.')];
    renderInChat(<AgentBubble message={reply(work)} agent={agent} />, [], {
      byAnchor: new Map([['r1', lines]]),
      live: [],
    });
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent?.replace(/\n/g, ''));
    expect(rows).toEqual([
      'Looking at the hero.0:01',
      'Read Hero.tsx0:02',
      'Edited Hero.tsx0:40',
      'Tests next.0:50',
      'Ran npm test1:15',
    ]);
  });

  it('is never under the row in the chat; the panel has it among the steps', async () => {
    const live: TurnWork = { ...work, endedAt: undefined, files: [], lastSignAt: Date.now() };
    await seedWorking(agent, live, 'Running npm test');
    const { container } = renderInChat(
      <WorkingIndicator activity="Running npm test" work={live} agent={agent} />,
      [],
      { byAnchor: new Map(), live: [said('a', 1_000, 'First.'), said('b', 50_000, 'Tests next.')] }
    );
    expect(container.textContent).not.toContain('Tests next.');
    fireEvent.click(screen.getByRole('button', { name: /steps/ }));
    expect(screen.getByRole('complementary').textContent).toContain('Tests next.');
    expect(screen.getByText('First.')).toBeInTheDocument();
  });
});

describe('a timeline its page sent without steps', () => {
  const folded: TurnWork = { ...work, steps: [], stepsOmitted: true };

  afterEach(() => {
    leaveChat();
    resetTurnStepsForTests();
  });

  it('reads nothing while folded, then its own steps once, when it opens', async () => {
    const asked: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd !== 'agents_turn_work') return null;
      asked.push(args);
      return work;
    });
    renderInChat(<AgentBubble message={reply(folded)} agent={agent} />);
    const toggle = screen.getByRole('button', { name: 'Worked 6 min · 3 steps · edited 1 file' });
    expect(asked).toEqual([]);
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByText('Read Hero.tsx')).toBeInTheDocument());
    expect(screen.queryByText('3 earlier steps')).toBeNull();
    expect(asked).toEqual([{ agentId: 'acme', messageId: 'r1' }]);
    // Folding and opening again reads nothing more.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(asked).toHaveLength(1);
  });

  it('says so when the steps are no longer kept, and offers a retry when the read fails', async () => {
    let fail = true;
    mockIPC((cmd) => {
      if (cmd !== 'agents_turn_work') return null;
      if (fail) throw new Error('offline');
      return null;
    });
    renderInChat(<AgentBubble message={reply(folded)} agent={agent} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText('Its steps are no longer kept.')).toBeInTheDocument();
  });
});

describe('waiting on a teammate it asked', () => {
  afterEach(() => {
    leaveChat();
  });

  const t0 = Date.now() - 100_000;
  const helperTurn: TurnWork = {
    startedAt: t0 + 5_000,
    stepCount: 6,
    fileCount: 0,
    steps: [
      { at: t0 + 6_000, kind: 'read', label: 'Read app.json' },
      { at: t0 + 60_000, kind: 'command', label: 'Running the tests' },
    ],
    current: {
      kind: 'command',
      label: 'Running the tests',
      startedAt: t0 + 60_000,
      streams: true,
      canStop: false,
    },
    lastSignAt: Date.now(),
  };
  const asking: TurnWork = {
    startedAt: t0,
    stepCount: 1,
    fileCount: 0,
    steps: [{ at: t0 + 4_000, kind: 'message', label: 'Messaged Builder', agentId: 'builder' }],
    current: {
      kind: 'message',
      label: 'Messaging Builder',
      startedAt: t0 + 4_000,
      streams: false,
      canStop: false,
      agentId: 'builder',
    },
    lastSignAt: Date.now(),
  };
  const withTeam = async () => {
    mockIPC(
      (cmd) =>
        cmd === 'agents_overview'
          ? {
              agents: [
                {
                  ...agent,
                  status: { state: 'working', activity: 'Messaging Builder', work: asking },
                },
                {
                  id: 'builder',
                  name: 'Builder',
                  home: '/h/b',
                  status: { state: 'working', activity: 'Running the tests', work: helperTurn },
                },
              ],
              engineReady: true,
            }
          : null,
      { shouldMockEvents: true }
    );
    await act(async () => {
      await refreshAgents();
    });
  };

  it('says what the teammate is doing, with its steps and time', async () => {
    await withTeam();
    const { container } = renderInChat(
      <WorkingIndicator activity="Messaging Builder" work={asking} agent={agent} />
    );
    expect(container.querySelector('.agent-working__activity')?.textContent).toBe(
      'Builder: Running the tests'
    );
    expect(container.querySelector('.agent-working__meta')?.textContent).toMatch(/^6 steps · /);
  });

  it('opens on its own steps nested under the call, and the call opens its chat', async () => {
    await withTeam();
    const openAgent = vi.fn();
    const { container } = renderInChat(
      <WorkingIndicator activity="Messaging Builder" work={asking} agent={agent} />,
      [],
      { byAnchor: new Map(), live: [], openAgent }
    );
    fireEvent.click(screen.getByRole('button', { name: /^Builder: Running the tests/ }));
    const nested = container.querySelector('.agent-work__nested');
    expect(nested?.textContent).toContain('Read app.json');
    expect(nested?.textContent).toContain('Running the tests');
    fireEvent.click(screen.getByRole('button', { name: 'Messaging Builder' }));
    expect(openAgent).toHaveBeenCalledWith('builder');
  });
});
