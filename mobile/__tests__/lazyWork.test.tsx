/**
 * A finished turn under its reply: one "Worked …" line that opens the sheet.
 * On a page that left its steps out (`stepsOmitted`) nothing is read until
 * the sheet is open, then its own steps are read once; a page from an older
 * Mac (steps inline) shows them without asking for anything.
 */

import type { AgentMessage, TurnWork, WelcomeFrame } from '@shipstudio/companion-protocol';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { FinishedSteps, WorkLine } from '../src/components/work';
import { agent } from './helpers';
import { setApp } from '../src/lib/store';
import { resetTurnStepsForTests } from '../src/lib/turnSteps';

const mockCall = jest.fn<Promise<unknown>, [string, unknown]>();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('../src/lib/useClock', () => ({ useClock: () => 0 }));
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  return { __esModule: true, default: { View }, FadeIn: preset };
});
jest.mock('../src/components/TypingDots', () => ({ TypingDots: () => null }));
jest.mock('../src/components/attachments', () => ({ Attachments: () => null }));
jest.mock('../src/components/Shimmer', () => ({
  Shimmer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../src/components/AgentKey', () => ({ AgentKey: () => null }));
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/haptics', () => ({
  haptic: { light: jest.fn(), select: jest.fn(), success: jest.fn(), error: jest.fn() },
}));
jest.mock('../src/lib/session', () => ({
  describeError: String,
  call: (method: string, params: unknown) => mockCall(method, params),
  canCall: (method: string) =>
    jest
      .requireActual<typeof import('../src/lib/store')>('../src/lib/store')
      .getApp()
      .welcome?.methods.includes(method as never) ?? false,
  stop: jest.fn(() => Promise.resolve(true)),
}));

const full: TurnWork = {
  startedAt: 0,
  endedAt: 6 * 60_000,
  stepCount: 2,
  fileCount: 1,
  files: ['Hero.tsx'],
  steps: [
    { at: 2_000, kind: 'read', label: 'Read Hero.tsx' },
    { at: 40_000, kind: 'edit', label: 'Edited Hero.tsx' },
  ],
};
const folded: TurnWork = { ...full, steps: [], stepsOmitted: true };
const reply = (work: TurnWork): AgentMessage => ({
  id: 'r1',
  agentId: 'acme',
  ts: 6 * 60_000,
  kind: 'agent',
  text: 'Done',
  work,
});

beforeEach(() => {
  mockCall.mockReset();
  resetTurnStepsForTests();
  setApp({ welcome: { methods: ['agents.workSteps'], features: [] } as unknown as WelcomeFrame });
});

const acme = agent({ id: 'acme', name: 'Acme Site' });
const opened = (work: TurnWork) => (
  <FinishedSteps agent={acme} message={reply(work)} work={work} onError={jest.fn()} />
);

it('is one line under the reply that opens the sheet, and reads nothing itself', async () => {
  await render(<WorkLine message={reply(folded)} work={folded} />);
  expect(mockCall).not.toHaveBeenCalled();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Worked 6 min · 2 steps · edited 1 file' })
  );
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/activity',
    params: { agentId: 'acme', startedAt: '0' },
  });
  // Nothing unfolds in the chat.
  expect(screen.queryByText('Read Hero.tsx')).toBeNull();
  expect(mockCall).not.toHaveBeenCalled();
});

it('reads its own steps once, when the sheet opens', async () => {
  mockCall.mockResolvedValue({ work: full });
  const { rerender } = await render(opened(folded));
  expect(await screen.findByText('Read Hero.tsx')).toBeTruthy();
  // The step, and the files it edited under the list.
  expect(screen.getAllByText('Edited Hero.tsx')).toHaveLength(2);
  expect(screen.queryByText(/earlier steps/)).toBeNull();
  expect(mockCall).toHaveBeenCalledWith('agents.workSteps', { agentId: 'acme', messageId: 'r1' });
  await rerender(opened(folded));
  expect(mockCall).toHaveBeenCalledTimes(1);
});

it('shows a timeline that came with its steps without asking', async () => {
  await render(opened(full));
  expect(screen.getByText('Read Hero.tsx')).toBeTruthy();
  expect(mockCall).not.toHaveBeenCalled();
});

it('says when it couldn’t read them, and tries again', async () => {
  mockCall.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ work: null });
  await render(opened(folded));
  expect(await screen.findByText('Couldn’t read the steps.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Its steps are no longer kept.')).toBeTruthy();
});
