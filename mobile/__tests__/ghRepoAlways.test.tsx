/**
 * A card whose Always is scoped to one repo and one action (`gh_repo_action`)
 * keeps its Always chip even when the call is high risk.
 */

import type { AgentMessage, Approval } from '@shipstudio/companion-protocol';
import { act, render, screen } from '@testing-library/react-native';
import { ARM_MS, ApprovalCard } from '../src/components/ApprovalCard';
import { setApp } from '../src/lib/store';
import { agent } from './helpers';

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
  };
});
jest.mock('expo-haptics', () => ({}));
jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('../src/lib/haptics', () => ({
  haptic: {
    light: jest.fn(),
    select: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  },
}));
const mockAnswer = jest.fn((..._a: unknown[]) => Promise.resolve(null));
jest.mock('../src/lib/session', () => ({
  answerApproval: (...a: unknown[]) => mockAnswer(...a),
  call: jest.fn(),
  describeError: String,
}));

const gh = (kind: 'gh_repo_action' | 'command_prefix', risk: 'high' | 'low'): Approval => ({
  requestId: 'req_gh',
  title: 'Comment on an issue',
  detail: 'gh issue comment 77 -R native-io-team/mogbot -b "Fixed."',
  status: 'pending',
  tool: 'Bash',
  risk,
  always: { kind, value: 'native-io-team/mogbot', label: 'comment on issues in native-io-team/mogbot' },
});
const message = (approval: Approval): AgentMessage => ({
  id: 'm1',
  agentId: 'fin',
  ts: 1,
  kind: 'approval',
  text: '',
  approval,
});

beforeEach(() => {
  jest.useFakeTimers();
  setApp({ link: { kind: 'connected' } as never });
});

async function show(a: Approval) {
  await render(
    <ApprovalCard message={message(a)} approval={a} agent={agent({ id: 'fin' })} onError={() => {}} />
  );
  await act(() => jest.advanceTimersByTime(ARM_MS + 50));
}

it('a high-risk card for one repo’s issue comments still offers Always allow, with the repo named', async () => {
  await show(gh('gh_repo_action', 'high'));
  expect(screen.getByTestId('always-allow')).toBeTruthy();
  expect(screen.getByText(/native-io-team\/mogbot/)).toBeTruthy();
});

it('the repo in the Always chip wraps instead of being cut with an ellipsis', async () => {
  await show(gh('gh_repo_action', 'high'));
  const label = screen.getByText(/Always allow comment on issues in native-io-team\/mogbot/);
  expect(label.props.numberOfLines).toBeGreaterThan(1);
});

it('a high-risk card of any other kind keeps Always behind ⋯', async () => {
  await show(gh('command_prefix', 'high'));
  expect(screen.queryByTestId('always-allow')).toBeNull();
});
