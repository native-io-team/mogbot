import { render } from '@testing-library/react-native';
import type { Agent } from '@shipstudio/companion-protocol';
import { ChiefTopRequest } from '../src/components/ChiefTopRequest';
import { useApp } from '../src/lib/store';

const mockLoadLatest = jest.fn((..._: unknown[]) => Promise.resolve());
jest.mock('../src/lib/session', () => ({
  AHEAD: 30,
  canCall: () => true,
  describeError: String,
  answerApproval: jest.fn(),
  loadLatest: (...a: unknown[]) => mockLoadLatest(...a),
}));
// The slot draws nothing here (no chat read yet): only its reading is under test.
jest.mock('../src/components/ApprovalCard', () => ({ ApprovalCard: () => null }));
jest.mock('../src/components/AgentKey', () => ({ AgentKey: () => null }));
jest.mock('../src/components/surfaces', () => ({ Card: () => null, TextAction: () => null }));
jest.mock('../src/components/ui', () => ({ Button: () => null, T: () => null }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), navigate: jest.fn() }) }));

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({
    id,
    name: id,
    color: 'teal',
    pendingApprovals: 0,
    unread: 0,
    lastActivityAt: 1,
    status: { state: 'idle' },
    ...over,
  }) as unknown as Agent;

describe('the Chief’s slot on a cold launch', () => {
  beforeEach(() => {
    mockLoadLatest.mockClear();
    useApp.setState({
      link: { kind: 'connected', route: 'tailscale' } as never,
      overview: {
        agents: [agent('chief', { isMain: true } as never), agent('ops', { pendingApprovals: 1 })],
      } as never,
      chats: {},
    });
  });

  // Launch opens on the Chief's chat and Agents never shows: the slot itself
  // must read the waiting agent's chat, or it stays empty until Agents is visited.
  it('reads the chat of an agent waiting on you that it has not read yet', async () => {
    await render(<ChiefTopRequest chiefId="chief" onError={() => {}} />);
    expect(mockLoadLatest).toHaveBeenCalledWith('ops', 30);
    expect(mockLoadLatest).not.toHaveBeenCalledWith('chief', expect.anything());
  });

  it('reads nothing while the link is down', async () => {
    useApp.setState({ link: { kind: 'reconnecting', attempt: 1, lastSeenAt: 0 } as never });
    await render(<ChiefTopRequest chiefId="chief" onError={() => {}} />);
    expect(mockLoadLatest).not.toHaveBeenCalled();
  });
});
