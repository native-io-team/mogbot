/**
 * The unfolded layout (`lib/zones.ts`, `components/AgentRail.tsx`,
 * `app/(tabs)/agents`): three zones from 800 × 600, the chat ending on the
 * window's centre line, a rail whose keys say their state, and the whole
 * list a tap away.
 */

import type { Agent } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen } from '@testing-library/react-native';
import Agents from '../src/app/(tabs)/agents/index';
import { AgentRail, railLabel, railState } from '../src/components/AgentRail';
import { setApp } from '../src/lib/store';
import { zones } from '../src/lib/theme';
import { agentsLayout, foldsInto, setPickedAgent, zoneWidths, ZONES_AT } from '../src/lib/zones';
import { agent } from './helpers';

const mockPush = jest.fn();
const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: mockNavigate, back: jest.fn(), replace: jest.fn() }),
  useFocusEffect: (run: () => void) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(run, []);
  },
  Stack: { Screen: () => null },
  Link: Object.assign(({ children }: { children: unknown }) => children, {
    Trigger: ({ children }: { children: unknown }) => children,
    Menu: () => null,
    MenuAction: () => null,
  }),
}));
jest.mock('react-native-reanimated', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  for (const k of ['duration', 'delay', 'springify', 'damping', 'mass']) preset[k] = () => preset;
  return {
    __esModule: true,
    default: { View: RN.View, FlatList: RN.FlatList },
    FadeIn: preset,
    FadeOut: preset,
    FadeInDown: preset,
    LinearTransition: preset,
    interpolate: () => 0,
    useAnimatedStyle: () => ({}),
    useSharedValue: (v: number) => ({ value: v }),
    withTiming: (v: number) => v,
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: RN.View };
});
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/session', () => ({
  AHEAD: { background: true },
  canCall: () => false,
  describeError: String,
  call: jest.fn(),
  loadLatest: jest.fn(() => Promise.resolve()),
}));
jest.mock('../src/lib/quota', () => ({ useQuotaLines: () => [] }));
jest.mock('../src/lib/glance', () => ({ useGlance: () => null }));
jest.mock('../src/components/ChatView', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ChatView: ({ id, pages }: { id: string; pages?: boolean }) => (
      <View testID={`chat-${id}`} accessibilityHint={pages === false ? 'no pages' : 'pages'} />
    ),
  };
});
jest.mock('../src/components/ActivityPane', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { ActivityPane: ({ agentId }: { agentId: string }) => <View testID={`pane-${agentId}`} /> };
});
jest.mock('../src/components/ConnectionPill', () => ({
  ConnectionBar: () => null,
  LinkProblem: () => null,
  useLinkState: () => null,
  useNow: () => Date.now(),
}));
jest.mock('../src/components/AgentKey', () => ({ AgentKey: () => null }));
jest.mock('../src/components/agent', () => ({ Spinner: () => null, StatusMark: () => null }));

const chief = agent({ id: 'chief', name: 'Chief of Staff', isMain: true });
const qa = agent({
  id: 'qa',
  name: 'QA 2',
  isMain: false,
  status: { state: 'working', activity: 'Running the Cypress tests', since: 1 },
});
const design = agent({ id: 'design', name: 'Designer', isMain: false, pendingApprovals: 1 });

const rn = jest.requireActual<typeof import('react-native')>('react-native');
const size = (width: number, height: number) =>
  jest.spyOn(rn, 'useWindowDimensions').mockReturnValue({ width, height, scale: 3, fontScale: 1 });

beforeEach(() => {
  mockPush.mockClear();
  mockNavigate.mockClear();
  setPickedAgent(null);
  setApp({
    overview: { agents: [chief, qa, design], engineReady: true, engines: [] } as never,
    link: { kind: 'connected' } as never,
    welcome: { methods: [] } as never,
    rooms: [],
    chats: {},
    teamSetup: null,
  });
});

describe('which layout a window gets', () => {
  it('is one pane on a phone and a cover screen', () => {
    expect(agentsLayout(410, 900)).toBe('single');
    expect(agentsLayout(699, 900)).toBe('single');
  });
  it('is the list beside the chat from 700 to 799', () => {
    expect(agentsLayout(700, 900)).toBe('split');
    expect(agentsLayout(ZONES_AT - 1, 900)).toBe('split');
  });
  it('is three zones from 800: an unfolded Pixel Fold, a tablet', () => {
    expect(agentsLayout(ZONES_AT, 600)).toBe('zones');
    expect(agentsLayout(840, 1000)).toBe('zones');
  });
  it('stays one pane when wide but short (a phone on its side)', () => {
    expect(agentsLayout(900, 420)).toBe('single');
    expect(agentsLayout(840, 599)).toBe('single');
  });
  it('ends the chat on the centre line, so nothing lies across a fold', () => {
    const z = zoneWidths(840);
    expect(z.rail).toBe(zones.rail);
    expect(z.rail + z.chat).toBe(420);
    expect(z.activity).toBe(420);
    const odd = zoneWidths(841, 20);
    expect(odd.rail + odd.chat + odd.activity).toBe(841);
  });
  it('folding with a chat picked carries on in it; nothing picked, nothing pushed', () => {
    expect(foldsInto('zones', 'single', 'qa')).toBe('qa');
    expect(foldsInto('split', 'single', 'qa')).toBe('qa');
    expect(foldsInto('zones', 'single', null)).toBeNull();
    expect(foldsInto('zones', 'split', 'qa')).toBeNull();
    expect(foldsInto('single', 'zones', 'qa')).toBeNull();
  });
});

