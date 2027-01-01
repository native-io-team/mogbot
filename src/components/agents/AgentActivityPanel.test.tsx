/**
 * The panel beside a chat: the team on the Chief's, one agent on its own.
 * What needs you (answered here through the chat card's own command), what
 * is going on now, what was done; and what the chat stops repeating while
 * the panel lists it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { Agent, AgentMessage } from '../../lib/agents';
import { refreshAgents } from '../../lib/agentsStore';
import {
  ACTIVITY_AUTO_KEY,
  ACTIVITY_HOME,
  ActivityPanel,
  ActivityProvider,
  showsNeeds,
  useActivityPanel,
  type ActivityTarget,
  type AutoActivity,
} from './AgentActivity';
import { ModalProvider } from '../../contexts/ModalContext';
import { WaitingLine } from './NeedsYouQueue';
import { ARM_MS } from './useCardGuard';
import { leaveChat } from './activityTestChat';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const NOW = Date.now();
const MIN = 60_000;
const agent = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    name,
    home: `/h/${id}`,
    role: '',
    lastActivityAt: NOW - 30 * MIN,
    pendingApprovals: 0,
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
const card = (id: string, agentId: string, minutesAgo: number, title: string) =>
  line(id, agentId, minutesAgo, {
    kind: 'approval',
    text: '',
    approval: { requestId: `r-${id}`, title, summary: title, detail: '', status: 'pending' },
  });
const turn = (id: string, agentId: string, minutesAgo: number, text: string) =>
  line(id, agentId, minutesAgo, {
    text,
    work: {
      startedAt: NOW - minutesAgo * MIN - 41_000,
      endedAt: NOW - minutesAgo * MIN,
      stepCount: 3,
      fileCount: 0,
      steps: [{ at: NOW - minutesAgo * MIN - 30_000, kind: 'read', label: `Read notes for ${id}` }],
    },
  });
const working = (startedMin: number, doing: string) => ({
  state: 'working',
  activity: doing,
  since: NOW - startedMin * MIN,
  work: {
    startedAt: NOW - startedMin * MIN,
    stepCount: 2,
    fileCount: 0,
    doing,
    steps: [{ at: NOW - startedMin * MIN + 2_000, kind: 'read', label: 'Read the brief' }],
    current: {
      kind: 'command',
      label: doing,
      startedAt: NOW - 30_000,
      streams: false,
      canStop: true,
    },
    lastSignAt: NOW,
  },
});

const CHIEF = agent('chief', 'Chief of Staff', { isMain: true });
const SITES = agent('sites', 'Client Sites', { pendingApprovals: 1, status: { state: 'waiting' } });
const NATIVE = agent('native', 'Native App', { status: working(3, 'Building the iOS app') });
const QA = agent('qa', 'QA');
const REPORT = line('report', 'qa', 24, {
  text: 'All pass.',
  result: { id: 'res-checkout', version: 1, title: 'Checkout report', summary: 'All 42 pass.' },
});

interface World {
  agents: Agent[];
  lines: Record<string, AgentMessage[]>;
}
const calls: { cmd: string; args: Record<string, unknown> }[] = [];

async function enter({ agents, lines }: World) {
  calls.length = 0;
  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      calls.push({ cmd, args });
      const mine = lines[String(args.agentId)] ?? [];
      if (cmd === 'agents_overview') return { agents, engineReady: true };
      if (cmd === 'agents_messages') return mine;
      if (cmd === 'agents_open_cards') return mine.filter((m) => m.approval?.status === 'pending');
      if (cmd.endsWith('_list') || cmd.endsWith('_cards') || cmd.endsWith('_rooms')) return [];
      return null;
    },
    { shouldMockEvents: true }
  );
  await act(async () => {
    await refreshAgents();
  });
}

function Chat({
  chat,
  start,
  messages,
}: {
  chat: Agent;
  start: ActivityTarget;
  messages: AgentMessage[];
}) {
  const panel = useActivityPanel(chat.id);
  const target = panel.target ?? start;
  return (
    <ActivityProvider value={panel.api}>
      <ActivityPanel target={target} messages={messages} chat={chat} onClose={() => {}} />
    </ActivityProvider>
  );
}

const open = async (world: World, chat: Agent, start: ActivityTarget = ACTIVITY_HOME) => {
  await enter(world);
  const view = render(<Chat chat={chat} start={start} messages={world.lines[chat.id] ?? []} />);
  // The team's lines are read once, on opening.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return view;
};
const armed = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ARM_MS + 40));
  });
const headers = () =>
  [...document.querySelectorAll('.activity-h')].map((h) =>
    h.textContent?.replace(/\s+/g, ' ').trim()
  );

beforeEach(() => localStorage.clear());
afterEach(leaveChat);

const BUSY: World = {
  agents: [CHIEF, SITES, NATIVE, QA],
  lines: {
    sites: [
      turn('year', 'sites', 52, 'Footer year updated'),
      card('push', 'sites', 11, 'Push branch site/footer-links'),
    ],
    qa: [REPORT],
  },
};

describe('the team, on the Chief’s chat', () => {
  it('lists what needs you, who is working and what was done', async () => {
    await open(BUSY, CHIEF);
    const panel = screen.getByRole('complementary', { name: 'Team' });
    expect(panel.getAttribute('data-scope')).toBe('team');
    // The header says who is working; what needs you is counted once, by its list.
    expect(within(panel).getByText('1 working')).toBeTruthy();
    // Two things wait, from one agent the bell counts (the other is a result to look at).
    expect(headers()).toEqual(['Needs you21 agent · 1 to review', 'Now1', 'Done']);
    // One open card, with the chat card's own answers; the rest are lines.
    const openCard = panel.querySelector('[data-open-card]')!;
    expect(openCard.textContent).toContain('Push branch site/footer-links');
    expect(openCard.textContent).toContain('1 of 2');
    expect(openCard.querySelector('[data-allow]')).toBeTruthy();
    expect(within(panel).getByText('Checkout report, ready to review')).toBeTruthy();
    expect(within(panel).getByText('Building the iOS app')).toBeTruthy();
    expect(within(panel).getByText('Footer year updated')).toBeTruthy();
  });

  it('draws no section that has nothing in it', async () => {
    await open({ agents: [CHIEF, NATIVE], lines: {} }, CHIEF);
    expect(headers()).toEqual(['Now1']);
    // Work is live: the panel starts with it, and says nothing about nothing.
    expect(document.querySelector('.activity-quiet')).toBeNull();
    expect(document.querySelector('[data-open-card]')).toBeNull();
  });

  it('keeps to one card, two rows and “Show N more”', async () => {
    const asking = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) =>
      agent(id, `Agent ${id}`, { pendingApprovals: 1, status: { state: 'waiting' } })
    );
    const lines = Object.fromEntries(
      asking.map((a, i) => [a.id, [card(`ask-${a.id}`, a.id, 20 - i, `Send mail ${a.id}`)]])
    );
    await open({ agents: [CHIEF, ...asking], lines }, CHIEF);
    expect(document.querySelectorAll('[data-open-card]')).toHaveLength(1);
    expect(document.querySelectorAll('.activity-row[data-tone="wait"]')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(document.querySelectorAll('.activity-row[data-tone="wait"]')).toHaveLength(5);
  });

  it('answers a card with the chat card’s own command, and the item goes', async () => {
    await open(BUSY, CHIEF);
    await armed();
    const allow = document.querySelector<HTMLElement>('[data-open-card] [data-allow]')!;
    await act(async () => {
      fireEvent.click(allow, { detail: 1 });
      await Promise.resolve();
    });
    const sent = calls.find((c) => c.cmd === 'agents_answer_approval');
    expect(sent?.args).toMatchObject({ agentId: 'sites', requestId: 'r-push', allow: true });
    await waitFor(() => expect(headers()[0]).toBe('To review1'));
    // The next one is the open card now: a result, with no Allow or Deny.
    const next = document.querySelector('[data-open-card]')!;
    expect(next.getAttribute('data-kind')).toBe('result');
    expect(next.querySelector('[data-allow]')).toBeNull();
  });

  it('“Looks good” marks the result looked at, and it leaves the list', async () => {
    await open({ agents: [CHIEF, QA], lines: { qa: [REPORT] } }, CHIEF);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Looks good/ }));
      await Promise.resolve();
    });
    const sent = calls.find((c) => c.cmd === 'agents_result_reviewed');
    expect(sent?.args).toMatchObject({ agentId: 'qa', resultId: 'res-checkout', version: 1 });
    await waitFor(() =>
      expect(screen.getByText('All quiet. Nothing needs you, and nobody is working.')).toBeTruthy()
    );
  });

  it('a Now row opens that agent’s steps, and Back returns to the team', async () => {
    await open(BUSY, CHIEF);
    fireEvent.click(screen.getByText('Building the iOS app'));
    const drilled = screen.getByRole('complementary', { name: 'What Native App is doing' });
    expect(drilled.getAttribute('data-scope')).toBe('agent');
    expect(within(drilled).getByText('Read the brief')).toBeTruthy();
    fireEvent.click(within(drilled).getByRole('button', { name: 'Back to the team' }));
    expect(screen.getByRole('complementary', { name: 'Team' })).toBeTruthy();
  });
});

describe('one agent, on its own chat', () => {
  const world: World = {
    agents: [CHIEF, SITES, NATIVE, QA],
    lines: {
      sites: [
        turn('year', 'sites', 52, 'Footer year updated'),
        card('push', 'sites', 1, 'Push branch site/footer-links'),
      ],
      qa: [REPORT],
    },
  };

  it('shows only its own requests and turns', async () => {
    await open(world, SITES, { agentId: 'sites', startedAt: 0, home: true });
    const panel = screen.getByRole('complementary', { name: 'What Client Sites is doing' });
    expect(headers()).toEqual(['Needs you1', 'Done']);
    expect(panel.textContent).not.toContain('Checkout report');
    expect(panel.textContent).not.toContain('Building the iOS app');
    expect(within(panel).getByText(/^Worked 41s · 3 steps/)).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Back to the team' })).toBeNull();
  });

  it('with a card of its own open the header says "Waiting for you", never Finished', async () => {
    // Its last turn is over and the Mac calls it idle: the open card still decides.
    const idle = { ...SITES, status: { state: 'idle' } } as Agent;
    await open({ ...world, agents: [CHIEF, idle, NATIVE, QA] }, idle, {
      agentId: 'sites',
      startedAt: 0,
      home: true,
    });
    const status = () => document.querySelector('.agent-activity__title > p')?.textContent;
    expect(status()).toBe('Waiting for you');
    leaveChat();
    // Nothing open, nothing running: the header says so, and Done has the turn.
    const calm: World = { ...world, lines: { sites: [world.lines.sites[0]] } };
    const free = { ...idle, pendingApprovals: 0 } as Agent;
    await open({ ...calm, agents: [CHIEF, free] }, free, {
      agentId: 'sites',
      startedAt: 0,
      home: true,
    });
    expect(status()).toBe('Nothing running');
  });

  it('says what the running turn ran on from the turn’s own record, never the settings', async () => {
    const live = working(3, 'Building the iOS app');
    const onCodex = agent('native', 'Native App', {
      // Settings changed since: the next turn's, not this one's.
      engine: 'claude',
      model: 'opus',
      status: {
        ...live,
        work: { ...live.work, engine: 'Codex', account: 'work@acme.com', model: 'custom-v2' },
      },
    });
    await open({ agents: [CHIEF, onCodex], lines: {} }, onCodex, {
      agentId: 'native',
      startedAt: 0,
      home: true,
    });
    // In the body, above its steps: the header keeps to the state and the time.
    const ranOn = document.querySelector('.activity-ran-on')!;
    // The account is on hover and focus, never on the line (panel critique 8).
    expect(ranOn.textContent).toBe('Ran on Codex · custom-v2');
    expect(ranOn.getAttribute('title')).toBe('Ran on Codex · work@acme.com · custom-v2');
    expect(ranOn.getAttribute('aria-label')).toBe(
      'This turn ran on Codex · work@acme.com · custom-v2'
    );
    expect(ranOn.getAttribute('tabindex')).toBe('0');
    expect(document.querySelector('.agent-activity__title p')!.textContent).toMatch(/^Working · /);
  });

  it('says nothing about the engine when the turn recorded none', async () => {
    await open({ agents: [CHIEF, NATIVE], lines: {} }, NATIVE, {
      agentId: 'native',
      startedAt: 0,
      home: true,
    });
    expect(screen.getByRole('complementary', { name: 'What Native App is doing' })).toBeTruthy();
    expect(document.querySelector('.activity-ran-on')).toBeNull();
  });
});

describe('what the chat stops repeating', () => {
  const push = card('push', 'sites', 1, 'Push branch site/footer-links');
  const cards = [{ agent: SITES, message: push }] as never;

  it('lists requests in the panel only on the page that shows them', () => {
    expect(showsNeeds(null, CHIEF)).toBe(false);
    expect(showsNeeds(ACTIVITY_HOME, CHIEF)).toBe(true);
    // Drilled into one agent from the Chief's chat: the team's list is not on screen.
    expect(showsNeeds({ agentId: 'native', startedAt: 1 }, CHIEF)).toBe(false);
    expect(showsNeeds({ agentId: 'sites', startedAt: 1 }, SITES)).toBe(true);
    expect(
      showsNeeds(
        {
          agentId: 'sites',
          startedAt: 1,
          kept: { work: NATIVE.status.work!, agent: SITES, messageId: 'm', ownerId: 'sites' },
        },
        SITES
      )
    ).toBe(false);
  });

  it('the quiet line has no Review while the panel is open, and has it back when closed', () => {
    const view = render(<WaitingLine cards={cards} arrived={false} inPanel />, {
      wrapper: ModalProvider,
    });
    expect(view.container.querySelector('[data-in-panel]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Review/ })).toBeNull();
    view.rerender(<WaitingLine cards={cards} arrived={false} />);
    expect(view.container.querySelector('[data-in-panel]')).toBeNull();
    expect(view.container.textContent).toContain('Review');
  });
});

describe('the Chief’s panel opens by itself', () => {
  interface Props {
    auto: AutoActivity;
  }
  const hook = (auto: AutoActivity) =>
    renderHook(({ auto: a }: Props) => useActivityPanel('chief', a), { initialProps: { auto } });
  const offer = (team: string | null, fits = true): AutoActivity => ({ turn: null, fits, team });

  it('opens on the team when something arrives, never over the chat', () => {
    const narrow = hook(offer('team:1', false));
    expect(narrow.result.current.target).toBeNull();
    const wide = hook(offer(null));
    expect(wide.result.current.target).toBeNull();
    wide.rerender({ auto: offer('team:1') });
    expect(wide.result.current.target).toMatchObject({ home: true, auto: true });
  });

  it('stays closed once the user closed it, and stays where the user is', () => {
    const h = hook(offer('team:1'));
    act(() => h.result.current.api.show({ agentId: 'native', startedAt: 5 }));
    h.rerender({ auto: offer('team:2') });
    expect(h.result.current.target).toMatchObject({ agentId: 'native' });
    act(() => h.result.current.close());
    expect(localStorage.getItem(ACTIVITY_AUTO_KEY)).toBe('0');
    h.rerender({ auto: offer('team:3') });
    expect(h.result.current.target).toBeNull();
    vi.restoreAllMocks();
  });
});
