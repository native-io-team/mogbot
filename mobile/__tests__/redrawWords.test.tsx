/**
 * After a low-memory warning, or back from the background, a reply's words get
 * new views near the screen at once, and further off as they come near. The
 * table's own frame stays, so its measure and the row's height do.
 */

import { act, render, screen } from '@testing-library/react-native';
import { MessageRow } from '../src/components/chat';
import { agent, msg } from './helpers';

jest.mock('react-native-gesture-handler', () => require('./gestureStub').gestureHandler());
jest.mock('react-native-reanimated', () => {
  const { View, FlatList } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  for (const k of ['duration', 'delay', 'springify', 'damping']) preset[k] = () => preset;
  return {
    __esModule: true,
    default: { View, FlatList },
    FadeIn: preset,
    FadeInDown: preset,
    FadeOut: preset,
    ZoomIn: preset,
    ZoomOut: preset,
    LinearTransition: preset,
    useReducedMotion: () => true,
    useSharedValue: (v: unknown) => ({ value: v, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSequence: () => 0,
    withTiming: () => 0,
    Easing: { out: () => 0, inOut: () => 0, quad: 0 },
  };
});
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/haptics', () => ({ haptic: { light: jest.fn(), select: jest.fn() } }));
jest.mock('../src/lib/session', () => ({
  currentTransport: () => ({ route: 'tailscale' }),
  secretRouteProblem: () => null,
  describeError: String,
  canCall: () => false,
}));

import { createNearRows, NearRowsContext, RowKeyContext } from '../src/lib/nearScreen';
import { REDRAW_EVERY_MS, redrawWords } from '../src/lib/redraw';

const REPLY = 'First words.\n\n| A | B |\n|---|---|\n| one | two |';

// One clock across the tests: when the last redraw was is kept between them.
let clock = 1_000_000_000;
beforeEach(() => jest.useFakeTimers({ now: (clock += 3_600_000) }));
afterEach(() => jest.useRealTimers());

async function draw(key: string) {
  const rows = createNearRows();
  const keys = Array.from({ length: 40 }, (_, i) => `r${i}`);
  rows.update(keys, new Set(['r2']));
  await render(
    <NearRowsContext.Provider value={rows}>
      <RowKeyContext.Provider value={key}>
        <MessageRow
          message={msg('m1', 1, { text: REPLY })}
          agent={agent()}
          queued={false}
          onError={() => {}}
        />
      </RowKeyContext.Provider>
    </NearRowsContext.Provider>
  );
  return { near: (k: string) => act(() => rows.update(keys, new Set([k]))) };
}
const views = () => ({
  words: screen.getByText('First words.'),
  cell: screen.getByText('one'),
  frame: screen.getByTestId('table-frame'),
});
const pass = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
/** A warning with none before it lately. */
async function redraw() {
  await pass(2 * REDRAW_EVERY_MS);
  await act(() => redrawWords());
}

it('gives the words on screen new views, and keeps the table’s frame', async () => {
  await draw('r2');
  const before = views();
  expect(views().words).toBe(before.words);
  await redraw();
  const after = views();
  expect(after.words).not.toBe(before.words);
  expect(after.cell).not.toBe(before.cell);
  expect(after.frame).toBe(before.frame);
});

it('leaves a row far off alone until it comes near', async () => {
  const { near } = await draw('r30');
  const before = views();
  await redraw();
  expect(views().words).toBe(before.words);
  await near('r30');
  expect(views().words).not.toBe(before.words);
});

it('redraws at once, then once more for the rest of a burst of warnings', async () => {
  await draw('r2');
  await redraw();
  const first = views();
  await pass(3000);
  await act(() => redrawWords());
  await act(() => redrawWords());
  expect(views().words).toBe(first.words);
  // The later ones may have blanked the words too: they're drawn when it's time.
  await pass(REDRAW_EVERY_MS - 3000);
  const second = views();
  expect(second.words).not.toBe(first.words);
  await pass(3 * REDRAW_EVERY_MS);
  expect(views().words).toBe(second.words);
});

it('always redraws on coming back, however recent the last', async () => {
  await draw('r2');
  await redraw();
  const before = views();
  await pass(1000);
  await act(() => redrawWords());
  await act(() => redrawWords(true));
  const back = views();
  expect(back.words).not.toBe(before.words);
  // It covered the warning before it: none is left to come.
  await pass(3 * REDRAW_EVERY_MS);
  expect(views().words).toBe(back.words);
});
