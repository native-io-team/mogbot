/**
 * The Activity pane (`components/ActivityPane.tsx`): Needs you, Now, Done,
 * in that order, a part with nothing in it not drawn. A waiting card is the
 * chat's own card and is answered through the chat's own call. On the Chief
 * of Staff's chat it is the team: one row per agent at work, and a row opens
 * that agent's steps with a way back. Done rows open their steps in place.
 */

import type { AgentMessage, Approval, TurnWork } from '@shipstudio/companion-protocol';
import {
  NOTHING_TO_SHOW_YET,
  TEAM_QUIET,
} from '@shipstudio/companion-protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ActivityPane, useActivityCount } from '../src/components/ActivityPane';
import { ARM_MS } from '../src/components/ApprovalCard';
import { needsCount, paneNeeds } from '../src/lib/activityPane';
import { setApp } from '../src/lib/store';
import { agent, msg } from './helpers';

const mockAnswer = jest.fn<Promise<null>, unknown[]>(() => Promise.resolve(null));
const mockLoad = jest.fn<Promise<void>, unknown[]>(() => Promise.resolve());
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useIsFocused: () => true,
}));
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  preset.delay = () => preset;
  return {
    __esModule: true,
    default: { View },
    FadeIn: preset,
    FadeOut: preset,
    LinearTransition: preset,
    useReducedMotion: () => false,
  };
});
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/haptics', () => ({
  haptic: {
    light: jest.fn(),
    select: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock('../src/lib/moving', () => ({ useReduceMotion: () => true, useShowing: () => true }));
jest.mock('../src/lib/session', () => ({
  AHEAD: { background: true },
  answerApproval: (...args: unknown[]) => mockAnswer(...args),
  loadLatest: (...args: unknown[]) => mockLoad(...args),
  call: jest.fn(() => Promise.reject(new Error('not served'))),
  canCall: () => false,
  describeError: String,
  stop: jest.fn(() => Promise.resolve(true)),
}));
jest.mock('../src/components/AgentKey', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { AgentKey: ({ name }: { name: string }) => <View testID={`key-${name}`} /> };
});
jest.mock('../src/components/attachments', () => ({ Attachments: () => null }));
jest.mock('../src/components/Shimmer', () => ({
  Shimmer: ({ children }: { children: React.ReactNode }) => children,
}));
// The chat's row for a card is the card itself: the real one, with its real answers.
jest.mock('../src/components/chat', () => {
  const { ApprovalCard } = jest.requireActual<typeof import('../src/components/ApprovalCard')>(
    '../src/components/ApprovalCard'
  );
  return {
    MessageRow: ({
      message,
      agent: owner,
      onError,
    }: {
      message: AgentMessage;
      agent: ReturnType<typeof agent>;
      onError: (t: string) => void;
    }) => (
      <ApprovalCard message={message} approval={message.approval!} agent={owner} onError={onError} />
    ),
  };
});

const NOW = new Date();
NOW.setHours(15, 0, 0, 0);
const T = NOW.getTime();
const MIN = 60_000;

const work = (over: Partial<TurnWork> = {}): TurnWork => ({
  startedAt: T - 5 * MIN,
  stepCount: 2,
  steps: [
    { at: T - 5 * MIN + 9000, kind: 'read', label: 'Read pricing.cy.ts' },
    { at: T - 4 * MIN, kind: 'edit', label: 'Edited PricingTable.tsx' },
  ],
  fileCount: 0,
  ...over,
});

const push: Approval = {
  requestId: 'req_push',
  title: 'Push the pricing fix?',
  detail: 'git push origin pricing-fix',
  status: 'pending',
  tool: 'Bash',
  risk: 'high',
};
const card = (agentId: string, approval: Approval = push): AgentMessage =>
  msg(`card-${agentId}`, T - MIN, { agentId, kind: 'approval', text: '', approval });

const finished = (agentId: string, id: string, ago: number, text: string): AgentMessage[] => [
  msg(`${id}-ask`, T - ago - 4 * MIN - 1000, { agentId, kind: 'user', text }),
  msg(id, T - ago, {
    agentId,
    text: 'All green.',
    work: work({ startedAt: T - ago - 4 * MIN, endedAt: T - ago, stepCount: 2 }),
  }),
];

