/**
 * A sign-in in the user's Chrome, on the phone (`login.chromeSignIn`): two
 * choices and nothing else, and neither opens a window on the computer while
 * they're away from it.
 */

import type { AgentMessage, Approval, LoginRequest } from '@shipstudio/companion-protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ARM_MS } from '../src/components/ApprovalCard';
import { LoginCard } from '../src/components/LoginCard';
import * as session from '../src/lib/session';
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
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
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
jest.mock('../src/lib/session', () => ({
  call: jest.fn(() => Promise.resolve(null)),
  send: jest.fn(() => Promise.resolve()),
  currentTransport: () => null,
  secretRouteProblem: () => null,
  describeError: String,
}));

const login: LoginRequest = {
  service: 'other',
  title: 'Sanity Studio',
  site: 'acme.com',
  chromeSignIn: true,
  why: 'Add the two approved experts',
  abilities: [],
  options: [
    { id: 'browser', method: 'browser', label: 'Open it', detail: 'Brings acme.com forward.' },
    { id: 'claude_ai', method: 'claude_ai', label: 'Connect on claude.ai', detail: '' },
  ],
};

const show = async (requestId: string, over: Partial<LoginRequest> = {}) => {
  const approval: Approval = {
    requestId,
    title: 'Sign in to acme.com in your Chrome',
    detail: login.why,
    status: 'pending',
  };
  const message: AgentMessage = {
    id: requestId,
    agentId: 'ops',
    ts: 1,
    kind: 'approval',
    text: '',
    approval,
  };
  const view = await render(
    <LoginCard
      message={message}
      approval={approval}
      login={{ ...login, ...over }}
      agent={agent({ id: 'ops' })}
      onError={() => {}}
    />
  );
  await act(() => jest.advanceTimersByTime(ARM_MS + 50));
  return view;
};

const GO = 'Go to your computer and sign in';
const HOW = 'Tell me how to get in';

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setApp({ link: { kind: 'connected' } as never });
});

it('offers exactly the two choices: no Open it, no key, no other ways', async () => {
  await show('two');
  expect(screen.getAllByRole('button')).toHaveLength(2);
  expect(screen.getByText(GO)).toBeTruthy();
  expect(screen.getByText(HOW)).toBeTruthy();
});

it('going to the computer opens nothing there, and the card waits even after it is drawn again', async () => {
  const view = await show('go');
  await fireEvent.press(screen.getByText(GO));
  expect(session.call).not.toHaveBeenCalled();
  expect(screen.getByTestId('login-waiting-on-mac')).toBeTruthy();
  expect(screen.queryByText(GO)).toBeNull();
  expect(screen.getByText('Not now')).toBeTruthy();
  await view.unmount();
  await show('go');
  expect(screen.getByTestId('login-waiting-on-mac')).toBeTruthy();
});

it('asking how sends the agent one message and leaves the card open', async () => {
  await show('how');
  await act(async () => {
    await fireEvent.press(screen.getByText(HOW));
  });
  expect(session.send).toHaveBeenCalledTimes(1);
  expect(session.send).toHaveBeenCalledWith('ops', 'How do I get in to acme.com?');
  expect(session.call).not.toHaveBeenCalled();
  expect(screen.getByText(GO)).toBeTruthy();
});

it('once the tab is open on the computer, I’m signed in still answers from here', async () => {
  await show('opened', { flow: { state: 'waiting', option: 'browser', startedAt: 1 } });
  expect(screen.getByText('I’m signed in')).toBeTruthy();
  expect(screen.queryByText(GO)).toBeNull();
});