describe('the rail', () => {
  it('says each key’s state: needing you outranks working', () => {
    expect(railState(qa)).toBe('working');
    expect(railState(design)).toBe('needs you');
    expect(railState(chief)).toBe('idle');
    expect(railState({ ...qa, pendingApprovals: 2 } as Agent)).toBe('needs you');
    expect(railLabel('QA 2', 'working')).toBe('QA 2, working');
  });

  it('labels every key with its name and state, on a 44pt target', async () => {
    const onPick = jest.fn();
    await render(
      <AgentRail
        agents={[chief, qa, design]}
        selected="qa"
        live
        width={64}
        onPick={onPick}
        onRoom={() => {}}
        onOpenList={() => {}}
      />
    );
    expect(screen.getByLabelText('Chief of Staff, idle')).toBeTruthy();
    expect(screen.getByLabelText('Designer, needs you')).toBeTruthy();
    const key = screen.getByLabelText('QA 2, working');
    expect(key.props.accessibilityState).toMatchObject({ selected: true });
    const style = rn.StyleSheet.flatten(key.props.style as never) as {
      width: number;
      height: number;
    };
    expect(style.width).toBeGreaterThanOrEqual(44);
    expect(style.height).toBeGreaterThanOrEqual(44);
    await fireEvent.press(screen.getByLabelText('Designer, needs you'));
    expect(onPick).toHaveBeenCalledWith('design');
  });
});

describe('the Agents tab', () => {
  it('at 840 × 1000 shows rail, chat without its pages, and Activity', async () => {
    size(840, 1000);
    await render(<Agents />);
    expect(screen.getByTestId('agent-rail')).toBeTruthy();
    expect(screen.getByTestId('chat-chief').props.accessibilityHint).toBe('no pages');
    expect(screen.getByTestId('pane-chief')).toBeTruthy();
    // The full list isn't drawn until asked for.
    expect(screen.queryByTestId('agents-drawer')).toBeNull();
  });

  it('a key picks its chat and its Activity', async () => {
    size(840, 1000);
    await render(<Agents />);
    await fireEvent.press(screen.getByTestId('rail-qa'));
    expect(screen.getByTestId('chat-qa')).toBeTruthy();
    expect(screen.getByTestId('pane-qa')).toBeTruthy();
  });

  it('opens the whole list over the left half: Needs you, agents, New agent', async () => {
    size(840, 1000);
    await render(<Agents />);
    await fireEvent.press(screen.getByLabelText('Show all agents'));
    const drawer = screen.getByTestId('agents-drawer');
    expect(rn.StyleSheet.flatten(drawer.props.style as never)).toMatchObject({ width: 420 });
    expect(screen.getByLabelText('Needs you · 1')).toBeTruthy();
    expect(screen.getByText('1 needs you')).toBeTruthy();
    expect(screen.getByText('New agent')).toBeTruthy();
    // Picking there closes it.
    await fireEvent.press(screen.getByText('Designer'));
    expect(screen.queryByTestId('agents-drawer')).toBeNull();
    expect(screen.getByTestId('chat-design')).toBeTruthy();
  });

  it('at 760 keeps the list beside a chat that has its pages', async () => {
    size(760, 1000);
    await render(<Agents />);
    expect(screen.queryByTestId('agent-rail')).toBeNull();
    expect(screen.getByTestId('chat-chief').props.accessibilityHint).toBe('pages');
    expect(screen.queryByTestId('pane-chief')).toBeNull();
    expect(screen.getByText('QA 2')).toBeTruthy();
  });

  it('at 410 is the list alone', async () => {
    size(410, 900);
    await render(<Agents />);
    expect(screen.queryByTestId('agent-rail')).toBeNull();
    expect(screen.queryByTestId('chat-chief')).toBeNull();
  });

  it('folding with a chat picked pushes that chat', async () => {
    size(840, 1000);
    const view = await render(<Agents />);
    await fireEvent.press(screen.getByTestId('rail-qa'));
    size(410, 900);
    await view.rerender(<Agents />);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/chat/[id]', params: { id: 'qa' } });
  });
});
