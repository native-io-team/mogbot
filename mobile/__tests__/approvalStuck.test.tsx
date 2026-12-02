/**
 * Issue 116: a Deny the Mac never answered left its card busy with nothing
 * said, and every tap after it was dropped. The card now says it is still
 * waiting, and frees its buttons after the bound, so a tap goes out again
 * (the Mac takes one answer per card and answers a repeat "Already answered").
 */

import type { AgentMessage } from '@shipstudio/companion-protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  ANSWER_BOUND_MS,
  ANSWER_STILL_MS,
  ARM_MS,
  ApprovalCard,
} from '../src/components/ApprovalCard';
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
jest.mock('../src/lib/session', () => ({
  answerApproval: jest.fn(() => new Promise<null>(() => {})),
  call: jest.fn(),
  describeError: String,
}));
const mockAnswer = jest.requireMock<{ answerApproval: jest.Mock }>(
  '../src/lib/session'
).answerApproval;

const approval = {
  requestId: 'r1',
  title: 'Run the thing',
  detail: '',
  status: 'pending',
} as never;
const message = {
  id: 'm',
  agentId: 'a',
  ts: 1,
  kind: 'approval',
  text: '',
  approval,
} as AgentMessage;

beforeEach(() => {
  jest.useFakeTimers();
  mockAnswer.mockClear();
  setApp({ link: { kind: 'connected' } as never });
});
afterEach(() => jest.useRealTimers());

it('says it is still waiting, then frees Deny so a second tap goes out', async () => {
  await render(
    <ApprovalCard message={message} approval={approval} agent={agent()} onError={jest.fn()} />
  );
  await act(() => jest.advanceTimersByTime(ARM_MS + 50));
  await act(async () => fireEvent.press(screen.getByText('Deny')));
  expect(mockAnswer).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Still waiting for your Mac…')).toBeNull();

  await act(() => jest.advanceTimersByTime(ANSWER_STILL_MS + 10));
  expect(screen.getByText('Still waiting for your Mac…')).toBeTruthy();

  await act(() => jest.advanceTimersByTime(ANSWER_BOUND_MS - ANSWER_STILL_MS));
  await act(async () => fireEvent.press(screen.getByText('Deny')));
  expect(mockAnswer).toHaveBeenCalledTimes(2);
});

it('a Deny that settles late leaves the busy look of a newer Deny alone', async () => {
  let settle: () => void = () => {};
  mockAnswer.mockImplementationOnce(
    () => new Promise<null>((resolve) => (settle = () => resolve(null)))
  );
  const denyBusy = () =>
    !!screen.getByRole('button', { name: 'Deny' }).props.accessibilityState?.busy;
  await render(
    <ApprovalCard message={message} approval={approval} agent={agent()} onError={jest.fn()} />
  );
  await act(() => jest.advanceTimersByTime(ARM_MS + 50));
  await act(async () => fireEvent.press(screen.getByText('Deny')));
  await act(() => jest.advanceTimersByTime(ANSWER_BOUND_MS + 10));
  // The first tap's bound freed the card; the second tap is now in flight.
  await act(async () => fireEvent.press(screen.getByText('Deny')));
  expect(mockAnswer).toHaveBeenCalledTimes(2);
  expect(denyBusy()).toBe(true);
  // The first answer finally comes back: the newer tap still shows busy.
  await act(async () => settle());
  expect(denyBusy()).toBe(true);
});
