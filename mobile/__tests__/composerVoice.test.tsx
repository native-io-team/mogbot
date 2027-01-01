/**
 * A second voice message while the first still waits for the computer's
 * better words (issue 77): the held one goes as it is, and the mic listens
 * for a new one, never writing into the held message. Same harness as
 * composer.test.tsx, with the dictation hook stood in for.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Composer } from '../src/components/Composer';
import { setApp } from '../src/lib/store';
import { agent } from './helpers';
import { holdTidying, letGoHeld } from '../src/lib/session';

jest.mock('react-native-gesture-handler', () => require('./gestureStub').gestureHandler());
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));
jest.mock('react-native-reanimated', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  for (const k of ['duration', 'delay', 'springify', 'damping', 'mass']) preset[k] = () => preset;
  return {
    __esModule: true,
    default: { View: RN.View, FlatList: RN.FlatList, Text: RN.Text },
    FadeIn: preset,
    FadeOut: preset,
    ZoomIn: preset,
    ZoomOut: preset,
    LinearTransition: preset,
    cancelAnimation: () => {},
    useReducedMotion: () => true,
    useSharedValue: (v: unknown) => ({ value: v, get: () => v, set: () => {} }),
    useAnimatedStyle: () => ({}),
    useFrameCallback: () => {},
    withRepeat: (v: unknown) => v,
    withSequence: (v: unknown) => v,
    withTiming: (v: unknown) => v,
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../src/lib/session', () => ({
  describeError: String,
  send: jest.fn(() => Promise.resolve()),
  stop: jest.fn(() => Promise.resolve()),
  upload: jest.fn(() => Promise.resolve()),
  holdTidying: jest.fn(() => 'held-1'),
  isHeld: jest.fn(() => true),
  letGoHeld: jest.fn(),
  setHeldText: jest.fn(),
  discardPending: jest.fn(),
  tidyDictation: jest.fn(() => Promise.resolve(null)),
}));
const mockDictation: Record<string, unknown> = {};
jest.mock('../src/lib/dictation', () => ({
  ...jest.requireActual<object>('../src/lib/dictation'),
  useDictation: () => mockDictation,
}));
jest.mock('../src/lib/haptics', () => ({
  haptic: { select: () => {}, light: () => {}, error: () => {}, medium: () => {} },
}));
jest.mock('../src/lib/persist', () => ({
  readJson: () => Promise.resolve(null),
  writeJson: () => Promise.resolve(),
  removeJson: () => Promise.resolve(),
  debounced: () => ({ schedule: () => {}, flush: () => Promise.resolve(), cancel: () => {} }),
}));
jest.mock('../src/components/AgentKey', () => ({ AgentKey: () => null }));
jest.mock('../src/components/ConversationBars', () => ({ ConversationBars: () => null }));

const ops = agent({ id: 'ops', name: 'Ops' });

function dictationAt(over: Record<string, unknown>) {
  Object.assign(mockDictation, {
    phase: 'idle',
    state: { phase: 'idle', held: false },
    tidying: false,
    problem: null,
    via: 'device',
    morph: null,
    settled: '',
    deciding: '',
    undo: null,
    support: () => 'device',
    start: jest.fn(() => Promise.resolve(true)),
    stop: jest.fn(),
    cancel: jest.fn(),
    release: jest.fn(),
    drop: jest.fn(),
    sendWhenReady: jest.fn(),
    takeRecording: jest.fn(() => null),
    undoTidy: jest.fn(),
    ...over,
  });
}

const composer = () => (
  <Composer agent={ops} connected macName="Mac" onError={() => {}} onSent={() => {}} />
);

it('a new recording lets the held message go and listens for a new one', async () => {
  setApp({
    overview: { agents: [ops], engineReady: true, engines: [] } as never,
    link: { kind: 'connected' } as never,
    welcome: {
      methods: ['agents.files', 'dictation.transcribe'],
      features: ['dictation.transcribe'],
    } as never,
    composer: {
      ops: { text: 'first voice message', mentions: [], quotes: [], files: [] },
    } as never,
  });
  // The first message's words are with the computer: Send holds it.
  dictationAt({ tidying: true });
  const view = await render(composer());
  await act(async () => {
    await fireEvent.press(screen.getByLabelText('Send'));
  });
  expect(holdTidying).toHaveBeenCalledWith('ops', 'first voice message', [], []);
  await view.rerender(composer());
  // The mic, pressed for the next one while the first still waits.
  await act(async () => {
    await fireEvent.press(screen.getByLabelText('Dictate'));
  });
  expect(letGoHeld).toHaveBeenCalledWith('ops', 'held-1');
  expect(mockDictation.start).toHaveBeenCalled();
});