const qa = (over = {}) =>
  agent({
    id: 'qa',
    name: 'QA 2',
    isMain: false,
    status: {
      state: 'working',
      activity: 'Running the Cypress tests',
      since: T - 5 * MIN,
      work: work({ engine: 'Claude Code', model: 'claude-opus-4-6' }),
    },
    ...over,
  });
const chief = agent({ id: 'chief', name: 'Chief of Staff', isMain: true });
const ops = agent({ id: 'ops', name: 'Ops', isMain: false });

function state(agents: ReturnType<typeof agent>[], chats: Record<string, AgentMessage[]>) {
  setApp({
    overview: { agents, engineReady: true, engines: [] } as never,
    link: { kind: 'connected' } as never,
    welcome: null,
    teamSetup: null,
    chats: Object.fromEntries(
      Object.entries(chats).map(([k, messages]) => [k, { messages, loaded: true, more: false }])
    ) as never,
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: T });
  mockAnswer.mockClear();
  mockLoad.mockClear();
  mockPush.mockClear();
});
afterEach(() => jest.useRealTimers());

describe('an agent’s Activity', () => {
  it('lists Needs you, Now and Done, in that order', async () => {
    state(
      [qa({ pendingApprovals: 1 })],
      { qa: [...finished('qa', 'links', 60 * MIN, 'Links check'), card('qa')] }
    );
    await render(<ActivityPane agentId="qa" />);
    const drawn = JSON.stringify(screen.toJSON());
    const at = ['activity-needs', 'activity-now', 'activity-done'].map((id) =>
      drawn.indexOf(`"testID":"${id}"`)
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(screen.getByText('Push the pricing fix?')).toBeTruthy();
    expect(screen.getByText('Read pricing.cy.ts')).toBeTruthy();
    expect(screen.getByText('2 steps · Claude Code · Opus')).toBeTruthy();
    expect(screen.getByText('Links check · 4 min')).toBeTruthy();
  });

  it('answers the waiting card right there, through the chat’s own call', async () => {
    state([qa({ pendingApprovals: 1 })], { qa: [card('qa')] });
    await render(<ActivityPane agentId="qa" />);
    await act(() => jest.advanceTimersByTime(ARM_MS + 50));
    await fireEvent.press(screen.getByText('Allow'));
    expect(mockAnswer).toHaveBeenCalledTimes(1);
    expect(mockAnswer.mock.calls[0].slice(0, 3)).toEqual(['qa', 'req_push', true]);
  });

  it('draws no part that is empty, and says so when there is nothing at all', async () => {
    state([agent({ id: 'qa', name: 'QA 2', isMain: false })], { qa: [] });
    await render(<ActivityPane agentId="qa" />);
    expect(screen.queryByTestId('activity-needs')).toBeNull();
    expect(screen.queryByTestId('activity-now')).toBeNull();
    expect(screen.queryByTestId('activity-done')).toBeNull();
    expect(screen.getByText(NOTHING_TO_SHOW_YET)).toBeTruthy();
  });

  it('has its own header only where asked: name, status and Stop', async () => {
    state([qa()], { qa: [] });
    const view = await render(<ActivityPane agentId="qa" />);
    expect(screen.queryByTestId('activity-status')).toBeNull();
    // Without a header, Stop sits on the Now line.
    expect(screen.getByText('Stop')).toBeTruthy();
    await view.rerender(<ActivityPane agentId="qa" header />);
    expect(screen.getByTestId('activity-status').props.children).toMatch(/^Working · 5m/);
    expect(screen.getAllByText('Stop')).toHaveLength(1);
  });

  it('opens a finished turn’s steps in place, and folds them again', async () => {
    state([agent({ id: 'qa', name: 'QA 2', isMain: false })], {
      qa: finished('qa', 'links', 60 * MIN, 'Links check'),
    });
    await render(<ActivityPane agentId="qa" />);
    const row = screen.getByTestId('activity-done-links');
    expect(row.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByText('Read pricing.cy.ts')).toBeNull();
    await fireEvent.press(row);
    expect(screen.getByTestId('activity-done-links').props.accessibilityState).toMatchObject({
      expanded: true,
    });
    expect(screen.getByText('Read pricing.cy.ts')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('activity-done-links'));
    expect(screen.queryByText('Read pricing.cy.ts')).toBeNull();
  });

  it('opened on a finished turn, shows that turn open', async () => {
    const lines = finished('qa', 'links', 60 * MIN, 'Links check');
    state([agent({ id: 'qa', name: 'QA 2', isMain: false })], { qa: lines });
    await render(
      <ActivityPane agentId="qa" turn={{ agentId: 'qa', startedAt: lines[1].work!.startedAt }} />
    );
    expect(screen.getByTestId('activity-done-links').props.accessibilityState).toMatchObject({
      expanded: true,
    });
  });

  it('leaves out a turn from another day', async () => {
    state([agent({ id: 'qa', name: 'QA 2', isMain: false })], {
      qa: finished('qa', 'old', 30 * 60 * MIN, 'Yesterday’s check'),
    });
    await render(<ActivityPane agentId="qa" />);
    expect(screen.queryByTestId('activity-done')).toBeNull();
  });
});

describe('every kind of card that waits is in Needs you', () => {
  const login: Approval = {
    requestId: 'req_login',
    title: 'QA 2 needs your LinkedIn',
    detail: 'Post the release notes on the company page',
    status: 'pending',
    login: {
      service: 'linkedin',
      title: 'LinkedIn',
      why: 'Post the release notes on the company page',
      abilities: [{ id: 'read', label: 'Read your feed' }],
      options: [],
    },
  } as unknown as Approval;
  const loginLine = msg('card-login', T - MIN, {
    agentId: 'qa',
    kind: 'approval',
    text: '',
    approval: login,
  });

  it('a login card is listed and drawn as the chat draws it', async () => {
    state([qa({ pendingApprovals: 1 })], { qa: [loginLine] });
    await render(<ActivityPane agentId="qa" />);
    expect(screen.getByTestId('activity-needs')).toBeTruthy();
    expect(screen.getByText('QA 2 needs your LinkedIn')).toBeTruthy();
  });

  it('a chat read from the Mac shows its pending cards whatever the list’s count says', () => {
    const a = qa({ pendingApprovals: 0 });
    const read = paneNeeds([a], { qa: { messages: [loginLine], loaded: true } }, 'qa');
    expect(read.map((i) => i.key)).toEqual(['card-login']);
    // From the phone's cache the Mac's fresher count still wins: it may be answered.
    const cached = paneNeeds([a], { qa: { messages: [loginLine], loaded: false } }, 'qa');
    expect(cached).toEqual([]);
  });
});

describe('several things waiting', () => {
  const ask = (n: number): AgentMessage =>
    msg(`card-${n}`, T - (10 - n) * MIN, {
      agentId: 'qa',
      kind: 'approval',
      text: '',
      approval: { ...push, requestId: `req_${n}`, title: `Push branch ${n}?` },
    });

  it('opens one card, lists two more in a line each, and folds the rest', async () => {
    state([qa({ pendingApprovals: 5 })], { qa: [1, 2, 3, 4, 5].map(ask) });
    await render(<ActivityPane agentId="qa" />);
    expect(screen.getAllByTestId('card-actions')).toHaveLength(1);
    expect(screen.getByText('Push branch 1?')).toBeTruthy();
    expect(screen.getByTestId('activity-need-card-2')).toBeTruthy();
    expect(screen.getByTestId('activity-need-card-3')).toBeTruthy();
    expect(screen.queryByTestId('activity-need-card-4')).toBeNull();
    await fireEvent.press(screen.getByText('Show 2 more'));
    expect(screen.getByTestId('activity-need-card-5')).toBeTruthy();
    expect(screen.getAllByTestId('card-actions')).toHaveLength(1);
  });

  it('a line opens as the card, with its own answers', async () => {
    state([qa({ pendingApprovals: 3 })], { qa: [1, 2, 3].map(ask) });
    await render(<ActivityPane agentId="qa" />);
    await fireEvent.press(screen.getByTestId('activity-need-card-3'));
    expect(screen.getByText('Push branch 3?')).toBeTruthy();
    expect(screen.getByTestId('activity-need-card-1')).toBeTruthy();
    await act(() => jest.advanceTimersByTime(ARM_MS + 50));
    await fireEvent.press(screen.getByText('Allow'));
    expect(mockAnswer.mock.calls[0].slice(0, 3)).toEqual(['qa', 'req_3', true]);
  });
});

describe('the Chief of Staff’s Activity is the team', () => {
  const design = agent({ id: 'design', name: 'Designer', isMain: false, pendingApprovals: 1 });
  const team = () =>
    state([chief, qa(), design, ops], {
      chief: [],
      design: [card('design')],
      ops: finished('ops', 'deploy', 30 * MIN, 'Deploy staging'),
    });

  it('names whose card it is, lists who is working, and what the team finished', async () => {
    team();
    await render(<ActivityPane agentId="chief" header />);
    expect(screen.getAllByText('Team').length).toBeGreaterThan(0);
    expect(screen.getByTestId('activity-status').props.children).toBe('1 working');
    expect(screen.getByText('Push the pricing fix?')).toBeTruthy();
    expect(screen.getByText('Designer')).toBeTruthy();
    expect(screen.getByTestId('activity-team-qa')).toBeTruthy();
    expect(screen.queryByTestId('activity-team-ops')).toBeNull();
    expect(screen.getByText('Running the Cypress tests · 5m')).toBeTruthy();
    expect(screen.getByText('Ops · All green. · 4 min')).toBeTruthy();
  });

  it('answers a teammate’s card for that teammate', async () => {
    team();
    await render(<ActivityPane agentId="chief" />);
    await act(() => jest.advanceTimersByTime(ARM_MS + 50));
    await fireEvent.press(screen.getByText('Deny'));
    expect(mockAnswer.mock.calls[0].slice(0, 3)).toEqual(['design', 'req_push', false]);
  });

  it('a row opens that agent’s steps, with a way back to the team', async () => {
    team();
    await render(<ActivityPane agentId="chief" />);
    expect(screen.queryByText('Read pricing.cy.ts')).toBeNull();
    await fireEvent.press(screen.getByTestId('activity-team-qa'));
    expect(screen.getByText('Read pricing.cy.ts')).toBeTruthy();
    expect(screen.queryByTestId('activity-team-qa')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Back to the team'));
    expect(screen.getByTestId('activity-team-qa')).toBeTruthy();
  });

  it('says so when nothing needs you and nobody is working', async () => {
    state([chief, ops], { chief: [], ops: [] });
    await render(<ActivityPane agentId="chief" />);
    expect(screen.getByText(TEAM_QUIET)).toBeTruthy();
  });

  it('reads once the chat of a teammate whose card isn’t here yet', async () => {
    setApp({
      overview: { agents: [chief, qa({ pendingApprovals: 1 })], engineReady: true } as never,
      link: { kind: 'connected' } as never,
      chats: {},
    });
    const view = await render(<ActivityPane agentId="chief" />);
    await view.rerender(<ActivityPane agentId="chief" />);
    expect(mockLoad.mock.calls.filter((c) => c[0] === 'qa')).toHaveLength(1);
    // No card to show yet: one line, and the way to its chat.
    await fireEvent.press(screen.getByText('Open chat'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/chat/[id]', params: { id: 'qa' } });
  });
});

describe('what the Activity page counts', () => {
  it('counts cards that hold an agent up, never an offer to save a skill', () => {
    const offer = card('qa', { ...push, requestId: 'req_skill', skill: { name: 'x' } as never });
    const items = paneNeeds(
      [qa({ pendingApprovals: 1 })],
      { qa: { messages: [{ ...offer, id: 'offer' }, card('qa')] } },
      'qa'
    );
    expect(items.map((i) => i.key)).toEqual(['card-qa', 'offer']);
    expect(needsCount(items)).toBe(1);
  });

  it('in a room’s thread, lists only that agent’s cards', () => {
    const items = paneNeeds(
      [qa({ pendingApprovals: 1 })],
      { 'room:r': { messages: [card('qa'), card('ops')] } },
      'qa',
      null,
      { agentId: 'qa', key: 'room:r' }
    );
    expect(items.map((i) => i.key)).toEqual(['card-qa']);
  });

  it('is the team’s on the Chief’s chat', async () => {
    state([chief, qa({ pendingApprovals: 1 })], { chief: [], qa: [card('qa')] });
    const seen: number[] = [];
    const Probe = ({ id }: { id: string }) => {
      seen.push(useActivityCount(id));
      return null;
    };
    await render(<Probe id="chief" />);
    expect(seen.at(-1)).toBe(1);
  });
});
